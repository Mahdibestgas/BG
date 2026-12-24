/**
 * Opening a number: every figure on screen is a sum of leaves (budget lines, payments, statement accounts). A leaf
 * carries its signed values by period and where it belongs; going deeper only ever filters and groups those leaves,
 * so each level adds back to the one above it.
 */
import type { ExploreRow, PlLine } from './explore';

export interface DrillKey { id: string; label: string }
export interface DrillLeaf { by: Record<string, DrillKey>; values: number[]; facts?: Array<[string, string]> }
export interface DrillGroup { id: string; label: string; total: number; values: number[]; count: number }
/** Periods included, first and last. */
export type DrillRange = [number, number];

const cents = (x: number) => Math.round(x * 100);
const total = (v: number[], [a, b]: DrillRange) => { let c = 0; for (let i = a; i <= b && i < v.length; i++) c += cents(v[i] || 0); return c; };

export const drillFilter = (leaves: DrillLeaf[], f: Record<string, string>) => leaves.filter((l) => Object.entries(f).every(([d, id]) => l.by[d]?.id === id));
export function drillValues(leaves: DrillLeaf[]): number[] {
  const n = Math.max(0, ...leaves.map((l) => l.values.length)), c = new Array<number>(n).fill(0);
  for (const l of leaves) l.values.forEach((v, i) => { c[i] += cents(v || 0); });
  return c.map((x) => x / 100);
}
export const drillTotal = (leaves: DrillLeaf[], r: DrillRange) => leaves.reduce((t, l) => t + total(l.values, r), 0) / 100;
/** One row per value of a dimension, largest first; nothing is dropped, so the rows add up to the level above. */
export function drillGroup(leaves: DrillLeaf[], dim: string, r: DrillRange): DrillGroup[] {
  const by = new Map<string, DrillLeaf[]>(), names = new Map<string, string>();
  for (const l of leaves) { const k = l.by[dim] || { id: '-', label: '–' }; names.set(k.id, k.label); const a = by.get(k.id); if (a) a.push(l); else by.set(k.id, [l]); }
  return [...by].map(([id, part]) => ({ id, label: names.get(id)!, total: drillTotal(part, r), values: drillValues(part), count: part.length }))
    .sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
}
/** The dimensions that still split the figure: one with a single value says nothing, except the last one, which is the line itself. */
export function drillNext(leaves: DrillLeaf[], dims: string[], used: Record<string, string>): string[] {
  const left = dims.filter((d) => !(d in used)), split = left.filter((d) => new Set(leaves.map((l) => l.by[d]?.id ?? '-')).size > 1);
  return split.length ? split : left.slice(-1).filter((d) => leaves.some((l) => l.by[d]));
}

/** What a budget figure is made of: which P&L lines count, and with which sign. */
export type DrillSign = Partial<Record<PlLine, 1 | -1>>;
export const DRILL_SIGNS = {
  revenue: { revenue: 1 }, cogs: { cogs: 1 }, opex: { opex: 1 }, eosb: { eosb: 1 }, capex: { capex: 1 }, financing: { financing: 1 },
  grossProfit: { revenue: 1, cogs: -1 },
  ebitda: { revenue: 1, cogs: -1, opex: -1, eosb: -1 },
  after: { revenue: 1, cogs: -1, opex: -1, eosb: -1, capex: -1, financing: -1 },
  /** Costs as the company budget counts them: everything but revenue and capital spending. */
  costs: { cogs: 1, opex: 1, eosb: 1, below: 1, financing: 1 },
  /** Cost of sales and running costs of the monthly chart: what sits between revenue and EBITDA. */
  running: { cogs: 1, opex: 1, eosb: 1 },
  /** A department's own running costs in the money-flow chart. */
  overhead: { opex: 1, eosb: 1, below: 1 },
  /** Every line whatever its type, as a department's own report adds them. */
  all: { revenue: 1, cogs: 1, opex: 1, eosb: 1, below: 1, capex: 1, financing: 1 },
  spend: { cogs: 1, opex: 1, eosb: 1, below: 1, capex: 1, financing: 1 },
  margin: { revenue: 1, cogs: -1, opex: -1, eosb: -1, below: -1, financing: -1 },
  net: { revenue: 1, cogs: -1, opex: -1, eosb: -1, below: -1, capex: -1, financing: -1 }
} satisfies Record<string, DrillSign>;
export type DrillMeasure = keyof typeof DRILL_SIGNS;

export interface BudgetFilter { dept?: string; region?: string; branch?: string; item?: string | string[]; group?: string; point?: string }
/** The budget rows behind a figure, with their sign. */
export function drillRows(rows: ExploreRow[], measure: DrillMeasure, f: BudgetFilter = {}): Array<{ row: ExploreRow; sign: 1 | -1 }> {
  const signs = DRILL_SIGNS[measure] as DrillSign, items = f.item === undefined ? null : Array.isArray(f.item) ? f.item : [f.item];
  return rows.filter((r) => signs[r.pl] && (!f.dept || r.dept === f.dept) && (!f.region || r.region === f.region) && (!f.branch || (r.branch || '-') === f.branch) && (!f.group || r.group.en === f.group) && (!f.point || (r.point || '-') === f.point) && (!items || items.includes(r.item)))
    .map((row) => ({ row, sign: signs[row.pl]! }));
}
