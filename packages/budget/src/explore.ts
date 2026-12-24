/**
 * Looking at a budget from any side: department, city, branch, item, month, quarter or week. The screen and the
 * Excel export both use these functions, so they can never disagree.
 */
import type { Item, Kind, Pack, Txt } from './catalog';
import type { Line, SubmissionBody } from './index';
import type { BranchOps, SalesUnit } from './structure';

export interface Branch { id: string; name: Txt; area?: Txt; ops?: BranchOps; units?: SalesUnit[]; costCentre?: string; planned?: boolean }
export interface CityDef { id: string; name: Txt; branches?: Branch[] }

/** The P&L line a budget line belongs to: end of service is non-cash but counts in EBITDA, depreciation does not. */
export type PlLine = 'revenue' | 'cogs' | 'opex' | 'eosb' | 'below' | 'capex' | 'financing';
export const PL_LINES: PlLine[] = ['revenue', 'cogs', 'opex', 'eosb', 'below', 'capex', 'financing'];
export const PL_NAMES: Record<PlLine, Txt> = {
  revenue: { en: 'Revenue', ar: 'الإيرادات' }, cogs: { en: 'Cost of sales', ar: 'تكلفة المبيعات' }, opex: { en: 'Operating costs', ar: 'المصاريف التشغيلية' },
  eosb: { en: 'End of service (non-cash)', ar: 'نهاية الخدمة (غير نقدي)' }, below: { en: 'Depreciation and other non-cash', ar: 'الإهلاك وغير النقدي' },
  capex: { en: 'Capital spending', ar: 'النفقات الرأسمالية' }, financing: { en: 'Financing', ar: 'التمويل' }
};
export const plOf = (it: Item): PlLine => (it.kind === 'noncash' ? (it.ebitda ? 'eosb' : 'below') : it.kind);

export interface ExploreEntry { dept: string; status: string; revision: number; body: SubmissionBody }
export interface ExploreRow {
  dept: string; status: string; revision: number; item: string; group: Txt; name: Txt; kind: Kind; pl: PlLine;
  region: string; branch: string; point: string; desc: string; note: string; amounts: number[]; qty: number[] | null; price: number | null; people: boolean;
}
/** One row per budget line, nothing added up yet. */
export function exploreRows(pack: Pack, entries: ExploreEntry[]): ExploreRow[] {
  const out: ExploreRow[] = [];
  for (const e of entries) for (const l of e.body.lines as Line[]) {
    const it = pack.items.find((i) => i.id === l.item);
    if (!it) continue;
    out.push({
      dept: e.dept, status: e.status, revision: e.revision, item: it.id, group: it.group, name: it.name, kind: it.kind, pl: plOf(it),
      region: l.region, branch: l.branch || '', point: l.point || '', desc: l.desc || '', note: l.note || '', amounts: l.amounts, qty: l.basis ? l.basis.qty : null, price: l.basis ? l.basis.price : null, people: !!l.posId
    });
  }
  return out;
}

const cents = (x: number) => Math.round(x * 100);
const DAY = 86400000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

export interface Week { start: string; end: string; days: number; parts: Array<{ month: number; days: number }> }
/**
 * Calendar weeks, Sunday to Saturday, from the first day of the budget to its last. The first and last week can be
 * shorter. A week that crosses a month end takes its days from both months.
 */
export function weeksOf(monthKeys: string[]): Week[] {
  const start = Date.parse(monthKeys[0] + '-01T00:00:00Z');
  const lastKey = monthKeys[monthKeys.length - 1];
  const end = Date.UTC(+lastKey.slice(0, 4), +lastKey.slice(5, 7), 0);
  const out: Week[] = [];
  for (let d = start; d <= end; d += DAY) {
    const day = new Date(d).getUTCDay();
    if (!out.length || day === 0) out.push({ start: iso(d), end: iso(d), days: 0, parts: [] });
    const w = out[out.length - 1], m = monthKeys.indexOf(iso(d).slice(0, 7));
    w.end = iso(d); w.days++;
    const p = w.parts[w.parts.length - 1];
    if (p && p.month === m) p.days++; else w.parts.push({ month: m, days: 1 });
  }
  return out;
}
/**
 * Spreads monthly amounts over weeks by days. Rounding is carried forward inside each month, so the weeks of a month
 * add up to that month to the halala.
 */
export function toWeeks(amounts: number[], weeks: Week[]): number[] {
  const days = amounts.map((_, m) => weeks.reduce((t, w) => t + w.parts.filter((p) => p.month === m).reduce((a, p) => a + p.days, 0), 0));
  const seen = amounts.map(() => 0), given = amounts.map(() => 0);
  return weeks.map((w) => {
    let c = 0;
    for (const p of w.parts) {
      seen[p.month] += p.days;
      const upTo = Math.round((cents(amounts[p.month] || 0) * seen[p.month]) / days[p.month]);
      c += upTo - given[p.month];
      given[p.month] = upTo;
    }
    return c / 100;
  });
}

export type Span = 'month' | 'quarter' | 'week' | 'year';
export interface Period { key: string; start: string; end: string; index: number }
/** The columns of a view. Quarters are three months counted from the first month of the budget. */
export function periodsOf(span: Span, monthKeys: string[]): Period[] {
  const lastDay = (k: string) => iso(Date.UTC(+k.slice(0, 4), +k.slice(5, 7), 0));
  if (span === 'week') return weeksOf(monthKeys).map((w, i) => ({ key: 'w' + i, start: w.start, end: w.end, index: i }));
  if (span === 'month') return monthKeys.map((k, i) => ({ key: k, start: k + '-01', end: lastDay(k), index: i }));
  const size = span === 'quarter' ? 3 : monthKeys.length;
  const out: Period[] = [];
  for (let i = 0; i < monthKeys.length; i += size) out.push({ key: span[0] + i / size, start: monthKeys[i] + '-01', end: lastDay(monthKeys[Math.min(monthKeys.length, i + size) - 1]), index: i / size });
  return out;
}
export function toSpan(amounts: number[], span: Span, weeks: Week[]): number[] {
  if (span === 'month') return amounts;
  if (span === 'week') return toWeeks(amounts, weeks);
  const size = span === 'quarter' ? 3 : amounts.length, out: number[] = [];
  for (let i = 0; i < amounts.length; i += size) out.push(addUp(amounts.slice(i, i + size)));
  return out;
}
/** Sums in halalas, so long lists never drift. */
export const addUp = (a: number[]) => a.reduce((t, x) => t + cents(x || 0), 0) / 100;
export function addRows(list: number[][], n: number): number[] {
  const c = new Array<number>(n).fill(0);
  for (const a of list) for (let i = 0; i < n; i++) c[i] += cents(a[i] || 0);
  return c.map((x) => x / 100);
}

export type Measure = 'spend' | 'net' | PlLine;
/** What a row counts for in a measure: spend = every cost and capex; net = revenue less spend. */
export function weight(pl: PlLine, m: Measure): number {
  if (m === 'spend') return pl === 'revenue' ? 0 : 1;
  if (m === 'net') return pl === 'revenue' ? 1 : -1;
  return pl === m ? 1 : 0;
}
export interface ExploreFilter { dept?: string; region?: string; branch?: string; pl?: PlLine | ''; text?: string }
export function filterRows(rows: ExploreRow[], f: ExploreFilter): ExploreRow[] {
  const q = (f.text || '').trim().toLowerCase();
  return rows.filter((r) => (!f.dept || r.dept === f.dept) && (!f.region || r.region === f.region) && (!f.branch || (f.branch === '-' ? !r.branch : r.branch === f.branch)) && (!f.pl || r.pl === f.pl)
    && (!q || (r.name.en + ' ' + r.name.ar + ' ' + r.desc).toLowerCase().includes(q)));
}

export type Dim = 'dept' | 'region' | 'branch' | 'point' | 'group' | 'item' | 'pl' | 'line';
export interface Node { path: string; dim: Dim; id: string; row: ExploreRow; values: number[]; total: number; children: Node[]; lines: number }
const idOf = (r: ExploreRow, d: Dim, i: number) => (d === 'group' ? r.group.en : d === 'line' ? String(i) : d === 'branch' ? r.branch || '-' : d === 'point' ? r.point || '-' : r[d]);
/** A tree of totals: for example city, then branch, then department, then item. */
export function pivot(rows: ExploreRow[], dims: Dim[], measure: Measure, span: Span, monthKeys: string[]): { nodes: Node[]; total: number[] } {
  const weeks = span === 'week' ? weeksOf(monthKeys) : [];
  const n = periodsOf(span, monthKeys).length;
  const items = rows.map((r) => ({ r, w: weight(r.pl, measure) })).filter((x) => x.w !== 0).map(({ r, w }) => ({ r, v: toSpan(r.amounts, span, weeks).map((x) => x * w) }));
  const build = (list: typeof items, depth: number, path: string): Node[] => {
    const dim = dims[depth], by = new Map<string, typeof items>();
    list.forEach((x, i) => { const k = idOf(x.r, dim, i); const a = by.get(k); if (a) a.push(x); else by.set(k, [x]); });
    return [...by].map(([id, part]) => {
      const values = addRows(part.map((x) => x.v), n), p = path + '/' + id;
      return { path: p, dim, id, row: part[0].r, values, total: addUp(values), lines: part.length, children: depth + 1 < dims.length ? build(part, depth + 1, p) : [] };
    }).sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
  };
  return { nodes: dims.length ? build(items, 0, '') : [], total: addRows(items.map((x) => x.v), n) };
}
/** Every branch as a small P&L: what it earns, what it costs to run, what is invested in it. Overheads kept centrally are not shared out. */
export interface BranchPl { region: string; branch: string; revenue: number; store: number; cars: number; cogs: number; opex: number; people: number; capex: number; contribution: number }
export function branchPl(rows: ExploreRow[], range?: [number, number]): BranchPl[] {
  const by = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const k = r.region + '|' + r.branch, a = by.get(k) || {};
    const v = Math.round(addUp(range ? r.amounts.slice(range[0], range[1] + 1) : r.amounts) * 100), put = (x: string) => { a[x] = (a[x] || 0) + v; };
    if (r.pl === 'revenue') { put('revenue'); if (r.point) put(r.point); }
    else if (r.pl === 'cogs') put('cogs');
    else if (r.pl === 'opex' || r.pl === 'eosb') { put('opex'); if (r.dept === 'hr') put('people'); }
    else if (r.pl === 'capex') put('capex');
    by.set(k, a);
  }
  return [...by].map(([k, a]) => {
    const [region, branch] = k.split('|'), g = (x: string) => (a[x] || 0) / 100;
    return { region, branch, revenue: g('revenue'), store: g('store'), cars: g('cars'), cogs: g('cogs'), opex: g('opex'), people: g('people'), capex: g('capex'), contribution: ((a.revenue || 0) - (a.cogs || 0) - (a.opex || 0)) / 100 };
  }).sort((x, y) => y.revenue - x.revenue);
}
/** The figures at the top of every view. */
export function exploreKpi(rows: ExploreRow[]) {
  const of = (pl: PlLine) => addUp(rows.filter((r) => r.pl === pl).map((r) => addUp(r.amounts)));
  const revenue = of('revenue'), cogs = of('cogs'), opex = of('opex'), eosb = of('eosb'), below = of('below'), capex = of('capex'), financing = of('financing');
  return { revenue, cogs, opex, eosb, below, capex, financing, grossProfit: addUp([revenue, -cogs]), ebitda: addUp([revenue, -cogs, -opex, -eosb]), spend: addUp([cogs, opex, eosb, below, capex, financing]) };
}
