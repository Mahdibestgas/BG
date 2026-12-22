import { Body, Controller, Get, Inject, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import crypto from 'node:crypto';
import { starterModel, TEMPLATES } from '@cf13/engine';
import { Db } from './db';
import { AppError, Context, Public, Roles, str, type Ctx, AnyMember } from './http';
import { decoyHash, hashPassword, LOCK_AFTER, LOCK_MINUTES, SESSION_COOKIE, SESSION_HOURS, signSession, verifyPassword, type Role } from './security';
import { DEFAULT_THEME } from './theme';
import { firebaseWebConfig, verifyFirebaseToken } from './firebase';
import { requireSecondFactor } from './secondfactor';
import { mailReady, sendMail } from './mail';
import { noticeEmail } from './mailTemplates';

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;
function email(v: unknown): string {
  const e = str(v, 'email', 254).toLowerCase();
  if (!EMAIL.test(e)) throw new AppError('invalid_email');
  return e;
}
function newPassword(v: unknown): string {
  const p = typeof v === 'string' ? v : '';
  if (p.length < 12) throw new AppError('weak_password');
  if (p.length > 200) throw new AppError('too_long:password');
  return p;
}
/** The Sunday that starts the current week (Asia/Riyadh has no DST, UTC+3). */
function thisSunday(): string {
  const now = new Date(Date.now() + 3 * 3600 * 1000);
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - now.getUTCDay()));
  return d.toISOString().slice(0, 10);
}
function slugify(name: string): string {
  return name.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 40) || 'company';
}

@Controller('api/auth') @AnyMember()
export class AuthController {
  constructor(@Inject(Db) private readonly db: Db) {}

  private setCookie(res: Response, token: string) {
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: SESSION_HOURS * 3600 * 1000
    });
  }
  /** The owner of the whole system: the first account ever created, plus any email listed in CF13_PLATFORM_OWNERS. */
  private async isPlatformOwner(accountId: string) {
    const acc = await this.db.account.findUnique({ where: { id: accountId }, select: { email: true } });
    if (!acc) return false;
    const listed = (process.env.CF13_PLATFORM_OWNERS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (listed.includes(acc.email)) return true;
    const first = await this.db.account.findFirst({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } });
    return first?.id === accountId;
  }
  private async uniqueSlug(company: string) {
    let slug = slugify(company);
    for (let i = 0; (await this.db.$queryRaw<Array<{ t: boolean }>>`SELECT slug_taken(${slug}) AS t`)[0].t; i++) {
      slug = slugify(company).slice(0, 34) + '-' + crypto.randomBytes(2).toString('hex');
      if (i > 5) throw new AppError('slug_unavailable');
    }
    return slug;
  }
  private async companies(accountId: string) {
    return this.db.$queryRaw<Array<{ tenant_id: string; slug: string; name: string; name_ar: string | null; role: Role }>>`
      SELECT * FROM account_memberships(${accountId}::uuid)`;
  }

  /**
   * Public sign-up. On the live server it is open only for the very first account (the system owner); after that
   * only the system owner adds companies, from the Companies page. CF13_SIGNUP=off closes it, =open opens it to all.
   */
  private hasAccounts = false;
  private async signupOpen() {
    const v = process.env.CF13_SIGNUP;
    if (v === 'off') return false;
    if (v === 'open') return true;
    if (process.env.NODE_ENV !== 'production') return true;
    // the host's health check and the sign-in page ask this all day: once an account exists, stop asking the database
    if (!this.hasAccounts) this.hasAccounts = (await this.db.account.count()) > 0;
    return !this.hasAccounts;
  }

  /** A new company signs up: its own space, its owner, and a starter plan of demo figures. */
  @Public() @Post('signup')
  async signup(@Body() b: any, @Res({ passthrough: true }) res: Response) {
    if (!(await this.signupOpen())) throw new AppError('signup_closed', 403);
    const company = str(b?.company, 'company', 120);
    const companyAr = str(b?.companyAr, 'companyAr', 120, false) || null;
    const name = str(b?.name, 'name', 120);
    const em = email(b?.email);
    const pw = newPassword(b?.password);
    const template = str(b?.template, 'template', 40);
    if (!Object.prototype.hasOwnProperty.call(TEMPLATES, template)) throw new AppError('unknown_template');
    if (await this.db.account.findUnique({ where: { email: em }, select: { id: true } })) throw new AppError('email_taken', 409);
    const slug = await this.uniqueSlug(company);
    const hash = await hashPassword(pw);
    const tenantId = crypto.randomUUID();
    // one transaction: a failure anywhere leaves no account behind, so the email is never stranded
    const account = await this.db.inTenant(tenantId, async (tx) => {
      const account = await tx.account.create({ data: { email: em, name, passwordHash: hash, language: b?.language === 'ar' ? 'ar' : 'en' } });
      await tx.tenant.create({ data: { id: tenantId, slug, name: company, nameAr: companyAr, template } });
      await tx.membership.create({ data: { tenantId, accountId: account.id, role: 'owner' } });
      await tx.branding.create({ data: { tenantId, theme: DEFAULT_THEME as any } });
      const plan = await tx.plan.create({ data: { tenantId, name: 'First plan (demo figures)', model: starterModel(template, thisSunday()) as any, createdBy: account.id } });
      await tx.auditEntry.create({ data: { tenantId, actorId: account.id, action: 'company_created', entity: 'tenant', entityId: tenantId, changes: { template, plan: plan.id } } });
      return account;
    });
    this.setCookie(res, signSession({ sub: account.id, tid: tenantId, role: 'owner', ep: 0 }));
    return { ok: true, tenant: { id: tenantId, slug, name: company }, account: { id: account.id, name, email: em } };
  }

  @Public() @Post('login')
  async login(@Body() b: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const em = typeof b?.email === 'string' ? b.email.trim().toLowerCase() : '';
    const pw = typeof b?.password === 'string' ? b.password : '';
    const acc = em ? await this.db.account.findUnique({ where: { email: em } }) : null;
    if (!acc) { await verifyPassword(pw, await decoyHash()); throw new AppError('invalid_credentials', 401); }
    if (acc.lockedUntil && acc.lockedUntil > new Date()) throw new AppError('locked', 429);
    if (!(await verifyPassword(pw, acc.passwordHash))) {
      const fails = acc.failedLogins + 1;
      await this.db.account.update({ where: { id: acc.id }, data: fails >= LOCK_AFTER
        ? { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60000) } : { failedLogins: fails } });
      throw new AppError('invalid_credentials', 401);
    }
    try { await requireSecondFactor(this.db, acc, b?.code); }
    catch (e) {
      if (e instanceof AppError && e.code === 'invalid_credentials') {   // a wrong second factor counts like a wrong password
        const fails = acc.failedLogins + 1;
        await this.db.account.update({ where: { id: acc.id }, data: fails >= LOCK_AFTER ? { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60000) } : { failedLogins: fails } });
      }
      throw e;
    }
    await this.db.account.update({ where: { id: acc.id }, data: { failedLogins: 0, lockedUntil: null } });
    const companies = await this.companies(acc.id);
    if (!companies.length) throw new AppError('no_company', 403);
    const pick = companies.find((c) => c.tenant_id === b?.tenantId) || companies[0];
    await this.db.inTenant(pick.tenant_id, (tx) => tx.auditEntry.create({ data: { tenantId: pick.tenant_id, actorId: acc.id, action: 'login', changes: { ip: req.ip } } }));
    this.setCookie(res, signSession({ sub: acc.id, tid: pick.tenant_id, role: pick.role, ep: acc.sessionEpoch }));
    return { ok: true, tenantId: pick.tenant_id, companies: companies.map((c) => ({ id: c.tenant_id, slug: c.slug, name: c.name, nameAr: c.name_ar, role: c.role })) };
  }

  /** What the sign-in screen needs to know: whether Firebase sign-in is switched on, and its public web config. */
  @Public() @Get('config')
  async config() {
    const w = firebaseWebConfig();
    return { ok: true, signup: await this.signupOpen(), firebase: w ? { enabled: true, config: w } : { enabled: false } };
  }

  /** Sign in with a Firebase ID token. Same session cookie, same audit entry, same company isolation as a password sign-in. */
  @Public() @Post('firebase')
  async firebase(@Body() b: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const id = await verifyFirebaseToken(b?.idToken);
    if (!id.email) throw new AppError('email_required', 403);
    if (!id.emailVerified) throw new AppError('email_not_verified', 403);          // an unverified email proves nothing
    const acc = await this.db.account.findUnique({ where: { email: id.email } });
    if (!acc) throw new AppError('no_account', 403);                                // Firebase never creates an account here
    await requireSecondFactor(this.db, acc, b?.code);                               // our two-factor still applies after Firebase
    const companies = await this.companies(acc.id);
    if (!companies.length) throw new AppError('no_company', 403);
    const pick = companies.find((c) => c.tenant_id === b?.tenantId) || companies[0];
    await this.db.inTenant(pick.tenant_id, (tx) => tx.auditEntry.create({ data: { tenantId: pick.tenant_id, actorId: acc.id, action: 'login', changes: { ip: req.ip, method: 'firebase', provider: id.provider } } }));
    this.setCookie(res, signSession({ sub: acc.id, tid: pick.tenant_id, role: pick.role, ep: acc.sessionEpoch }));
    return { ok: true, tenantId: pick.tenant_id, companies: companies.map((c) => ({ id: c.tenant_id, slug: c.slug, name: c.name, nameAr: c.name_ar, role: c.role })) };
  }

  @Post('logout')
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  }

  @Get('me')
  async me(@Context() ctx: Ctx) {
    const acc = await this.db.account.findUnique({ where: { id: ctx.accountId }, select: { id: true, name: true, email: true, language: true } });
    const companies = await this.companies(ctx.accountId);
    return { ok: true, account: acc, role: ctx.role, department: ctx.department ?? null, tenantId: ctx.tenantId,
      companies: companies.map((c) => ({ id: c.tenant_id, slug: c.slug, name: c.name, nameAr: c.name_ar, role: c.role })),
      platformOwner: await this.isPlatformOwner(ctx.accountId) };
  }

  /**
   * The system owner adds a company: its own separate space, with the system owner as its owner and a starter plan.
   * Works while public sign-up is closed; the session moves to the new company.
   */
  @Post('companies') @Roles('owner')
  async createCompany(@Context() ctx: Ctx, @Body() b: any, @Res({ passthrough: true }) res: Response) {
    if (!(await this.isPlatformOwner(ctx.accountId))) throw new AppError('forbidden', 403);
    const company = str(b?.company, 'company', 120);
    const companyAr = str(b?.companyAr, 'companyAr', 120, false) || null;
    const template = str(b?.template, 'template', 40);
    if (!Object.prototype.hasOwnProperty.call(TEMPLATES, template)) throw new AppError('unknown_template');
    const slug = await this.uniqueSlug(company);
    const tenantId = crypto.randomUUID();
    await this.db.inTenant(tenantId, async (tx) => {
      await tx.tenant.create({ data: { id: tenantId, slug, name: company, nameAr: companyAr, template } });
      await tx.membership.create({ data: { tenantId, accountId: ctx.accountId, role: 'owner' } });
      await tx.branding.create({ data: { tenantId, theme: DEFAULT_THEME as any } });
      const plan = await tx.plan.create({ data: { tenantId, name: 'First plan (demo figures)', model: starterModel(template, thisSunday()) as any, createdBy: ctx.accountId } });
      await tx.auditEntry.create({ data: { tenantId, actorId: ctx.accountId, action: 'company_created', entity: 'tenant', entityId: tenantId, changes: { template, plan: plan.id, by: 'platform_owner', from: ctx.tenantId } } });
    });
    const acc = await this.db.account.findUniqueOrThrow({ where: { id: ctx.accountId }, select: { sessionEpoch: true } });
    this.setCookie(res, signSession({ sub: ctx.accountId, tid: tenantId, role: 'owner', ep: acc.sessionEpoch }));
    return { ok: true, tenant: { id: tenantId, slug, name: company } };
  }

  /** Move this session to another company the person belongs to. */
  @Post('switch')
  async switch(@Context() ctx: Ctx, @Body() b: any, @Res({ passthrough: true }) res: Response) {
    const c = (await this.companies(ctx.accountId)).find((x) => x.tenant_id === b?.tenantId);
    if (!c) throw new AppError('not_found', 404);
    const acc = await this.db.account.findUniqueOrThrow({ where: { id: ctx.accountId }, select: { sessionEpoch: true } });
    this.setCookie(res, signSession({ sub: ctx.accountId, tid: c.tenant_id, role: c.role, ep: acc.sessionEpoch }));
    return { ok: true, tenantId: c.tenant_id };
  }

  /** A new password ends every other session (the epoch in their cookie no longer matches). */
  @Post('password')
  async password(@Context() ctx: Ctx, @Body() b: any, @Res({ passthrough: true }) res: Response) {
    const acc = await this.db.account.findUniqueOrThrow({ where: { id: ctx.accountId } });
    if (!(await verifyPassword(typeof b?.current === 'string' ? b.current : '', acc.passwordHash))) throw new AppError('wrong_current_password', 403);
    const next = newPassword(b?.next);
    const upd = await this.db.account.update({ where: { id: acc.id }, data: { passwordHash: await hashPassword(next), sessionEpoch: { increment: 1 } } });
    await this.db.inTenant(ctx.tenantId, (tx) => tx.auditEntry.create({ data: { tenantId: ctx.tenantId, actorId: acc.id, action: 'password_changed' } }));
    this.setCookie(res, signSession({ sub: acc.id, tid: ctx.tenantId, role: ctx.role, ep: upd.sessionEpoch }));
    return { ok: true };
  }

  /** What the account page shows: which second steps are on, and whether this server can send email. */
  @Get('security')
  async security(@Context() ctx: Ctx) {
    const a = await this.db.account.findUniqueOrThrow({ where: { id: ctx.accountId }, select: { email: true, totpEnabled: true, emailOtpEnabled: true } });
    return { ok: true, email: a.email, totp: a.totpEnabled, emailOtp: a.emailOtpEnabled, mailReady: mailReady() };
  }

  /** A new sign-in email. Needs the current password; every other session ends. */
  @Post('email')
  async changeEmail(@Context() ctx: Ctx, @Body() b: any, @Res({ passthrough: true }) res: Response) {
    const acc = await this.db.account.findUniqueOrThrow({ where: { id: ctx.accountId } });
    if (!(await verifyPassword(typeof b?.current === 'string' ? b.current : '', acc.passwordHash))) throw new AppError('wrong_current_password', 403);
    const em = email(b?.email);
    if (em === acc.email) return { ok: true, email: em };
    if (await this.db.account.findUnique({ where: { email: em }, select: { id: true } })) throw new AppError('email_taken', 409);
    const upd = await this.db.account.update({ where: { id: acc.id }, data: { email: em, sessionEpoch: { increment: 1 } } });
    await this.db.inTenant(ctx.tenantId, (tx) => tx.auditEntry.create({ data: { tenantId: ctx.tenantId, actorId: acc.id, action: 'email_changed', changes: { from: acc.email, to: em } } }));
    if (mailReady()) { const n = noticeEmail('Your sign-in email was changed', `The sign-in email of your Khitta account is now ${em}. If you did not do this, contact your system owner at once.`, 'تغيّر بريد الدخول', `أصبح بريد الدخول لحسابك في خطة ${em}. إن لم تفعل ذلك فتواصل مع مالك النظام فورًا.`); await sendMail(acc.email, 'Your Best Gas sign-in email was changed', n.text, n.html).catch(() => {}); }
    this.setCookie(res, signSession({ sub: acc.id, tid: ctx.tenantId, role: ctx.role, ep: upd.sessionEpoch }));
    return { ok: true, email: em };
  }

  /** Email sign-in codes on or off. Needs the password; switching on sends a test email first, so a broken mailbox cannot lock anyone out. */
  @Post('email-otp')
  async emailOtp(@Context() ctx: Ctx, @Body() b: any) {
    const acc = await this.db.account.findUniqueOrThrow({ where: { id: ctx.accountId } });
    if (!(await verifyPassword(typeof b?.password === 'string' ? b.password : '', acc.passwordHash))) throw new AppError('wrong_current_password', 403);
    const on = b?.enabled === true;
    if (on) {
      if (!mailReady()) throw new AppError('email_not_configured', 503);
      const n = noticeEmail('Email sign-in codes are on', 'From now on, after your password, Khitta emails you a six-digit code to finish signing in.', 'تفعيل رمز الدخول بالبريد', 'من الآن يصلك رمز من ستة أرقام بالبريد بعد كلمة المرور لإكمال الدخول.');
      await sendMail(acc.email, 'Email sign-in codes are on', n.text, n.html);
    }
    await this.db.account.update({ where: { id: acc.id }, data: { emailOtpEnabled: on, emailOtpHash: null, emailOtpExpires: null } });
    await this.db.inTenant(ctx.tenantId, (tx) => tx.auditEntry.create({ data: { tenantId: ctx.tenantId, actorId: acc.id, action: on ? 'email_otp_enabled' : 'email_otp_disabled' } }));
    return { ok: true, emailOtp: on };
  }
}
