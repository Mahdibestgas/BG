import { Body, Controller, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import type { BudgetTask } from '@prisma/client';
import { deptOf, packOf } from '@cf13/budget';
import { Db } from './db';
import { AppError, Context, isUuid, Roles, str, type Ctx } from './http';
import { mailReady, sendMail } from './mail';
import { noticeEmail } from './mailTemplates';

type Tx = Parameters<Parameters<Db['inTenant']>[1]>[0];
const KINDS = ['prepare', 'review', 'task'], ACTIVE = ['open', 'doing'];
const isManager = (ctx: Ctx) => ctx.role === 'owner' || ctx.role === 'finance';
const text = (v: unknown, field: string, max: number) => (v === undefined || v === null || v === '' ? '' : str(v, field, max));
function day(v: unknown, field: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) throw new AppError('invalid_date:' + field);
  return v;
}

/** Work a person may act on: assigned to them, or to their department when nobody is named. Reviews need a named reviewer. */
const mine = (ctx: Ctx, t: Pick<BudgetTask, 'assigneeId' | 'department' | 'kind'>) =>
  t.assigneeId ? t.assigneeId === ctx.accountId : t.kind !== 'review' && ctx.role === 'contributor' && !!ctx.department && t.department === ctx.department;
/** A department head sees their own work and the review of their own department, nothing about any other. */
const sees = (ctx: Ctx, t: BudgetTask) => isManager(ctx) || t.assigneeId === ctx.accountId || (!!ctx.department && t.department === ctx.department);

/**
 * Keeps tasks in step with the budget they are about, inside the same transaction as the budget's own move:
 * submitting finishes "prepare" and asks reviewers who wanted changes to look again; approving finishes every
 * review; returning finishes reviews with "changes" and hands "prepare" back to the department.
 */
export async function followBudget(tx: Tx, ctx: Ctx, cycleId: string, department: string, to: string) {
  const at = { cycleId, department }, done = { status: 'done', doneBy: ctx.accountId, doneAt: new Date() }, reopen = { status: 'open', doneBy: null, doneAt: null };
  if (to === 'submitted') {
    await tx.budgetTask.updateMany({ where: { ...at, kind: 'prepare', status: { in: ACTIVE } }, data: done });
    await tx.budgetTask.updateMany({ where: { ...at, kind: 'review', status: 'done' }, data: { ...reopen, outcome: null } });
  } else if (to === 'approved') {
    await tx.budgetTask.updateMany({ where: { ...at, kind: { in: ['prepare', 'review'] }, status: { in: ACTIVE } }, data: done });
  } else if (to === 'returned') {
    await tx.budgetTask.updateMany({ where: { ...at, kind: 'review', status: { in: ACTIVE } }, data: { ...done, outcome: 'changes' } });
    await tx.budgetTask.updateMany({ where: { ...at, kind: 'prepare', status: 'done' }, data: reopen });
  }
}

/** Who does what, by when, to finish a budget round. Owner and finance assign; everyone works their own list. */
@Controller('api/budget/tasks')
export class TasksController {
  constructor(@Inject(Db) private readonly db: Db) {}

  private async cycle(tx: Tx, id: unknown) {
    if (!isUuid(id)) throw new AppError('not_found', 404);
    const c = await tx.budgetCycle.findUnique({ where: { id } });
    if (!c) throw new AppError('not_found', 404);
    return c;
  }
  private audit(tx: Tx, ctx: Ctx, action: string, entityId: string, changes: object) {
    return tx.auditEntry.create({ data: { tenantId: ctx.tenantId, actorId: ctx.accountId, action, entity: 'budget_task', entityId, changes: changes as any } });
  }
  private async pack(tx: Tx) { return packOf((await tx.budgetSettings.findFirst({ select: { pack: true } }))?.pack); }
  private people(tx: Tx) {
    return tx.membership.findMany({ orderBy: { createdAt: 'asc' }, select: { accountId: true, role: true, department: true, account: { select: { name: true, email: true } } } });
  }

  /** Checks one task as asked for: a real department, a member who may do it, a real date. */
  private async clean(tx: Tx, b: any, kind: string) {
    const pack = await this.pack(tx), department = text(b?.department, 'department', 40) || null;
    if (department && !deptOf(pack, department)) throw new AppError('invalid_department');
    if (kind !== 'task' && !department) throw new AppError('invalid_department');
    const assigneeId = b?.assigneeId ? String(b.assigneeId) : null;
    if (assigneeId) {
      const m = isUuid(assigneeId) ? await tx.membership.findFirst({ where: { accountId: assigneeId } }) : null;
      if (!m || m.role === 'viewer') throw new AppError('invalid_assignee');
      // a department head never sees another department, so cannot be given its work
      if (m.role === 'contributor' && (kind === 'review' || (department && m.department !== department))) throw new AppError('assignee_other_department');
    }
    if (kind === 'review' && !assigneeId) throw new AppError('reviewer_required');
    if (!assigneeId && !department) throw new AppError('invalid_assignee');
    const title = text(b?.title, 'title', 140);
    if (kind === 'task' && !title) throw new AppError('required:title');
    return { kind, department, assigneeId, title, note: text(b?.note, 'note', 1000), dueDate: day(b?.dueDate, 'dueDate') };
  }

  private view(ctx: Ctx, t: BudgetTask, names: Map<string, string>) {
    return {
      id: t.id, kind: t.kind, department: t.department, title: t.title, note: t.note, dueDate: t.dueDate, status: t.status, outcome: t.outcome, reply: t.reply,
      assigneeId: t.assigneeId, assignee: t.assigneeId ? names.get(t.assigneeId) ?? null : null, by: t.createdBy ? names.get(t.createdBy) ?? null : null,
      createdAt: t.createdAt, doneAt: t.doneAt, doneBy: t.doneBy ? names.get(t.doneBy) ?? null : null, mine: mine(ctx, t), canAct: mine(ctx, t) || isManager(ctx)
    };
  }

  @Get() @Roles('owner', 'finance', 'contributor')
  async list(@Context() ctx: Ctx, @Query('cycle') cycle?: string) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const c = await this.cycle(tx, cycle);
      const all = await tx.budgetTask.findMany({ where: { cycleId: c.id, status: { not: 'cancelled' } }, orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }], take: 1000 });
      const ps = await this.people(tx), names = new Map(ps.map((p) => [p.accountId, p.account.name]));
      return {
        ok: true, cycle: { id: c.id, name: c.name, status: c.status, deadline: c.deadline }, tasks: all.filter((t) => sees(ctx, t)).map((t) => this.view(ctx, t, names)),
        // who can be given work, for those who assign it; no email addresses
        people: isManager(ctx) ? ps.filter((p) => p.role !== 'viewer').map((p) => ({ id: p.accountId, name: p.account.name, role: p.role, department: p.department })) : [],
        canAssign: isManager(ctx), mailReady: mailReady()
      };
    });
  }

  /** The number beside "Tasks" in the menu: my open work in rounds that are still open. */
  @Get('count') @Roles('owner', 'finance', 'contributor')
  async count(@Context() ctx: Ctx) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const all = await tx.budgetTask.findMany({ where: { status: { in: ACTIVE }, cycle: { status: 'open' } }, select: { assigneeId: true, department: true, kind: true, dueDate: true } });
      const my = all.filter((t) => mine(ctx, t)), today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
      return { ok: true, open: my.length, overdue: my.filter((t) => t.dueDate && t.dueDate < today).length };
    });
  }

  @Post() @Roles('owner', 'finance')
  async create(@Context() ctx: Ctx, @Body() b: any) {
    const kind = str(b?.kind, 'kind', 10);
    if (!KINDS.includes(kind)) throw new AppError('invalid_kind');
    const out = await this.db.inTenant(ctx.tenantId, async (tx) => {
      const c = await this.cycle(tx, b?.cycle);
      if (c.status !== 'open') throw new AppError('cycle_closed', 409);
      const d = await this.clean(tx, b, kind);
      if (await tx.budgetTask.count({ where: { cycleId: c.id } }) >= 1000) throw new AppError('too_many_tasks', 409);
      if (kind !== 'task' && await tx.budgetTask.count({ where: { cycleId: c.id, kind, department: d.department, assigneeId: d.assigneeId, status: { not: 'cancelled' } } })) throw new AppError('task_exists', 409);
      const t = await tx.budgetTask.create({ data: { tenantId: ctx.tenantId, cycleId: c.id, createdBy: ctx.accountId, ...d } });
      await this.audit(tx, ctx, 'task_assigned', t.id, { cycle: c.id, ...d });
      return { id: t.id, tasks: [t], ps: await this.people(tx), cycle: c.name };
    });
    this.tell(ctx, out.tasks, out.ps, out.cycle);
    return { ok: true, id: out.id };
  }

  /**
   * Hands out the whole round at once: every department prepares its budget by one date, and the chosen people review
   * it by another. Run again after a change, it only adds what is missing and never touches work already handed out.
   */
  @Post('setup') @Roles('owner', 'finance')
  async setup(@Context() ctx: Ctx, @Body() b: any) {
    const prepareBy = day(b?.prepareBy, 'prepareBy'), reviewBy = day(b?.reviewBy, 'reviewBy');
    if (prepareBy && reviewBy && reviewBy < prepareBy) throw new AppError('review_before_submit');
    const reviewers: string[] = Array.isArray(b?.reviewers) ? [...new Set<string>(b.reviewers.map(String))] : [];
    if (reviewers.length > 10) throw new AppError('invalid_assignee');
    const out = await this.db.inTenant(ctx.tenantId, async (tx) => {
      const c = await this.cycle(tx, b?.cycle);
      if (c.status !== 'open') throw new AppError('cycle_closed', 409);
      const ps = await this.people(tx), pack = await this.pack(tx), made: BudgetTask[] = [];
      for (const r of reviewers) { const m = ps.find((p) => p.accountId === r); if (!m || (m.role !== 'owner' && m.role !== 'finance')) throw new AppError('invalid_assignee'); }
      const have = await tx.budgetTask.findMany({ where: { cycleId: c.id, status: { not: 'cancelled' } } });
      const subs = await tx.budgetSubmission.findMany({ where: { cycleId: c.id }, orderBy: { revision: 'desc' }, select: { department: true, status: true } });
      for (const d of pack.departments) {
        const st = subs.find((x) => x.department === d.id)?.status;
        if (st === 'approved') continue;
        const heads = ps.filter((p) => p.role === 'contributor' && p.department === d.id);
        const base = { tenantId: ctx.tenantId, cycleId: c.id, department: d.id, createdBy: ctx.accountId };
        // named when the department has exactly one head; otherwise whoever joins as its head picks it up
        if (st !== 'submitted' && !have.some((t) => t.kind === 'prepare' && t.department === d.id)) made.push(await tx.budgetTask.create({ data: { ...base, kind: 'prepare', assigneeId: heads.length === 1 ? heads[0].accountId : null, dueDate: prepareBy } }));
        for (const r of reviewers) if (!have.some((t) => t.kind === 'review' && t.department === d.id && t.assigneeId === r)) made.push(await tx.budgetTask.create({ data: { ...base, kind: 'review', assigneeId: r, dueDate: reviewBy } }));
      }
      if (prepareBy && !c.deadline) await tx.budgetCycle.update({ where: { id: c.id }, data: { deadline: prepareBy, version: { increment: 1 } } });
      await this.audit(tx, ctx, 'tasks_handed_out', c.id, { cycle: c.id, made: made.length, prepareBy, reviewBy, reviewers });
      return { made, ps, cycle: c.name };
    });
    this.tell(ctx, out.made, out.ps, out.cycle);
    return { ok: true, made: out.made.length };
  }

  /** The person doing it moves it on, answers and signs off; owner and finance can also change what was asked. */
  @Patch(':id') @Roles('owner', 'finance', 'contributor')
  async update(@Context() ctx: Ctx, @Param('id') id: string, @Body() b: any) {
    if (!isUuid(id)) throw new AppError('not_found', 404);
    const out = await this.db.inTenant(ctx.tenantId, async (tx) => {
      const t = await tx.budgetTask.findUnique({ where: { id }, include: { cycle: true } });
      if (!t || !sees(ctx, t) || t.status === 'cancelled') throw new AppError('not_found', 404);
      if (t.cycle.status !== 'open') throw new AppError('cycle_closed', 409);
      const me = mine(ctx, t), boss = isManager(ctx), data: Record<string, unknown> = {};
      if (!me && !boss) throw new AppError('forbidden', 403);
      if (['title', 'note', 'dueDate', 'assigneeId'].some((k) => b?.[k] !== undefined)) {
        if (!boss) throw new AppError('forbidden', 403);
        const pick = (k: 'title' | 'note' | 'dueDate' | 'assigneeId') => (b[k] === undefined ? t[k] : b[k]);
        const d = await this.clean(tx, { department: t.department, title: pick('title'), note: pick('note'), dueDate: pick('dueDate'), assigneeId: pick('assigneeId') }, t.kind);
        Object.assign(data, { title: d.title, note: d.note, dueDate: d.dueDate, assigneeId: d.assigneeId });
      }
      if (b?.reply !== undefined) data.reply = text(b.reply, 'reply', 1000);
      if (b?.status !== undefined) {
        const st = str(b.status, 'status', 12);
        if (![...ACTIVE, 'done', 'cancelled'].includes(st)) throw new AppError('invalid_status');
        if (st === 'cancelled' && !boss) throw new AppError('forbidden', 403);
        if (st === 'done' && t.kind === 'review') {
          // a sign-off is personal: nobody signs in the reviewer's name, and it needs a submitted budget to look at
          if (!me) throw new AppError('only_reviewer_signs', 403);
          if (b?.outcome !== 'ok' && b?.outcome !== 'changes') throw new AppError('invalid_outcome');
          const last = await tx.budgetSubmission.findFirst({ where: { cycleId: t.cycleId, department: t.department! }, orderBy: { revision: 'desc' }, select: { status: true } });
          if (last?.status !== 'submitted') throw new AppError('not_submitted_yet', 409);
          if (b.outcome === 'changes' && !(data.reply ?? '')) throw new AppError('comment_required');
        }
        if (st === 'done' && t.kind === 'prepare') {
          const last = await tx.budgetSubmission.findFirst({ where: { cycleId: t.cycleId, department: t.department! }, orderBy: { revision: 'desc' }, select: { status: true } });
          if (last?.status !== 'submitted' && last?.status !== 'approved') throw new AppError('not_submitted_yet', 409);
        }
        Object.assign(data, { status: st, outcome: st === 'done' && t.kind === 'review' ? b.outcome : null, doneBy: st === 'done' ? ctx.accountId : null, doneAt: st === 'done' ? new Date() : null });
      }
      if (!Object.keys(data).length) throw new AppError('required');
      const u = await tx.budgetTask.update({ where: { id }, data });
      await this.audit(tx, ctx, 'task_updated', id, { cycle: t.cycleId, kind: t.kind, department: t.department, ...data });
      return { u, ps: await this.people(tx), cycle: t.cycle.name, moved: u.assigneeId !== t.assigneeId };
    });
    if (out.moved) this.tell(ctx, [out.u], out.ps, out.cycle);
    return { ok: true, task: this.view(ctx, out.u, new Map(out.ps.map((p) => [p.accountId, p.account.name]))) };
  }

  /** One email per person, when the server has email. The task list is the record; a failed email never undoes it. */
  private tell(ctx: Ctx, tasks: BudgetTask[], ps: Array<{ accountId: string; account: { name: string; email: string } }>, cycle: string) {
    if (!mailReady()) return;
    const by = new Map<string, number>();
    for (const t of tasks) if (t.assigneeId && t.assigneeId !== ctx.accountId) by.set(t.assigneeId, (by.get(t.assigneeId) || 0) + 1);
    for (const [id, n] of by) {
      const p = ps.find((x) => x.accountId === id);
      if (!p) continue;
      const e = noticeEmail('New budget work for you', `${p.account.name}, you have ${n} new ${n === 1 ? 'task' : 'tasks'} in ${cycle}. Open Khitta to see what is asked and by when.`, 'عمل جديد لك في الميزانية', `${p.account.name}، لديك مهام جديدة (${n}) في ${cycle}. افتح خطة لمعرفة المطلوب والموعد.`, '/tasks', 'Open my tasks · مهامي');
      sendMail(p.account.email, `Khitta: ${n} new ${n === 1 ? 'task' : 'tasks'} in ${cycle}`, e.text, e.html).catch(() => undefined);
    }
  }
}
