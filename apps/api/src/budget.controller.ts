import fs from 'node:fs';
import path from 'node:path';
import { Body, Controller, Get, Inject, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { DEFAULT_THEME, type Theme } from '@cf13/theme';
import { budgetWorkbook, type ExportInput } from './budgetExport';
import { imageInfo } from './xlsx';
import {
  BudgetError, budgetToCashPlan, cleanActuals, cleanFirstBudget, cleanStructure, compareTargets, type FirstBudget, type Structure, cleanCommentary, cleanParams, cleanTargets, targetsForDept, type Targets, EXPLAIN_RULE, lineToDate, cleanRegions, cleanSubmission, consolidate, DEFAULT_PARAMS, deptOf, exploreRows, filterRows, itemOf, monthKeys, packOf, readiness, sum, varianceRows,
  type CityDef, type ExploreEntry, type HrParams, type Pack, type SubmissionBody
} from '@cf13/budget';
import { Prisma } from '@prisma/client';
import { forecast, type CoreModel } from '@cf13/engine';
import { Db } from './db';
import { AppError, Context, isUuid, Roles, str, type Ctx } from './http';
import { followBudget } from './tasks.controller';

type Tx = Parameters<Parameters<Db['inTenant']>[1]>[0];
const asApp = (e: unknown): never => { if (e instanceof BudgetError) throw new AppError(e.code); throw e; };
type Scope = 'approved' | 'latest' | 'preview';
const scopeOf = (v: unknown): Scope => (v === 'approved' || v === 'preview' ? v : 'latest');
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface Guidance { source: string; period: string; note: string; updatedAt: string; items: Record<string, number> }
/** Check a guidance upload: known items only, plain monthly amounts, short labels. */
function cleanGuidance(pack: Pack, b: any): Omit<Guidance, 'updatedAt'> {
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const source = text(b?.source, 120), period = text(b?.period, 80), note = text(b?.note, 600);
  if (!source) throw new AppError('required');
  const raw = b?.items && typeof b.items === 'object' && !Array.isArray(b.items) ? b.items : null;
  if (!raw) throw new AppError('required');
  const items: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!itemOf(pack, k)) throw new AppError('unknown_item');
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 1e10) throw new AppError('invalid_number');
    items[k] = Math.round(n * 100) / 100;
  }
  return { source, period, note, items };
}

/** Totals of one submission by kind, for status boards and the audit trail. */
/** The same totals year by year, so a three-year round is never read as one year. */
function yearTotals(pack: Pack, body: SubmissionBody, keys: string[]) {
  const years = [...new Set(keys.map((k) => k.slice(0, 4)))].map((year) => ({ year, revenue: 0, costs: 0, capex: 0 }));
  for (const l of body.lines) {
    const k = itemOf(pack, l.item)?.kind; if (!k) continue;
    l.amounts.forEach((v, i) => { const y = years.find((x) => x.year === keys[i]?.slice(0, 4)); if (y) y[k === 'revenue' ? 'revenue' : k === 'capex' ? 'capex' : 'costs'] += v; });
  }
  return years.map((y) => ({ year: y.year, revenue: Math.round(y.revenue), costs: Math.round(y.costs), capex: Math.round(y.capex) }));
}
function totals(pack: Pack, body: SubmissionBody) {
  const t = { revenue: 0, costs: 0, capex: 0, lines: body.lines.length, headcount: body.positions.reduce((n, p) => n + p.headcount, 0) };
  for (const l of body.lines) {
    const k = itemOf(pack, l.item)?.kind;
    const s = sum(l.amounts);
    if (k === 'revenue') t.revenue += s; else if (k === 'capex') t.capex += s; else if (k) t.costs += s;
  }
  t.revenue = Math.round(t.revenue); t.costs = Math.round(t.costs); t.capex = Math.round(t.capex);
  return t;
}

/**
 * Department budgets. A department head (role contributor) prepares their own department's budget and sees
 * nothing else; the owner approves or returns it; finance helps prepare and review. Approved revisions never
 * change: a later change is a new revision. Every step is in the audit trail.
 */
@Controller('api/budget')
export class BudgetController {
  constructor(@Inject(Db) private readonly db: Db) {}

  private async settings(tx: Tx) {
    const s = await tx.budgetSettings.findFirst();
    const pack = packOf(s?.pack);
    return {
      pack, version: s?.version ?? 0,
      regions: (s?.regions as CityDef[] | undefined) ?? (pack.regions as CityDef[]),
      params: s ? cleanParams(s.params) : DEFAULT_PARAMS,
      // one JSON column holds both: the guide amounts (history) and, under `targets`, the business plan
      guidance: this.guide(s?.guidance), targets: ((s?.guidance as any)?.targets as Targets | undefined) ?? null, structure: ((s?.guidance as any)?.structure as Structure | undefined) ?? null
    };
  }
  private guide(raw: unknown): Guidance | null {
    const { targets: _t, structure: _s, ...g } = (raw ?? {}) as any;
    return g.items && Object.keys(g.items).length ? (g as Guidance) : null;
  }
  private async storeGuide(tx: Tx, ctx: Ctx, s: Awaited<ReturnType<BudgetController['settings']>>, guidance: Guidance | null, targets: Targets | null, structure: Structure | null = s.structure) {
    const value = (guidance || targets || structure ? { ...(guidance ?? {}), ...(targets ? { targets } : {}), ...(structure ? { structure } : {}) } : Prisma.DbNull) as any;
    await tx.budgetSettings.upsert({ where: { tenantId: ctx.tenantId }, update: { guidance: value },
      create: { tenantId: ctx.tenantId, regions: s.regions as any, params: s.params as any, guidance: value, version: 1 } });
  }
  private dept(ctx: Ctx, pack: Pack, dept: string) {
    if (!deptOf(pack, dept)) throw new AppError('not_found', 404);
    if (ctx.role === 'contributor' && ctx.department !== dept) throw new AppError('forbidden', 403);
  }
  private async cycle(tx: Tx, id: string) {
    if (!isUuid(id)) throw new AppError('not_found', 404);
    const c = await tx.budgetCycle.findUnique({ where: { id } });
    if (!c) throw new AppError('not_found', 404);
    return c;
  }
  private latest(tx: Tx, cycleId: string, department: string) {
    return tx.budgetSubmission.findFirst({ where: { cycleId, department }, orderBy: { revision: 'desc' } });
  }
  private async approved(tx: Tx, pack: Pack, cycleId: string) {
    const subs = await tx.budgetSubmission.findMany({ where: { cycleId, status: 'approved' }, orderBy: { revision: 'desc' } });
    return pack.departments.map((d) => subs.find((x) => x.department === d.id)).filter((x): x is NonNullable<typeof x> => !!x)
      .map((x) => ({ dept: x.department, revision: x.revision, body: x.body as unknown as SubmissionBody }));
  }
  private audit(tx: Tx, ctx: Ctx, action: string, entityId: string, changes: object) {
    return tx.auditEntry.create({ data: { tenantId: ctx.tenantId, actorId: ctx.accountId, action, entity: 'budget', entityId, changes: changes as any } });
  }

  /** What the screens need: the catalogue, the company's cities and HR parameters, the cycles, and who is asking. */
  @Get('meta') @Roles('owner', 'finance', 'contributor')
  async meta(@Context() ctx: Ctx) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const s = await this.settings(tx);
      const cycles = await tx.budgetCycle.findMany({ orderBy: { createdAt: 'desc' } });
      const departments = ctx.role === 'contributor' ? s.pack.departments.filter((d) => d.id === ctx.department) : s.pack.departments;
      const items = ctx.role === 'contributor' ? s.pack.items.filter((i) => i.dept === ctx.department) : s.pack.items;
      return {
        ok: true, you: { role: ctx.role, department: ctx.department ?? null },
        pack: { id: s.pack.id, name: s.pack.name, departments, allDepartments: s.pack.departments.map((d) => ({ id: d.id, name: d.name })), items },
        // a department head needs the list of branches, not how each one is staffed
        regions: ctx.role === 'contributor' ? s.regions.map((r) => ({ ...r, ...(r.branches ? { branches: r.branches.map(({ ops: _ops, units: _units, costCentre: _centre, ...b }) => b) } : {}) })) : s.regions,
        params: s.params, settingsVersion: s.version, structure: ctx.role === 'contributor' ? null : s.structure,
        // history is guidance only: each department sees its own items; approved department figures replace it
        guidance: s.guidance ? { ...s.guidance, items: Object.fromEntries(Object.entries(s.guidance.items).filter(([k]) => items.some((i) => i.id === k))) } : null,
        targets: s.targets && ctx.role === 'contributor' ? targetsForDept(s.pack, s.targets, ctx.department || '') : s.targets,
        cycles: cycles.map((c) => ({ id: c.id, name: c.name, startMonth: c.startMonth, months: c.months, monthKeys: monthKeys(c.startMonth, c.months), status: c.status, deadline: c.deadline, version: c.version }))
      };
    });
  }

  /** Load or replace the guidance figures (monthly averages from history). An empty items object clears it. */
  @Put('guidance') @Roles('owner', 'finance')
  async saveGuidance(@Context() ctx: Ctx, @Body() b: any) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const s = await this.settings(tx);
      const g = cleanGuidance(s.pack, b);
      const value = Object.keys(g.items).length ? { ...g, updatedAt: new Date().toISOString() } : null;
      await this.storeGuide(tx, ctx, s, value, s.targets);
      await this.audit(tx, ctx, 'budget_guidance_saved', ctx.tenantId, { source: g.source, period: g.period, items: Object.keys(g.items).length });
      return { ok: true, items: Object.keys(g.items).length };
    });
  }

  /** Load or replace the yearly targets from the business plan. An empty lines list removes them. */
  @Put('targets') @Roles('owner', 'finance')
  async saveTargets(@Context() ctx: Ctx, @Body() b: any) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const s = await this.settings(tx);
      let t: Targets;
      try { t = cleanTargets(s.pack, b); } catch (e) { return asApp(e); }
      await this.storeGuide(tx, ctx, s, s.guidance, t.lines.length ? t : null);
      await this.audit(tx, ctx, 'budget_targets_saved', ctx.tenantId, { source: t.source, scenario: t.scenario, years: t.years, lines: t.lines.length });
      return { ok: true, lines: t.lines.length };
    });
  }

  /**
   * Loads a first budget prepared outside the app: adds the cities and branches it names, sets the targets and the
   * structure, and writes a draft for each department. With `preview` nothing is saved. A department that already has
   * lines is left alone unless the owner names it in `replace`; one that is submitted or approved is never touched.
   */
  @Post('cycles/:id/first-budget') @Roles('owner')
  async firstBudget(@Context() ctx: Ctx, @Param('id') id: string, @Body() b: any) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const s = await this.settings(tx), c = await this.cycle(tx, id);
      if (c.status !== 'open') throw new AppError('cycle_closed', 409);
      let f: FirstBudget;
      try { f = cleanFirstBudget(b?.file, { pack: s.pack, regions: s.regions, params: s.params, startMonth: c.startMonth, months: c.months }); } catch (e) { return asApp(e); }
      const replace = new Set(Array.isArray(b?.replace) ? b.replace.map(String) : []);
      const plan = [] as Array<{ department: string; lines: number; positions: number; now: string; nowLines: number; action: 'fill' | 'replace' | 'keep' | 'locked' }>;
      const last = new Map<string, Awaited<ReturnType<BudgetController['latest']>>>();
      for (const [dept, body] of Object.entries(f.departments)) {
        const l = await this.latest(tx, id, dept), have = l?.body as unknown as SubmissionBody | undefined;
        last.set(dept, l);
        const nowLines = (have?.lines.length || 0) + (have?.positions.length || 0), locked = l?.status === 'submitted' || l?.status === 'approved';
        plan.push({ department: dept, lines: body.lines.length, positions: body.positions.length, now: l?.status ?? 'not_started', nowLines, action: locked ? 'locked' : !nowLines ? 'fill' : replace.has(dept) ? 'replace' : 'keep' });
      }
      const mk = monthKeys(c.startMonth, c.months);
      const t = compareTargets(f.targets, mk, consolidate(s.pack, mk, Object.entries(f.departments).map(([dept, body]) => ({ dept, body }))).byItem);
      const sumOf = (k: string, y: number, w: 'target' | 'budget') => Math.round(t.rows.filter((r) => r.kind === k).reduce((n, r) => n + r.years[y][w], 0) * 100) / 100;
      const years = t.years.map((year, y) => ({ year, revenue: sumOf('revenue', y, 'budget'), planRevenue: sumOf('revenue', y, 'target'), ebitda: t.ebitda[y].budget, planEbitda: t.ebitda[y].target, capex: sumOf('capex', y, 'budget'), planCapex: sumOf('capex', y, 'target') }));
      const branches = f.regions.reduce((n, r) => n + (r.branches?.length || 0), 0) - s.regions.reduce((n, r) => n + (r.branches?.length || 0), 0);
      const result = { ok: true, saved: b?.preview !== true, source: f.source, plan, years, newCities: f.regions.length - s.regions.length, newBranches: branches };
      if (b?.preview === true) return result;
      await tx.budgetSettings.upsert({ where: { tenantId: ctx.tenantId }, update: { regions: f.regions as any, version: { increment: 1 } }, create: { tenantId: ctx.tenantId, regions: f.regions as any, params: s.params as any, version: 1 } });
      await this.storeGuide(tx, ctx, { ...s, regions: f.regions }, s.guidance, f.targets, f.structure);
      for (const p of plan) {
        if (p.action !== 'fill' && p.action !== 'replace') continue;
        const body = f.departments[p.department], l = last.get(p.department);
        const saved = l
          ? await tx.budgetSubmission.update({ where: { id: l.id }, data: { body: body as any, status: 'draft', version: { increment: 1 } } })
          : await tx.budgetSubmission.create({ data: { tenantId: ctx.tenantId, cycleId: id, department: p.department, body: body as any, createdBy: ctx.accountId } });
        await this.audit(tx, ctx, 'budget_saved', saved.id, { cycle: id, department: p.department, revision: saved.revision, source: f.source, ...totals(s.pack, body) });
      }
      await this.audit(tx, ctx, 'budget_first_loaded', ctx.tenantId, { cycle: id, source: f.source, departments: plan.map((p) => p.department + ':' + p.action) });
      return result;
    });
  }

  /** The structure can also be corrected by hand, for example who reports to whom. */
  @Put('structure') @Roles('owner')
  async saveStructure(@Context() ctx: Ctx, @Body() b: any) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const s = await this.settings(tx);
      let st: Structure;
      try { st = cleanStructure(b); } catch (e) { return asApp(e); }
      await this.storeGuide(tx, ctx, s, s.guidance, s.targets, st);
      await this.audit(tx, ctx, 'budget_structure_saved', ctx.tenantId, { boxes: st.nodes.length });
      return { ok: true };
    });
  }

  @Put('settings') @Roles('owner')
  async saveSettings(@Context() ctx: Ctx, @Body() b: any) {
    let regions, params: HrParams;
    try { regions = cleanRegions(b?.regions); params = cleanParams(b?.params); } catch (e) { return asApp(e); }
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const cur = await tx.budgetSettings.findFirst();
      if ((cur?.version ?? 0) !== b?.version) throw new AppError('stale_settings', 409);
      // a city still used by a budget line or position cannot disappear (rename it instead: its id stays)
      // (whole-company lines use no city); the same for a branch
      const keep = new Set(['company', ...regions.map((r) => r.id)]);
      const keepBranch = new Set(regions.flatMap((r) => (r.branches || []).map((x) => r.id + '/' + x.id)));
      for (const sub of await tx.budgetSubmission.findMany({ select: { body: true } })) {
        const body = sub.body as unknown as SubmissionBody;
        const used = [...(body?.lines || []).map((l) => l.region), ...(body?.positions || []).map((p) => p.region)].find((r) => !keep.has(r));
        if (used) throw new AppError('region_in_use:' + used, 409);
        const b2 = [...(body?.lines || []), ...(body?.positions || [])].find((x) => x.branch && !keepBranch.has(x.region + '/' + x.branch));
        if (b2) throw new AppError('branch_in_use:' + b2.branch, 409);
      }
      const saved = cur
        ? await tx.budgetSettings.update({ where: { tenantId: ctx.tenantId }, data: { regions: regions as any, params: params as any, version: { increment: 1 } } })
        : await tx.budgetSettings.create({ data: { tenantId: ctx.tenantId, regions: regions as any, params: params as any, version: 1 } });
      await this.audit(tx, ctx, 'budget_settings_saved', ctx.tenantId, { regions: regions.map((r) => r.id), params });
      return { ok: true, version: saved.version };
    });
  }

  @Post('cycles') @Roles('owner')
  async createCycle(@Context() ctx: Ctx, @Body() b: any) {
    const name = str(b?.name, 'name', 80);
    const startMonth = str(b?.startMonth, 'startMonth', 7);
    const months = Number(b?.months);
    try { monthKeys(startMonth, months); } catch (e) { asApp(e); }
    const deadline = b?.deadline ? str(b.deadline, 'deadline', 10) : null;
    if (deadline && !DATE.test(deadline)) throw new AppError('invalid_date:deadline');
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const c = await tx.budgetCycle.create({ data: { tenantId: ctx.tenantId, name, startMonth, months, deadline, createdBy: ctx.accountId } });
      await this.audit(tx, ctx, 'budget_cycle_created', c.id, { name, startMonth, months, deadline });
      return { ok: true, id: c.id };
    });
  }

  @Patch('cycles/:id') @Roles('owner')
  async updateCycle(@Context() ctx: Ctx, @Param('id') id: string, @Body() b: any) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const c = await this.cycle(tx, id);
      if (b?.version !== c.version) throw new AppError('stale_cycle', 409);
      const data: { status?: string; deadline?: string | null; name?: string } = {};
      if (b?.status !== undefined) { if (!['open', 'closed'].includes(b.status)) throw new AppError('invalid_status'); data.status = b.status; }
      if (b?.deadline !== undefined) { const d = b.deadline ? str(b.deadline, 'deadline', 10) : null; if (d && !DATE.test(d)) throw new AppError('invalid_date:deadline'); data.deadline = d; }
      if (b?.name !== undefined) data.name = str(b.name, 'name', 80);
      const u = await tx.budgetCycle.update({ where: { id }, data: { ...data, version: { increment: 1 } } });
      await this.audit(tx, ctx, 'budget_cycle_updated', id, data);
      return { ok: true, version: u.version };
    });
  }

  /** Where every department stands in a cycle: the owner's approval inbox. */
  @Get('cycles/:id/status') @Roles('owner', 'finance')
  async status(@Context() ctx: Ctx, @Param('id') id: string) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const c = await this.cycle(tx, id);
      const s = await this.settings(tx);
      const subs = await tx.budgetSubmission.findMany({ where: { cycleId: id }, orderBy: { revision: 'desc' } });
      const departments = s.pack.departments.map((d) => {
        const mine = subs.filter((x) => x.department === d.id);
        const last = mine[0], approved = mine.find((x) => x.status === 'approved');
        return {
          department: d.id, name: d.name, status: last?.status ?? 'not_started', revision: last?.revision ?? 0, version: last?.version ?? 0,
          updatedAt: last?.updatedAt ?? null, submittedAt: last?.submittedAt ?? null, reviewComment: last?.reviewComment ?? null,
          approvedRevision: approved?.revision ?? null, totals: last ? totals(s.pack, last.body as unknown as SubmissionBody) : null, years: last ? yearTotals(s.pack, last.body as unknown as SubmissionBody, monthKeys(c.startMonth, c.months)) : null,
          readiness: last ? readiness(last.body as unknown as SubmissionBody) : null
        };
      });
      return { ok: true, cycle: { id: c.id, name: c.name, status: c.status, deadline: c.deadline, monthKeys: monthKeys(c.startMonth, c.months) }, departments };
    });
  }

  @Get('cycles/:id/departments/:dept') @Roles('owner', 'finance', 'contributor')
  async getDept(@Context() ctx: Ctx, @Param('id') id: string, @Param('dept') dept: string) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const s = await this.settings(tx);
      this.dept(ctx, s.pack, dept);
      const c = await this.cycle(tx, id);
      const all = await tx.budgetSubmission.findMany({ where: { cycleId: id, department: dept }, orderBy: { revision: 'desc' } });
      const last = all[0];
      // the approval trail of this department only: its own submissions' audit entries, with who acted
      const ev = all.length ? await tx.auditEntry.findMany({ where: { entity: 'budget', entityId: { in: all.map((x) => x.id) } }, orderBy: { at: 'asc' }, take: 300 }) : [];
      const actorIds = [...new Set(ev.map((e) => e.actorId).filter((x): x is string => !!x))];
      const people = actorIds.length ? await tx.membership.findMany({ where: { accountId: { in: actorIds } }, include: { account: { select: { name: true } } } }) : [];
      const who = (id: string | null) => { const p = people.find((x) => x.accountId === id); return p ? { name: p.account.name, role: p.role } : null; };
      const history = ev.map((e) => {
        const ch = (e.changes || {}) as { revision?: number; comment?: string; revenue?: number; costs?: number; capex?: number; lines?: number };
        return { action: e.action.replace(/^budget_/, ''), at: e.at, by: who(e.actorId), revision: ch.revision ?? null, comment: ch.comment ?? null, total: Math.round((ch.revenue || 0) + (ch.costs || 0) + (ch.capex || 0)), lines: ch.lines ?? null };
      });
      return {
        ok: true, history, cycle: { id: c.id, name: c.name, status: c.status, deadline: c.deadline, monthKeys: monthKeys(c.startMonth, c.months) },
        department: dept,
        submission: last ? { id: last.id, revision: last.revision, status: last.status, version: last.version, body: last.body, submittedAt: last.submittedAt, reviewedAt: last.reviewedAt, reviewComment: last.reviewComment, updatedAt: last.updatedAt } : null,
        approvedRevision: all.find((x) => x.status === 'approved')?.revision ?? null,
        revisions: all.map((x) => ({ revision: x.revision, status: x.status, updatedAt: x.updatedAt }))
      };
    });
  }

  /** Saves a draft. Only a draft or a returned budget can change; the server recalculates every HR line. */
  @Put('cycles/:id/departments/:dept') @Roles('owner', 'finance', 'contributor')
  async saveDept(@Context() ctx: Ctx, @Param('id') id: string, @Param('dept') dept: string, @Body() b: any) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const s = await this.settings(tx);
      this.dept(ctx, s.pack, dept);
      const c = await this.cycle(tx, id);
      if (c.status !== 'open') throw new AppError('cycle_closed', 409);
      let body: SubmissionBody;
      try { body = cleanSubmission(b?.body, { pack: s.pack, dept, months: c.months, regions: s.regions.map((r) => r.id), branches: Object.fromEntries(s.regions.map((r) => [r.id, (r.branches || []).map((b) => b.id)])), params: s.params }); } catch (e) { return asApp(e); }
      const last = await this.latest(tx, id, dept);
      if ((last?.version ?? 0) !== b?.version) throw new AppError('stale_budget', 409);
      if (last && last.status === 'submitted') throw new AppError('budget_submitted', 409);
      if (last && last.status === 'approved') throw new AppError('budget_approved_start_revision', 409);
      const saved = last
        ? await tx.budgetSubmission.update({ where: { id: last.id }, data: { body: body as any, status: 'draft', version: { increment: 1 } } })
        : await tx.budgetSubmission.create({ data: { tenantId: ctx.tenantId, cycleId: id, department: dept, body: body as any, createdBy: ctx.accountId } });
      await this.audit(tx, ctx, 'budget_saved', saved.id, { cycle: id, department: dept, revision: saved.revision, ...totals(s.pack, body) });
      return { ok: true, version: saved.version, revision: saved.revision, body };
    });
  }

  private async move(ctx: Ctx, id: string, dept: string, b: any, from: string[], to: string, action: string, extra: (last: { body: unknown }) => object = () => ({})) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const s = await this.settings(tx);
      this.dept(ctx, s.pack, dept);
      const c = await this.cycle(tx, id);
      if (c.status !== 'open') throw new AppError('cycle_closed', 409);
      const last = await this.latest(tx, id, dept);
      if (!last) throw new AppError('not_found', 404);
      if (last.version !== b?.version) throw new AppError('stale_budget', 409);
      if (!from.includes(last.status)) throw new AppError('wrong_status:' + last.status, 409);
      const data = extra(last);
      const u = await tx.budgetSubmission.update({ where: { id: last.id }, data: { status: to, version: { increment: 1 }, ...data } });
      await this.audit(tx, ctx, action, last.id, { cycle: id, department: dept, revision: last.revision, ...totals(s.pack, last.body as unknown as SubmissionBody), ...('reviewComment' in data ? { comment: (data as any).reviewComment } : {}) });
      await followBudget(tx, ctx, id, dept, to);
      return { ok: true, status: u.status, version: u.version };
    });
  }

  @Post('cycles/:id/departments/:dept/submit') @Roles('owner', 'finance', 'contributor')
  submit(@Context() ctx: Ctx, @Param('id') id: string, @Param('dept') dept: string, @Body() b: any) {
    return this.move(ctx, id, dept, b, ['draft', 'returned'], 'submitted', 'budget_submitted', (last) => {
      if (!((last.body as SubmissionBody)?.lines?.length)) throw new AppError('empty_budget');
      return { submittedBy: ctx.accountId, submittedAt: new Date(), reviewComment: null };
    });
  }

  @Post('cycles/:id/departments/:dept/approve') @Roles('owner')
  approve(@Context() ctx: Ctx, @Param('id') id: string, @Param('dept') dept: string, @Body() b: any) {
    return this.move(ctx, id, dept, b, ['submitted'], 'approved', 'budget_approved', () => ({ reviewedBy: ctx.accountId, reviewedAt: new Date() }));
  }

  @Post('cycles/:id/departments/:dept/return') @Roles('owner', 'finance')
  sendBack(@Context() ctx: Ctx, @Param('id') id: string, @Param('dept') dept: string, @Body() b: any) {
    const comment = str(b?.comment, 'comment', 1000);
    return this.move(ctx, id, dept, b, ['submitted'], 'returned', 'budget_returned', () => ({ reviewedBy: ctx.accountId, reviewedAt: new Date(), reviewComment: comment }));
  }

  /** After approval, a change starts a new revision: a draft copy. The approved one stays as it was. */
  @Post('cycles/:id/departments/:dept/revise') @Roles('owner', 'finance', 'contributor')
  async revise(@Context() ctx: Ctx, @Param('id') id: string, @Param('dept') dept: string, @Body() b: any) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const s = await this.settings(tx);
      this.dept(ctx, s.pack, dept);
      const c = await this.cycle(tx, id);
      if (c.status !== 'open') throw new AppError('cycle_closed', 409);
      const last = await this.latest(tx, id, dept);
      if (!last || last.status !== 'approved') throw new AppError('not_approved', 409);
      if (last.version !== b?.version) throw new AppError('stale_budget', 409);
      const n = await tx.budgetSubmission.create({ data: { tenantId: ctx.tenantId, cycleId: id, department: dept, revision: last.revision + 1, body: last.body as any, createdBy: ctx.accountId } });
      await this.audit(tx, ctx, 'budget_revision_started', n.id, { cycle: id, department: dept, revision: n.revision });
      return { ok: true, revision: n.revision, version: n.version };
    });
  }

  /** The company budget: the latest approved revision of every department, added up. `include=submitted` previews what waits for approval. */
  @Get('cycles/:id/consolidated') @Roles('owner', 'finance')
  async consolidated(@Context() ctx: Ctx, @Param('id') id: string, @Query('include') include?: string) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const c = await this.cycle(tx, id);
      const s = await this.settings(tx);
      const subs = await tx.budgetSubmission.findMany({ where: { cycleId: id }, orderBy: { revision: 'desc' } });
      const use: Array<{ dept: string; body: SubmissionBody; status: string; revision: number }> = [];
      for (const d of s.pack.departments) {
        const mine = subs.filter((x) => x.department === d.id);
        const pick = (include === 'submitted' && mine[0]?.status === 'submitted') ? mine[0] : mine.find((x) => x.status === 'approved');
        if (pick) use.push({ dept: d.id, body: pick.body as unknown as SubmissionBody, status: pick.status, revision: pick.revision });
      }
      const keys = monthKeys(c.startMonth, c.months);
      const r = consolidate(s.pack, keys, use.map((u) => ({ dept: u.dept, body: u.body })));
      return { ok: true, cycle: { id: c.id, name: c.name, status: c.status, monthKeys: keys }, included: use.map((u) => ({ department: u.dept, status: u.status, revision: u.revision })), budget: r };
    });
  }

  // ---------------------------------------------------------------- explore and export
  /**
   * The budgets someone may look into: approved revisions, or the latest of each department (drafts included).
   * A department head only ever gets their own department, whatever the request asks for.
   */
  private async exploreEntries(tx: Tx, ctx: Ctx, pack: Pack, cycleId: string, scope: Scope, dept: string) {
    const only = ctx.role === 'contributor' ? ctx.department || '' : dept;
    if (ctx.role === 'contributor' && !only) throw new AppError('forbidden', 403);
    if (only && !deptOf(pack, only)) throw new AppError('not_found', 404);
    const subs = await tx.budgetSubmission.findMany({ where: { cycleId, ...(only ? { department: only } : {}) }, orderBy: { revision: 'desc' } });
    const depts = pack.departments.filter((d) => !only || d.id === only);
    const entries: ExploreEntry[] = [], statuses: Array<{ dept: string; status: string; revision: number | null }> = [];
    for (const d of depts) {
      const mine = subs.filter((x) => x.department === d.id), ok = mine.find((y) => y.status === 'approved');
      // preview = what the company budget shows with budgets waiting for approval: submitted if waiting, else approved
      const x = scope === 'approved' ? ok : scope === 'preview' ? (mine[0]?.status === 'submitted' ? mine[0] : ok) : mine[0];
      if (x) entries.push({ dept: d.id, status: x.status, revision: x.revision, body: x.body as unknown as SubmissionBody });
      statuses.push({ dept: d.id, status: mine[0]?.status || 'not_started', revision: mine[0]?.revision ?? null });
    }
    return { entries, statuses, only };
  }

  /** Every budget line the person may see, not added up: the explorer screen groups it by branch, city, month or week. */
  @Get('cycles/:id/explore') @Roles('owner', 'finance', 'contributor')
  async explore(@Context() ctx: Ctx, @Param('id') id: string, @Query('scope') scope: string) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const c = await this.cycle(tx, id), s = await this.settings(tx);
      const as = scopeOf(scope), e = await this.exploreEntries(tx, ctx, s.pack, id, as, '');
      return { ok: true, cycle: { id: c.id, name: c.name, status: c.status, monthKeys: monthKeys(c.startMonth, c.months) }, scope: as, statuses: e.statuses, rows: exploreRows(s.pack, e.entries) };
    });
  }

  /** The same figures as a designed Excel workbook. */
  @Get('cycles/:id/export.xlsx') @Roles('owner', 'finance', 'contributor')
  async exportXlsx(@Context() ctx: Ctx, @Param('id') id: string, @Query() qs: Record<string, unknown>, @Res() res: Response) {
    const one = (k: string) => (typeof qs[k] === 'string' ? (qs[k] as string).slice(0, 60) : '');
    const out = await this.db.inTenant(ctx.tenantId, async (tx) => {
      const c = await this.cycle(tx, id), s = await this.settings(tx), keys = monthKeys(c.startMonth, c.months);
      const scope = one('scope') === 'approved' ? 'approved' as const : 'latest' as const, lang = one('lang') === 'ar' ? 'ar' as const : 'en' as const;
      const e = await this.exploreEntries(tx, ctx, s.pack, id, scope, one('dept'));
      const region = one('region'), branch = one('branch'), L = (t: { en: string; ar: string }) => t[lang];
      const city = s.regions.find((r) => r.id === region), br = s.regions.flatMap((r) => r.branches || []).find((b) => b.id === branch);
      if ((region && region !== 'company' && !city) || (branch && branch !== '-' && !br)) throw new AppError('not_found', 404);
      const rows = filterRows(exploreRows(s.pack, e.entries), { region, branch });
      const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId } });
      const brandRow = await tx.branding.findFirst();
      const me = await tx.membership.findFirst({ where: { accountId: ctx.accountId }, include: { account: { select: { name: true } } } });
      let logo: Uint8Array | null = brandRow?.logo ? new Uint8Array(brandRow.logo) : null;
      if (!logo && tenant.name.trim().toLowerCase() === 'best gas') { try { logo = new Uint8Array(fs.readFileSync(path.resolve(__dirname, '../../web/public/bestgas-logo.png'))); } catch { logo = null; } }
      const info = logo ? imageInfo(logo) : null;
      // budget against actual is kept by item and city, so it cannot be cut by branch
      let actuals = null;
      if (!branch) {
        const all = await tx.budgetActual.findMany({ where: { cycleId: id } }), months = keys.filter((k) => all.some((a) => a.month === k));
        if (months.length) {
          const ok = (it: string) => !e.only || itemOf(s.pack, it)?.dept === e.only;
          const v = varianceRows(s.pack, keys, (await this.approved(tx, s.pack, id)).filter((a) => !e.only || a.dept === e.only), all.filter((a) => ok(a.item)).map((a) => ({ month: a.month, item: a.item, region: a.region, amount: Number(a.amount) })));
          actuals = { asOf: months[months.length - 1], rows: v.rows.filter((r) => !region || r.region === region).map((r) => { const t = lineToDate(r, keys, months); return { dept: r.dept, item: r.item, region: r.region, kind: r.kind, budget: t.budget, actual: t.actual }; }).filter((r) => r.budget || r.actual) };
        }
      }
      const t = { ...DEFAULT_THEME, ...((brandRow?.theme as Partial<Theme> | null) || {}) };
      const input: ExportInput = {
        lang, company: lang === 'ar' && tenant.nameAr ? tenant.nameAr : tenant.name, companyOther: lang === 'ar' ? tenant.name : tenant.nameAr || '', cycle: c.name, months: keys, pack: s.pack, regions: s.regions,
        entries: e.entries, rows, statuses: e.statuses, scope, single: e.only || null, by: me?.account.name || '', guidance: s.guidance, targets: ctx.role === 'contributor' ? null : s.targets, structure: ctx.role === 'contributor' ? null : s.structure, actuals, comments: await this.comments(tx, id, e.only || undefined),
        filters: [...(e.only ? [L(deptOf(s.pack, e.only)!.name)] : []), ...(region ? [city ? L(city.name) : lang === 'ar' ? 'الشركة كاملة' : 'Whole company'] : []), ...(branch ? [br ? L(br.name) : lang === 'ar' ? 'بدون فرع' : 'No branch given'] : [])],
        filtered: !!(region || branch), theme: t, logo: logo && info ? { data: logo, ...info } : null
      };
      await this.audit(tx, ctx, 'budget_exported', id, { scope, department: e.only || 'all', region: region || 'all', branch: branch || 'all', lines: rows.length });
      return { input, name: `${c.name}${e.only ? ' ' + e.only : ''} ${new Date().toISOString().slice(0, 10)}.xlsx` };
    });
    // built after the transaction: a big workbook must not hold the database
    const data = budgetWorkbook(out.input);
    const ascii = out.name.replace(/[^A-Za-z0-9 ._-]+/g, '').trim() || 'budget.xlsx';
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(out.name)}`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.send(Buffer.from(data));
  }

  // ---------------------------------------------------------------- actuals, variance, forecast
  /** Actuals of the round, month by month (SAR, excluding VAT). */
  @Get('cycles/:id/actuals') @Roles('owner', 'finance')
  async actuals(@Context() ctx: Ctx, @Param('id') id: string) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const c = await this.cycle(tx, id);
      const rows = await tx.budgetActual.findMany({ where: { cycleId: id }, orderBy: [{ month: 'asc' }, { item: 'asc' }] });
      return { ok: true, cycle: { id: c.id, name: c.name, monthKeys: monthKeys(c.startMonth, c.months) },
        rows: rows.map((r) => ({ month: r.month, item: r.item, region: r.region, amount: Number(r.amount), source: r.source })) };
    });
  }

  /** Loads actuals. Every month present in the upload (and any month named in `replace`) is replaced as a whole, so a re-import never doubles. */
  @Put('cycles/:id/actuals') @Roles('owner', 'finance')
  async saveActuals(@Context() ctx: Ctx, @Param('id') id: string, @Body() b: any) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const c = await this.cycle(tx, id);
      const s = await this.settings(tx);
      const keys = monthKeys(c.startMonth, c.months);
      let rows;
      try { rows = cleanActuals(b?.rows, s.pack, keys, s.regions.map((r) => r.id)); } catch (e) { return asApp(e); }
      const replace = new Set<string>([...rows.map((r) => r.month), ...(Array.isArray(b?.replace) ? b.replace.filter((m: unknown) => typeof m === 'string' && keys.includes(m)) : [])]);
      if (!replace.size) throw new AppError('nothing_to_load');
      const source = b?.source === 'csv' ? 'csv' : 'manual';
      await tx.budgetActual.deleteMany({ where: { cycleId: id, month: { in: [...replace] } } });
      if (rows.length) await tx.budgetActual.createMany({ data: rows.map((r) => ({ tenantId: ctx.tenantId, cycleId: id, month: r.month, item: r.item, region: r.region, amount: r.amount, source, createdBy: ctx.accountId })) });
      await this.audit(tx, ctx, 'budget_actuals_loaded', id, { months: [...replace].sort(), rows: rows.length, total: Math.round(rows.reduce((t, r) => t + r.amount, 0)), source });
      return { ok: true, months: [...replace].sort(), rows: rows.length };
    });
  }

  /** Budget (approved departments) against actual, by item and city, month by month. */
  @Get('cycles/:id/variance') @Roles('owner', 'finance')
  async variance(@Context() ctx: Ctx, @Param('id') id: string) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const c = await this.cycle(tx, id);
      const s = await this.settings(tx);
      const keys = monthKeys(c.startMonth, c.months);
      const approved = await this.approved(tx, s.pack, id);
      const acts = await tx.budgetActual.findMany({ where: { cycleId: id } });
      const v = varianceRows(s.pack, keys, approved, acts.map((a) => ({ month: a.month, item: a.item, region: a.region, amount: Number(a.amount) })));
      const comments = await this.comments(tx, id);
      return { ok: true, cycle: { id: c.id, name: c.name, monthKeys: keys }, included: approved.map((a) => ({ department: a.dept, revision: a.revision })), ...v, comments, rule: EXPLAIN_RULE };
    });
  }

  // ---------------------------------------------------------------- variance commentary
  /** The round's explanations, with who wrote and who reviewed them. `dept` limits them to one department. */
  private async comments(tx: Tx, cycleId: string, dept?: string) {
    const list = await tx.budgetComment.findMany({ where: { cycleId, ...(dept ? { department: dept } : {}) }, orderBy: { explainedAt: 'desc' } });
    const ids = [...new Set(list.flatMap((x) => [x.explainedBy, x.reviewedBy]).filter((x): x is string => !!x))];
    const people = ids.length ? await tx.membership.findMany({ where: { accountId: { in: ids } }, include: { account: { select: { name: true } } } }) : [];
    const who = (id: string | null) => people.find((p) => p.accountId === id)?.account.name ?? null;
    return list.map((x) => ({
      department: x.department, item: x.item, region: x.region, cause: x.cause, explanation: x.explanation, action: x.action, status: x.status,
      reply: x.reply, gap: Number(x.gap), asOf: x.asOf, explainedBy: who(x.explainedBy), explainedAt: x.explainedAt, reviewedBy: who(x.reviewedBy), reviewedAt: x.reviewedAt
    }));
  }
  private async lineNow(tx: Tx, pack: Pack, id: string, keys: string[], item: string, region: string) {
    const approved = await this.approved(tx, pack, id);
    const acts = await tx.budgetActual.findMany({ where: { cycleId: id, item, region } });
    const v = varianceRows(pack, keys, approved, acts.map((a) => ({ month: a.month, item: a.item, region: a.region, amount: Number(a.amount) })));
    // the year to date runs to the round's last month with any actual, not just this line's
    const all = await tx.budgetActual.findMany({ where: { cycleId: id }, select: { month: true }, distinct: ['month'] });
    const months = keys.filter((k) => all.some((a) => a.month === k));
    const row = v.rows.find((r) => r.item === item && r.region === region);
    return row ? lineToDate(row, keys, months) : null;
  }

  /** One department's budget against actual, year to date, line by line, with its explanations. Department heads see their own. */
  @Get('cycles/:id/departments/:dept/variance') @Roles('owner', 'finance', 'contributor')
  async deptVariance(@Context() ctx: Ctx, @Param('id') id: string, @Param('dept') dept: string) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const s = await this.settings(tx);
      this.dept(ctx, s.pack, dept);
      const c = await this.cycle(tx, id);
      const keys = monthKeys(c.startMonth, c.months);
      const approved = (await this.approved(tx, s.pack, id)).filter((a) => a.dept === dept);
      const deptItems = new Set(s.pack.items.filter((i) => i.dept === dept).map((i) => i.id));
      const acts = await tx.budgetActual.findMany({ where: { cycleId: id } });
      const allMonths = keys.filter((k) => acts.some((a) => a.month === k));
      const v = varianceRows(s.pack, keys, approved, acts.filter((a) => deptItems.has(a.item)).map((a) => ({ month: a.month, item: a.item, region: a.region, amount: Number(a.amount) })));
      const rows = v.rows.map((r) => ({ ...r, toDate: lineToDate(r, keys, allMonths) })).filter((r) => r.toDate.budget || r.toDate.actual);
      return { ok: true, cycle: { id: c.id, name: c.name, monthKeys: keys }, approved: approved.length > 0, actualMonths: allMonths, rows, comments: await this.comments(tx, id, dept), rule: EXPLAIN_RULE };
    });
  }

  /** The department explains a line's variance: why it moved and what it will do. Explaining again asks for a new review. */
  @Put('cycles/:id/commentary') @Roles('owner', 'finance', 'contributor')
  async explain(@Context() ctx: Ctx, @Param('id') id: string, @Body() b: any) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const s = await this.settings(tx);
      const it = itemOf(s.pack, str(b?.item, 'item', 80));
      if (!it) throw new AppError('unknown_item');
      this.dept(ctx, s.pack, it.dept);
      const region = str(b?.region, 'region', 80);
      if (region !== 'company' && !s.regions.some((r) => r.id === region)) throw new AppError('unknown_region');
      const c = await this.cycle(tx, id);
      let body;
      try { body = cleanCommentary(b); } catch (e) { return asApp(e); }
      const now = await this.lineNow(tx, s.pack, id, monthKeys(c.startMonth, c.months), it.id, region);
      if (!now || !now.asOf) throw new AppError('no_actuals', 409);
      const data = { ...body, status: 'explained', reply: null, reviewedBy: null, reviewedAt: null, gap: now.fav, asOf: now.asOf, explainedBy: ctx.accountId, explainedAt: new Date() };
      await tx.budgetComment.upsert({
        where: { cycleId_item_region: { cycleId: id, item: it.id, region } },
        create: { tenantId: ctx.tenantId, cycleId: id, department: it.dept, item: it.id, region, ...data },
        update: data
      });
      await this.audit(tx, ctx, 'budget_variance_explained', id, { department: it.dept, item: it.id, region, cause: body.cause, gap: now.fav, asOf: now.asOf });
      return { ok: true, comments: await this.comments(tx, id, it.dept) };
    });
  }

  /** Finance or the owner reviews an explanation: accept it, or send it back with a question. */
  @Post('cycles/:id/commentary/review') @Roles('owner', 'finance')
  async reviewComment(@Context() ctx: Ctx, @Param('id') id: string, @Body() b: any) {
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      await this.cycle(tx, id);
      const item = str(b?.item, 'item', 80), region = str(b?.region, 'region', 80);
      const status = b?.status === 'reopened' ? 'reopened' : 'reviewed';
      const reply = typeof b?.reply === 'string' ? b.reply.trim().slice(0, 800) : '';
      if (status === 'reopened' && !reply) throw new AppError('required:reply');
      const x = await tx.budgetComment.findUnique({ where: { cycleId_item_region: { cycleId: id, item, region } } });
      if (!x) throw new AppError('not_found', 404);
      await tx.budgetComment.update({ where: { id: x.id }, data: { status, reply: reply || null, reviewedBy: ctx.accountId, reviewedAt: new Date() } });
      await this.audit(tx, ctx, 'budget_variance_' + status, id, { department: x.department, item, region });
      return { ok: true, comments: await this.comments(tx, id) };
    });
  }

  /**
   * Step 4, the forecast: turns the approved budget into a cash plan (VAT added, net VAT paid the month after)
   * that every cash screen reads. Same name = a new version of the same plan; an engine check failure saves nothing.
   */
  @Post('cycles/:id/to-plan') @Roles('owner')
  async toPlan(@Context() ctx: Ctx, @Param('id') id: string, @Body() b: any) {
    const opening = Number(b?.openingCash);
    if (!Number.isFinite(opening) || Math.abs(opening) > 1e12) throw new AppError('invalid_number:openingCash');
    return this.db.inTenant(ctx.tenantId, async (tx) => {
      const c = await this.cycle(tx, id);
      const s = await this.settings(tx);
      const approved = await this.approved(tx, s.pack, id);
      if (!approved.length) throw new AppError('nothing_approved', 409);
      const name = `${c.name} - budget cash view`;
      const model = budgetToCashPlan(s.pack, monthKeys(c.startMonth, c.months), approved, { openingCash: opening, name }) as unknown as CoreModel;
      const r = forecast(model);
      if (r.checks.some((x) => !x.ok)) throw new AppError('plan_checks_failed', 422);
      const existing = await tx.plan.findFirst({ where: { name, status: { not: 'archived' } } });
      if (existing?.status === 'locked') throw new AppError('plan_locked', 409);
      const saved = existing
        ? await tx.plan.update({ where: { id: existing.id }, data: { model: model as any, version: { increment: 1 } } })
        : await tx.plan.create({ data: { tenantId: ctx.tenantId, name, model: model as any, createdBy: ctx.accountId } });
      await this.audit(tx, ctx, existing ? 'plan_refreshed' : 'plan_imported', saved.id, { name, from: 'budget', cycle: id, departments: approved.map((a) => a.dept + ' r' + a.revision), openingCash: opening });
      const N = r.l1.closing.length;
      return { ok: true, planId: saved.id, version: saved.version, closing: r.l1.closing[N - 1], lowest: Math.min(...r.l1.closing) };
    });
  }
}
