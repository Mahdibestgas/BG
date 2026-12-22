/**
 * Targets from the approved business plan: one amount a year per plan line. A plan line is wider than a
 * catalogue item ("site costs"), so each line names the items it covers; an item belongs to one line at most.
 * Targets never change a budget: they sit next to it, year by year.
 */
import type { Pack, Txt } from './catalog';
import { BudgetError } from './index';

export const TARGET_KINDS = ['revenue', 'cogs', 'opex', 'zakat', 'noncash', 'capex', 'financing'] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];
export interface TargetLine { id: string; name: Txt; kind: TargetKind; items: string[]; amounts: number[] }
export interface Targets { source: string; scenario: string; note: string; years: string[]; lines: TargetLine[] }

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const r2 = (n: number) => Math.round(n * 100) / 100;

export function cleanTargets(pack: Pack, b: any): Targets {
  const source = text(b?.source, 160);
  if (!source || !Array.isArray(b?.years) || !Array.isArray(b?.lines)) throw new BudgetError('required');
  const years = b.years as unknown[];
  if (!years.length || years.length > 10 || new Set(years).size !== years.length || years.some((y) => typeof y !== 'string' || !/^20\d{2}$/.test(y))) throw new BudgetError('invalid_months');
  if (b.lines.length > 60) throw new BudgetError('too_many_lines');
  const known = new Set(pack.items.map((i) => i.id)), usedItems = new Set<string>(), ids = new Set<string>();
  const lines = b.lines.map((l: any): TargetLine => {
    const id = text(l?.id, 40), name = { en: text(l?.name?.en, 120), ar: text(l?.name?.ar, 120) };
    if (!/^[a-z0-9_]+$/.test(id) || ids.has(id) || !name.en) throw new BudgetError('required');
    ids.add(id);
    if (!TARGET_KINDS.includes(l.kind)) throw new BudgetError('unknown_item');
    if (!Array.isArray(l.items) || !l.items.length) throw new BudgetError('unknown_item');
    for (const i of l.items) { if (typeof i !== 'string' || !known.has(i) || usedItems.has(i)) throw new BudgetError('unknown_item'); usedItems.add(i); }
    if (!Array.isArray(l.amounts) || l.amounts.length !== years.length || l.amounts.some((v: unknown) => typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e12)) throw new BudgetError('invalid_number');
    return { id, name: { en: name.en, ar: name.ar || name.en }, kind: l.kind, items: [...l.items], amounts: l.amounts.map(r2) };
  });
  return { source, scenario: text(b.scenario, 160), note: text(b.note, 800), years: years as string[], lines };
}

/** What one department head may see: only the plan lines made up entirely of their own items. */
export function targetsForDept(pack: Pack, t: Targets, dept: string): Targets {
  const mine = new Set(pack.items.filter((i) => i.dept === dept).map((i) => i.id));
  return { ...t, lines: t.lines.filter((l) => l.items.every((i) => mine.has(i))) };
}

export interface TargetYear { year: string; months: number; target: number; budget: number }
export interface TargetRow { id: string; name: Txt; kind: TargetKind; years: TargetYear[] }
/** Target against budget for each calendar year of the round. A year the round covers in part takes that share of the target. */
export function compareTargets(t: Targets, monthKeys: string[], budget: Array<{ item: string; amounts: number[] }>): { years: string[]; rows: TargetRow[]; ebitda: TargetYear[]; outside: string[] } {
  const years = t.years.filter((y) => monthKeys.some((k) => k.startsWith(y + '-')));
  const covered = new Set(t.lines.flatMap((l) => l.items));
  const rows = t.lines.map((l): TargetRow => ({
    id: l.id, name: l.name, kind: l.kind,
    years: years.map((year) => {
      const at = monthKeys.flatMap((k, i) => (k.startsWith(year + '-') ? [i] : []));
      const own = budget.filter((b) => l.items.includes(b.item));
      return { year, months: at.length, target: r2(l.amounts[t.years.indexOf(year)] * at.length / 12), budget: r2(own.reduce((s, b) => s + at.reduce((x, i) => x + (b.amounts[i] || 0), 0), 0)) };
    })
  }));
  const ebitda = years.map((year, y) => {
    const add = (k: 'target' | 'budget') => r2(rows.reduce((s, r) => s + (r.kind === 'revenue' ? 1 : r.kind === 'cogs' || r.kind === 'opex' ? -1 : 0) * r.years[y][k], 0));
    return { year, months: rows[0]?.years[y].months ?? 0, target: add('target'), budget: add('budget') };
  });
  const outside = [...new Set(budget.filter((b) => !covered.has(b.item) && b.amounts.some((v) => v)).map((b) => b.item))];
  return { years, rows, ebitda, outside };
}
