/** A first budget prepared outside the app: cities and branches, targets, structure and one draft per department. */
import type { HrParams, Pack } from './catalog';
import { BudgetError, cleanRegions, cleanSubmission, deptOf, monthKeys, type SubmissionBody } from './index';
import type { CityDef } from './explore';
import { cleanStructure, type Structure } from './structure';
import { cleanTargets, type Targets } from './targets';

export interface FirstBudget { source: string; regions: CityDef[]; targets: Targets; structure: Structure; departments: Record<string, SubmissionBody> }
const same = (a: { en: string; ar: string }, b: { en: string; ar: string }) => a.en.trim().toLowerCase() === b.en.trim().toLowerCase() || a.ar.trim() === b.ar.trim();

/**
 * Adds the file's cities and branches to the company's own. Nothing is removed or renamed; a branch that is already
 * there (same id or same name) keeps its id, and `moved` says which file id it stands for.
 */
export function mergeRegions(mine: CityDef[], file: CityDef[]): { regions: CityDef[]; city: Record<string, string>; branch: Record<string, string> } {
  const regions: CityDef[] = mine.map((r) => ({ ...r, ...(r.branches ? { branches: r.branches.map((b) => ({ ...b })) } : {}) }));
  const city: Record<string, string> = {}, branch: Record<string, string> = {};
  for (const f of file) {
    let r = regions.find((x) => x.id === f.id) || regions.find((x) => same(x.name, f.name));
    if (!r) regions.push((r = { id: f.id, name: f.name }));
    city[f.id] = r.id;
    for (const b of f.branches || []) {
      const list = (r.branches ||= []);
      let have = list.find((x) => x.id === b.id) || list.find((x) => same(x.name, b.name));
      if (!have) {
        if (regions.some((x) => x !== r && x.branches?.some((y) => y.id === b.id))) throw new BudgetError('invalid_id:branches');
        list.push((have = { ...b }));
      } else { if (b.area) have.area = b.area; if (b.ops) have.ops = b.ops; if (b.units) have.units = b.units; if (b.costCentre) have.costCentre = b.costCentre; if (b.planned) have.planned = true; else delete have.planned; }
      branch[b.id] = have.id;
    }
  }
  return { regions: cleanRegions(regions), city, branch };
}

/** Checks the file against the company's catalogue and fits it to the round's months (a one-year round takes that year). */
export function cleanFirstBudget(input: any, c: { pack: Pack; regions: CityDef[]; params: HrParams; startMonth: string; months: number }): FirstBudget {
  if (input?.kind !== 'khitta-budget' || !input.departments || typeof input.departments !== 'object') throw new BudgetError('not_a_budget_file');
  const have = monthKeys(String(input.startMonth), Number(input.months)), want = monthKeys(c.startMonth, c.months);
  const at = have.indexOf(want[0]);
  if (at < 0 || at + want.length > have.length) throw new BudgetError('months_not_covered');
  const cut = (a: unknown) => (Array.isArray(a) && a.length === have.length ? a.slice(at, at + want.length) : a);
  const m = mergeRegions(c.regions, cleanRegions(input.regions));
  const place = (x: any) => ({ ...x, region: m.city[x.region] ?? x.region, ...(x.branch ? { branch: m.branch[x.branch] ?? x.branch } : {}) });
  const ctx = { pack: c.pack, months: c.months, regions: m.regions.map((r) => r.id), branches: Object.fromEntries(m.regions.map((r) => [r.id, (r.branches || []).map((b) => b.id)])), params: c.params };
  const departments: Record<string, SubmissionBody> = {};
  for (const [dept, b] of Object.entries(input.departments as Record<string, any>)) {
    if (!deptOf(c.pack, dept)) throw new BudgetError('unknown_department:' + dept);
    const lines = (Array.isArray(b?.lines) ? b.lines : []).map((l: any) => place({ ...l, ...(l.basis ? { basis: { ...l.basis, qty: cut(l.basis.qty) } } : { amounts: cut(l.amounts) }) }));
    const positions = (Array.isArray(b?.positions) ? b.positions : []).filter((p: any) => p.to >= at && p.from < at + want.length)
      .map((p: any) => place({ ...p, from: Math.max(0, p.from - at), to: Math.min(want.length - 1, p.to - at) }));
    const plan = b?.plan ? { ...b.plan, initiatives: (b.plan.initiatives || []).map((x: any) => ({ ...x, month: typeof x.month === 'number' && x.month >= at && x.month < at + want.length ? x.month - at : null })) } : undefined;
    departments[dept] = cleanSubmission({ lines, positions, study: b?.study, plan }, { ...ctx, dept });
  }
  return { source: String(input.source || '').slice(0, 200), regions: m.regions, targets: cleanTargets(c.pack, input.targets), structure: cleanStructure(input.structure), departments };
}
