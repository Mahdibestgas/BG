/**
 * The company from the operating side: the chain of command from the CEO down (roles and headcount, never names or
 * pay), and for each branch its area, its sales points (the store and the cars) and the people who run them.
 */
import type { Txt } from './catalog';
import { BudgetError } from './index';
import type { CityDef } from './explore';

/** One box of the organisation chart. `network` marks the box the areas and branches hang under. */
export interface OrgNode { id: string; parent: string; title: Txt; own: number; outsourced: number; network?: boolean; note?: string }
export interface Structure { source: string; note: string; nodes: OrgNode[] }

/** What a branch runs with. Only these figures are kept, all optional. */
export const OPS_KEYS = ['stores', 'cars', 'storePos', 'carPos', 'managers', 'drivers', 'workers', 'own', 'outsourced', 'unitsDay', 'carUnitsDay'] as const;
export type OpsKey = (typeof OPS_KEYS)[number];
export type BranchOps = Partial<Record<OpsKey, number>>;
export const OPS_NAMES: Record<OpsKey, Txt> = {
  stores: { en: 'Stores', ar: 'المتاجر' }, cars: { en: 'Cars', ar: 'السيارات' }, storePos: { en: 'Store POS devices', ar: 'أجهزة نقاط البيع بالمتجر' }, carPos: { en: 'Car POS devices', ar: 'أجهزة نقاط البيع بالسيارات' },
  managers: { en: 'Branch managers', ar: 'مديرو الفروع' }, drivers: { en: 'Drivers', ar: 'السائقون' }, workers: { en: 'Store workers', ar: 'عمال المتجر' },
  own: { en: 'Own sponsorship', ar: 'على كفالة الشركة' }, outsourced: { en: 'Outsourced', ar: 'عمالة خارجية' }, unitsDay: { en: 'Cylinders a day', ar: 'أسطوانات يوميًا' }, carUnitsDay: { en: 'By cars a day', ar: 'منها بالسيارات يوميًا' }
};

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const count = (v: unknown) => { const n = v === undefined || v === null ? 0 : v; if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1e7) throw new BudgetError('invalid_number'); return Math.round(n * 100) / 100; };

export function cleanOps(v: unknown): BranchOps | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const out: BranchOps = {};
  for (const k of OPS_KEYS) if ((v as any)[k] !== undefined) out[k] = count((v as any)[k]);
  return Object.keys(out).length ? out : undefined;
}

/** One place that sells: the store, a car or a machine, named as in the sales system. */
export interface SalesUnit { kind: 'store' | 'car' | 'machine'; name: string; plate?: string; pos?: string }
export function cleanUnits(v: unknown): SalesUnit[] | undefined {
  if (!Array.isArray(v) || !v.length) return undefined;
  if (v.length > 80) throw new BudgetError('too_many:units');
  return v.map((u: any) => {
    const name = text(u?.name, 90), plate = text(u?.plate, 20), pos = text(u?.pos, 20);
    if (!name || !['store', 'car', 'machine'].includes(u?.kind)) throw new BudgetError('required:units');
    return { kind: u.kind, name, ...(plate ? { plate } : {}), ...(pos ? { pos } : {}) };
  });
}

export function cleanStructure(v: any): Structure {
  if (!v || !Array.isArray(v.nodes) || !v.nodes.length || v.nodes.length > 200) throw new BudgetError('required:structure');
  const ids = new Set<string>();
  const nodes = v.nodes.map((n: any): OrgNode => {
    const id = text(n?.id, 40), title = { en: text(n?.title?.en, 120), ar: text(n?.title?.ar, 120) }, parent = text(n?.parent, 40), note = text(n?.note, 200);
    // a box may only hang under a box already listed, so the chart can never loop
    if (!/^[a-z0-9_-]+$/.test(id) || ids.has(id) || !title.en || (parent ? !ids.has(parent) : ids.size > 0)) throw new BudgetError('invalid_id:structure');
    ids.add(id);
    return { id, parent, title: { en: title.en, ar: title.ar || title.en }, own: count(n.own), outsourced: count(n.outsourced), ...(n.network === true ? { network: true } : {}), ...(note ? { note } : {}) };
  });
  return { source: text(v.source, 200), note: text(v.note, 600), nodes };
}

/** Branches grouped the way they are managed: city, then area. */
export interface AreaGroup { key: string; region: string; city: Txt; area: Txt; branches: NonNullable<CityDef['branches']> }
export function areasOf(regions: CityDef[]): AreaGroup[] {
  const out: AreaGroup[] = [];
  for (const r of regions) for (const b of r.branches || []) {
    const area = b.area || r.name, key = r.id + '/' + area.en;
    let g = out.find((x) => x.key === key);
    if (!g) out.push((g = { key, region: r.id, city: r.name, area, branches: [] }));
    g.branches.push(b);
  }
  return out;
}
export function addOps(list: Array<BranchOps | undefined>): Required<BranchOps> {
  const out = Object.fromEntries(OPS_KEYS.map((k) => [k, 0])) as Required<BranchOps>;
  for (const o of list) if (o) for (const k of OPS_KEYS) out[k] = Math.round((out[k] + (o[k] || 0)) * 100) / 100;
  return out;
}
