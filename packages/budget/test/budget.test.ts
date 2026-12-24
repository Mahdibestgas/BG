import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BudgetError, cleanSubmission, consolidate, KSA_HR_DEFAULTS, KSA_LPG, monthKeys, positionLines, type Position } from '../src';

const params = { ...KSA_HR_DEFAULTS, medicalAnnual: 1200 };
const regions = KSA_LPG.regions.map((r) => r.id);
const pos = (o: Partial<Position> = {}): Position => ({ id: 'p1', title: 'Driver', forDept: 'operations', region: 'riyadh', saudi: false, headcount: 10,
  basic: 2000, housing: 500, transport: 300, other: 0, from: 0, to: 11, eosbFullMonth: false, ...o });

test('every item belongs to a known department, and ids are unique', () => {
  const depts = new Set(KSA_LPG.departments.map((d) => d.id));
  assert.ok(KSA_LPG.items.every((i) => depts.has(i.dept)));
  assert.equal(new Set(KSA_LPG.items.map((i) => i.id)).size, KSA_LPG.items.length);
  for (const d of ['hr', 'operations', 'procurement', 'sales', 'sales_team', 'marketing', 'finance_admin']) assert.ok(depts.has(d), d);
});

test('month keys run across the year end', () => {
  assert.deepEqual(monthKeys('2026-11', 4), ['2026-11', '2026-12', '2027-01', '2027-02']);
  assert.throws(() => monthKeys('2026-13', 2), BudgetError);
});

test('HR calculator: non-Saudi driver, KSA costs per month', () => {
  const ls = positionLines(pos(), 12, params);
  const get = (item: string) => ls.find((l) => l.item === item)!.amounts[0];
  assert.equal(get('hr_salaries'), 28000);                 // (2000+500+300) x 10
  assert.equal(get('hr_gosi'), 500);                       // 2% of (2000+500) x 10
  assert.equal(get('hr_eosb'), 1166.67);                   // half a month a year of 2800, /12, x 10
  assert.equal(get('hr_levy'), 8000);                      // 800 x 10
  assert.equal(get('hr_iqama'), 625);                      // (650+100)/12 x 10
  assert.equal(get('hr_medical'), 1000);                   // 1200/12 x 10
});

test('HR calculator: Saudi employee pays GOSI at 11.75% within the cap, no levy, and only in their months', () => {
  const ls = positionLines(pos({ saudi: true, headcount: 1, basic: 50000, housing: 10000, transport: 0, from: 3, to: 5 }), 12, params);
  const gosi = ls.find((l) => l.item === 'hr_gosi')!;
  assert.equal(gosi.amounts[3], 5287.5);                   // 11.75% of the 45,000 cap
  assert.equal(gosi.amounts[2], 0); assert.equal(gosi.amounts[6], 0);
  assert.ok(!ls.some((l) => l.item === 'hr_levy' || l.item === 'hr_iqama'));
});

test('a submission keeps to its own department, its cities and its months, and HR lines are always recalculated', () => {
  const c = { pack: KSA_LPG, dept: 'hr', months: 12, regions, params };
  const forged = { id: 'x', item: 'hr_salaries', region: 'riyadh', desc: 'forged', amounts: new Array(12).fill(1), posId: 'p1' };
  const body = cleanSubmission({ positions: [pos()], lines: [forged] }, c);
  assert.ok(body.lines.every((l) => l.posId === 'p1'));
  assert.equal(body.lines.find((l) => l.item === 'hr_salaries')!.amounts[0], 28000, 'the forged salary line is replaced by the calculator');
  assert.throws(() => cleanSubmission({ lines: [{ id: 'a', item: 'op_fuel', region: 'riyadh', amounts: new Array(12).fill(1) }] }, c), /item_not_in_department/);
  assert.throws(() => cleanSubmission({ lines: [{ id: 'a', item: 'hr_overtime', region: 'mars', amounts: new Array(12).fill(1) }] }, c), /unknown_region/);
  assert.throws(() => cleanSubmission({ lines: [{ id: 'a', item: 'hr_overtime', region: 'riyadh', amounts: [1] }] }, c), /wrong_month_count/);
  assert.throws(() => cleanSubmission({ positions: [pos()] }, { ...c, dept: 'sales' }), /positions_hr_only/);
  const sales = cleanSubmission({ lines: [{ id: 's1', item: 'sa_branch_cash', region: 'jeddah', basis: { qty: new Array(12).fill(1000), price: 21.5 } }] }, { ...c, dept: 'sales' });
  assert.equal(sales.lines[0].amounts[0], 21500, 'quantity x price');
});

test('consolidation adds departments into revenue, gross profit, EBITDA and capex, by city', () => {
  const m = monthKeys('2027-01', 12), c = { pack: KSA_LPG, months: 12, regions, params };
  const twelve = (x: number) => new Array(12).fill(x);
  const sales = cleanSubmission({ lines: [{ id: 's', item: 'sa_branch_cash', region: 'riyadh', amounts: twelve(100000) }] }, { ...c, dept: 'sales' });
  const proc = cleanSubmission({ lines: [{ id: 'g', item: 'pr_gas', region: 'riyadh', amounts: twelve(80000) }, { id: 'cy', item: 'pr_cylinders', region: 'qassim', amounts: twelve(5000) }] }, { ...c, dept: 'procurement' });
  const hr = cleanSubmission({ positions: [pos({ headcount: 1, medicalAnnual: 0 })] }, { ...c, dept: 'hr' });
  const r = consolidate(KSA_LPG, m, [{ dept: 'sales', body: sales }, { dept: 'procurement', body: proc }, { dept: 'hr', body: hr }]);
  assert.equal(r.kpi.revenue, 1200000);
  assert.equal(r.kpi.grossProfit, 240000);
  const hrMonth = 2800 + 50 + 116.67 + 800 + 62.5;          // salary, GOSI 2%, end of service, levy, iqama+permit
  assert.equal(Math.round(r.kpi.ebitda), Math.round(240000 - hrMonth * 12));
  assert.equal(r.kpi.capex, 60000);
  assert.equal(r.byRegion.qassim.capex[0], 5000);
  assert.equal(r.headcount[0].nonSaudi, 1);
});

import { budgetToCashPlan, cleanActuals, cleanPlan, cleanStudy, favourable, varianceRows } from '../src';

test('study and plan are kept, trimmed and bounded', () => {
  const s = cleanStudy({ situation: '  Riyadh grew 40%  ', market: 'x'.repeat(10) });
  assert.equal(s.situation, 'Riyadh grew 40%'); assert.equal(s.capacity, '');
  assert.throws(() => cleanStudy({ market: 'x'.repeat(4001) }), /too_long:study.market/);
  const p = cleanPlan({ vision: 'Market leader in Qassim', objectives: [{ id: 'o1', text: 'More delivery', kpi: 'Orders a month', unit: 'orders', baseline: '1,200', target: 3000 }],
    initiatives: [{ id: 'i1', title: 'Launch app', month: 2, objective: 'o1' }, { id: 'i2', title: 'Ghost', objective: 'nope' }], risks: [{ id: 'r1', risk: 'Aramco price', impact: 'high' }] }, 12);
  assert.equal(p.objectives[0].baseline, 1200); assert.equal(p.initiatives[1].objective, '', 'an unknown objective link is dropped');
  assert.throws(() => cleanPlan({ initiatives: [{ id: 'x', title: 't', month: 12 }] }, 12), /invalid_months/);
});

test('budget against actual: rows by item and city, favourable sign per kind', () => {
  const m = monthKeys('2027-01', 3), c = { pack: KSA_LPG, months: 3, regions, params };
  const sales = cleanSubmission({ lines: [{ id: 's', item: 'sa_branch_cash', region: 'riyadh', amounts: [100, 100, 100] }] }, { ...c, dept: 'sales' });
  const acts = cleanActuals([{ month: '2027-01', item: 'sa_branch_cash', region: 'riyadh', amount: 120 }, { month: '2027-01', item: 'op_fuel', region: 'jeddah', amount: 50 }], KSA_LPG, m, regions);
  assert.throws(() => cleanActuals([{ month: '2026-12', item: 'op_fuel', region: 'riyadh', amount: 1 }], KSA_LPG, m, regions), /month_outside_cycle/);
  const v = varianceRows(KSA_LPG, m, [{ body: sales }], acts);
  assert.deepEqual(v.actualMonths, ['2027-01']);
  const rs = v.rows.find((r) => r.item === 'sa_branch_cash')!, fuel = v.rows.find((r) => r.item === 'op_fuel')!;
  assert.equal(favourable(rs.kind, rs.budget[0], rs.actual[0]), 20, 'more sales than budget is favourable');
  assert.equal(favourable(fuel.kind, fuel.budget[0], fuel.actual[0]), -50, 'unbudgeted fuel is unfavourable');
});

test('an approved budget becomes a cash plan: VAT added, spread by day, net VAT paid the month after', () => {
  const m = monthKeys('2027-01', 2), c = { pack: KSA_LPG, months: 2, regions, params };
  const sales = cleanSubmission({ lines: [{ id: 's', item: 'sa_branch_cash', region: 'riyadh', amounts: [31000, 28000] }] }, { ...c, dept: 'sales' });
  const hr = cleanSubmission({ positions: [pos({ headcount: 1, medicalAnnual: 0, from: 0, to: 1 })] }, { ...c, dept: 'hr' });
  const plan = budgetToCashPlan(KSA_LPG, m, [{ body: sales }, { body: hr }], { openingCash: 500000, name: 'Budget cash view' });
  assert.equal(plan.meta.startDate, '2027-01-01'); assert.equal(plan.meta.endDate, '2027-02-28'); assert.equal(plan.meta.weeks, 9);
  const s = plan.lines.find((l: any) => l.l3 === 'budget:sa_branch_cash');
  assert.equal(s.monthly[0], 35650, '31,000 + 15% VAT');
  assert.equal(Math.round(s.values.reduce((a: number, b: number) => a + b, 0)), Math.round(35650 + 32200));
  assert.ok(!plan.lines.some((l: any) => l.l3 === 'budget:hr_eosb'), 'end of service accrual is not cash');
  const v = plan.lines.find((l: any) => l.l3 === 'budget:vat');
  assert.equal(v.monthly[1], 4650, 'January output VAT on sales, paid end of February (salaries carry none)');
  assert.equal(v.monthly[0], 0);
});

test('whole-company lines and the full catalogue: every department has its items, ids are unique, cash categories are known', () => {
  const regions = KSA_LPG.regions.map((r) => r.id);
  const c = { pack: KSA_LPG, dept: 'operations', months: 12, regions, params: KSA_HR_DEFAULTS };
  const body = cleanSubmission({ lines: [{ id: 'w', item: 'op_tga', region: 'company', amounts: new Array(12).fill(5000) }] }, c);
  assert.equal(body.lines[0].region, 'company', 'a line for the whole company is accepted');
  for (const d of KSA_LPG.departments) assert.ok(KSA_LPG.items.filter((i) => i.dept === d.id).length >= 9, d.id + ' has a full list');
  assert.equal(new Set(KSA_LPG.items.map((i) => i.id)).size, KSA_LPG.items.length);
  const known = /^(|R_(CASH|POS|CUSTOMERS|TRANSFERS|OTHER)|P_(KHAZEEN|SUPPLIERS|PAYROLL|GOSI|RESIDENTS|RENT|UTILITIES|DIESEL|STAFF|GOV|BANK|ZATCA|LOAN|CAPEX|POS_FEES))$/;
  for (const i of KSA_LPG.items) assert.match(i.cash, known, i.id + ' maps to a known cash category');
  for (const i of KSA_LPG.items.filter((x) => x.kind !== 'noncash' && !x.cash)) assert.ok(['op_cylinder_loss', 'pr_gas_loss'].includes(i.id), i.id + ' has no cash effect on purpose');
});

test('variance commentary: the tolerance is 5% and 5,000 SAR, year to date runs to the last month with actuals', async () => {
  const { needsExplanation, lineToDate, cleanCommentary } = await import('../src/index');
  assert.equal(needsExplanation(100000, -4999), false, 'under 5,000 never needs one');
  assert.equal(needsExplanation(200000, -9000), false, '4.5% is inside the tolerance');
  assert.equal(needsExplanation(100000, 5000), true, 'favourable gaps are explained too');
  assert.equal(needsExplanation(0, -6000), true, 'spend with no budget');
  const row = { item: 'op_fuel', dept: 'operations', kind: 'opex' as const, region: 'riyadh', budget: [10000, 10000, 10000], actual: [12000, 13000, 0] };
  const t = lineToDate(row, ['2027-01', '2027-02', '2027-03'], ['2027-01', '2027-02']);
  assert.deepEqual(t, { budget: 20000, actual: 25000, fav: -5000, asOf: '2027-02', needs: true });
  assert.equal(lineToDate(row, ['2027-01', '2027-02', '2027-03'], []).needs, false, 'no actuals, nothing to explain');
  assert.equal(cleanCommentary({ cause: 'weird', explanation: ' x ' }).cause, 'other');
  assert.throws(() => cleanCommentary({ explanation: '' }));
});

test('explorer: weeks add back to every month, every view adds up to the same total, branches stay in their city', async () => {
  const { weeksOf, toWeeks, pivot, exploreRows, addUp, filterRows } = await import('../src/index');
  for (const start of ['2027-01', '2028-02', '2026-07']) {
    const keys = monthKeys(start, 12), w = weeksOf(keys);
    assert.equal(w.reduce((t, x) => t + x.days, 0), keys.reduce((t, k) => t + new Date(Date.UTC(+k.slice(0, 4), +k.slice(5, 7), 0)).getUTCDate(), 0), 'every day once');
    assert.ok(w.slice(1).every((x) => new Date(x.start).getUTCDay() === 0), 'weeks start on Sunday');
    const a = keys.map((_, i) => Math.round((1234.57 * (i + 1) - (i === 4 ? 9999.99 : 0)) * 100) / 100);
    assert.equal(addUp(toWeeks(a, w)), addUp(a));
    keys.forEach((_, m) => { const one = a.map((v, i) => (i === m ? v : 0)); assert.equal(addUp(toWeeks(one, w)), a[m], 'month ' + m); });
  }
  const keys = monthKeys('2027-01', 12), L = (id: string, item: string, region: string, branch: string, v: number) => ({ id, item, region, branch, desc: '', amounts: new Array(12).fill(v) });
  const rows = exploreRows(KSA_LPG, [{ dept: 'operations', status: 'approved', revision: 1, body: { lines: [L('1', 'op_fuel', 'riyadh', 'n', 100.33), L('2', 'op_rent', 'riyadh', 'n', 10), L('3', 'op_fuel', 'jeddah', '', 7)], positions: [] } }, { dept: 'sales', status: 'draft', revision: 1, body: { lines: [L('4', 'sa_branch_cash', 'riyadh', 'n', 1000)], positions: [] } }]);
  for (const span of ['month', 'week', 'quarter', 'year'] as const) for (const dims of [['region', 'branch', 'dept', 'item'], ['dept', 'group', 'item'], ['item', 'region', 'branch']] as any[]) {
    const p = pivot(rows, dims, 'spend', span, keys); assert.equal(addUp(p.total), 1407.96, span); assert.equal(addUp(p.nodes.map((x) => x.total)), 1407.96);
  }
  assert.equal(addUp(pivot(rows, ['dept'], 'net', 'month', keys).total), 10592.04);
  assert.equal(filterRows(rows, { region: 'riyadh', branch: 'n' }).length, 3); assert.equal(filterRows(rows, { branch: '-' }).length, 1);
});

test('horizon: a round can run 1, 2 or 3 years; 36 months is allowed and 37 is not', async () => {
  const { monthKeys, MAX_MONTHS, consolidate, KSA_LPG, cleanSubmission, KSA_HR_DEFAULTS } = await import('../src/index');
  assert.equal(MAX_MONTHS, 36, 'mid run is three years');
  for (const yrs of [1, 2, 3]) {
    const n = yrs * 12, keys = monthKeys('2027-01', n);
    assert.equal(keys.length, n);
    assert.equal(keys[0], '2027-01'); assert.equal(keys[n - 1], monthKeys('2027-01', n)[n - 1]);
  }
  assert.throws(() => monthKeys('2027-01', 37), /invalid_months/);
  assert.throws(() => monthKeys('2027-01', 0), /invalid_months/);
  // a 36-month submission cleans and consolidates (quarters derive from n, so 12 quarters)
  const regions = KSA_LPG.regions.map((r) => r.id);
  const body = cleanSubmission({ positions: [], lines: [{ id: 'a', item: 'op_rent', region: 'riyadh', desc: '', amounts: new Array(36).fill(1000) }] }, { pack: KSA_LPG, dept: 'operations', months: 36, regions, params: KSA_HR_DEFAULTS });
  const c = consolidate(KSA_LPG, monthKeys('2027-01', 36), [{ dept: 'operations', body }]);
  assert.equal(c.months.length, 36); assert.equal(c.total.opex.length, 36);
});

test('targets: yearly plan lines are checked, compared per calendar year, and split by department', async () => {
  const { cleanTargets, compareTargets, targetsForDept, monthKeys, KSA_LPG } = await import('../src/index');
  const L = (id: string, kind: string, items: string[], amounts: number[]) => ({ id, name: { en: id }, kind, items, amounts });
  const raw = { source: 'Plan', years: ['2027', '2028'], lines: [L('sales', 'revenue', ['sa_branch_cash', 'sa_branch_pos'], [1200, 2400]), L('rent', 'opex', ['op_rent'], [120, 240]), L('mixed', 'opex', ['op_fuel', 'st_fuel'], [12, 12]), L('zakat', 'zakat', ['fa_zakat'], [5, 5])] };
  const t = cleanTargets(KSA_LPG, raw);
  const c = compareTargets(t, monthKeys('2027-07', 12), [{ item: 'sa_branch_cash', amounts: new Array(12).fill(100) }, { item: 'op_rent', amounts: new Array(12).fill(10) }, { item: 'mk_digital', amounts: new Array(12).fill(1) }]);
  assert.deepEqual(c.years, ['2027', '2028']);
  assert.deepEqual(c.rows[0].years.map((y) => [y.months, y.target, y.budget]), [[6, 600, 600], [6, 1200, 600]], 'half of each year');
  assert.deepEqual(c.ebitda.map((y) => [y.target, y.budget]), [[534, 540], [1074, 540]], 'zakat stays out of EBITDA');
  assert.deepEqual(c.outside, ['mk_digital']);
  assert.deepEqual(targetsForDept(KSA_LPG, t, 'operations').lines.map((l) => l.id), ['rent'], 'a line shared with another department is hidden');
  for (const bad of [{ ...raw, source: '' }, { ...raw, years: ['2027', '2027'] }, { ...raw, years: ['27', '2028'] }, { ...raw, lines: [L('a', 'opex', ['nope'], [1, 1])] }, { ...raw, lines: [L('a', 'opex', ['op_rent'], [1])] }, { ...raw, lines: [L('a', 'opex', ['op_rent'], [-1, 1])] }, { ...raw, lines: [L('a', 'opex', ['op_rent'], [1, 1]), L('b', 'opex', ['op_rent'], [1, 1])] }, { ...raw, lines: [L('a', 'magic', ['op_rent'], [1, 1])] }, { ...raw, lines: [null] }])
    assert.throws(() => cleanTargets(KSA_LPG, bad), (e: any) => e.name !== 'TypeError' && !!e.code);
});

test('drill-down: every figure of the company budget opens to lines that add up to it, at every level', async () => {
  const { consolidate, exploreRows, drillRows, drillGroup, drillTotal, drillFilter, drillNext } = await import('../src/index');
  const n = 36, keys = Array.from({ length: n }, (_, i) => `${2027 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`);
  // one line of every item in the catalogue, in two cities, with halalas and different months
  const entries = KSA_LPG.departments.map((d) => ({ dept: d.id, body: { positions: [], lines: KSA_LPG.items.filter((i) => i.dept === d.id).flatMap((it, j) => ['riyadh', 'company'].map((region, r) => ({ id: it.id + r, item: it.id, region, desc: '', amounts: keys.map((_, k) => Math.round((1000.37 * (j + 1) + 17.11 * k + r * 3.33) * 100) / 100) }))) } as any }));
  const b = consolidate(KSA_LPG, keys, entries), rows = exploreRows(KSA_LPG, entries.map((e) => ({ ...e, status: 'approved', revision: 1 })));
  const s = (a: number[]) => a.reduce((x, y) => x + y, 0), full: [number, number] = [0, n - 1];
  const leaves = (m: any, f = {}): import('../src/index').DrillLeaf[] => drillRows(rows, m, f).map(({ row, sign }, i) => ({ by: { dept: { id: row.dept, label: row.dept }, region: { id: row.region, label: row.region }, item: { id: row.item, label: row.item }, line: { id: String(i), label: '' } }, values: row.amounts.map((v) => v * sign) }));
  const near = (a: number, c: number, what: string) => assert.ok(Math.abs(a - c) < 0.05, `${what}: ${a} against ${c}`);
  for (const [m, v] of [['revenue', b.kpi.revenue], ['grossProfit', b.kpi.grossProfit], ['ebitda', b.kpi.ebitda], ['capex', b.kpi.capex], ['financing', b.kpi.financing], ['after', b.kpi.netAfterCapex]] as const) near(drillTotal(leaves(m), full), v, m);
  for (const [d, k] of Object.entries(b.byDept)) { near(drillTotal(leaves('costs', { dept: d }), full), s(k.cogs) + s(k.opex) + s(k.noncash) + s(k.financing), d + ' costs'); near(drillTotal(leaves('overhead', { dept: d }), full), s(k.opex) + s(k.noncash), d + ' overhead'); }
  for (const [c, v] of Object.entries(b.byRegion)) { near(drillTotal(leaves('costs', { region: c }), full), s(v.costs), c); near(drillTotal(leaves('margin', { region: c }), full), s(v.revenue) - s(v.costs), c + ' margin'); }
  // one month, then level by level: the parts always add back to the whole
  const all = leaves('spend'), month: [number, number] = [14, 14];
  near(drillTotal(all, month), s(Object.values(b.byDept).map((k) => k.cogs[14] + k.opex[14] + k.noncash[14] + k.financing[14] + k.capex[14])), 'one month');
  const walk = (list: typeof all, used: Record<string, string>) => {
    const d = drillNext(list, ['dept', 'region', 'item', 'line'], used)[0]; if (!d) return;
    const g = drillGroup(list, d, full); near(s(g.map((x) => x.total)), drillTotal(list, full), 'level ' + d);
    if (list.length > 1 && g[0].count < list.length) walk(drillFilter(list, { [d]: g[0].id }), { ...used, [d]: g[0].id });
  };
  walk(all, {});
});

// ---- a small made-up company: two cities, three branches, a CEO and two employees
const firstFile = () => {
  const m = (x: number) => new Array(36).fill(x);
  return {
    kind: 'khitta-budget', source: 'Test plan', startMonth: '2027-01', months: 36,
    targets: { source: 'Test plan', scenario: '', note: '', years: ['2027', '2028', '2029'], lines: [
      { id: 'sales', name: { en: 'Sales', ar: 'المبيعات' }, kind: 'revenue', items: ['sa_branch_cash', 'sa_vending'], amounts: [3600, 3600, 3600] }, { id: 'people', name: { en: 'People', ar: 'الموظفون' }, kind: 'opex', items: ['hr_outsourced'], amounts: [1200, 1200, 1200] }] },
    regions: [{ id: 'riyadh', name: { en: 'Riyadh', ar: 'الرياض' }, branches: [{ id: 'north', name: { en: 'North', ar: 'الشمال' }, area: { en: 'North Riyadh', ar: 'شمال الرياض' }, ops: { stores: 1, cars: 3, own: 2, outsourced: 1, secret: 9 }, units: [{ kind: 'store', name: 'North store', pos: '7', secret: 1 }, { kind: 'car', name: 'North car', plate: 'ABC 1' }], costCentre: 'North centre' }, { id: 'next', name: { en: 'Next', ar: 'القادم' }, planned: true }] },
      { id: 'hail', name: { en: 'Hail', ar: 'حائل' }, branches: [{ id: 'hail1', name: { en: 'Hail', ar: 'حائل' } }] }],
    structure: { source: 'payroll', note: '', nodes: [{ id: 'ceo', parent: '', title: { en: 'CEO', ar: 'الرئيس' }, own: 1, outsourced: 0 }, { id: 'ops', parent: 'ceo', title: { en: 'Operations', ar: 'التشغيل' }, own: 1, outsourced: 1 }] },
    departments: {
      sales: { lines: [{ id: 's1', item: 'sa_branch_cash', region: 'riyadh', branch: 'north', point: 'store', desc: 'Store', amounts: m(100) }, { id: 's2', item: 'sa_branch_cash', region: 'riyadh', branch: 'north', point: 'cars', desc: 'Cars', amounts: m(150) }, { id: 's3', item: 'sa_vending', region: 'hail', branch: 'hail1', desc: '', amounts: m(50) }] },
      hr: { positions: [
        { id: 'E001', title: 'Driver E001', forDept: 'operations', region: 'riyadh', branch: 'north', saudi: false, headcount: 1, basic: 100, housing: 0, transport: 0, other: 0, from: 0, to: 35, eosbFullMonth: false, outsourced: true },
        { id: 'E002', title: 'Driver E002', forDept: 'operations', region: 'riyadh', branch: 'north', saudi: false, headcount: 1, basic: 2000, housing: 500, transport: 500, other: 0, from: 14, to: 35, eosbFullMonth: false, paysOwnFees: true }] }
    }
  };
};
test('outsourced staff cost their service only; staff who pay their own fees carry no levy or iqama', async () => {
  const { positionLines, DEFAULT_PARAMS } = await import('../src/index');
  const p: any = { ...firstFile().departments.hr.positions[1], from: 0, to: 11 }, items = (x: any) => positionLines(x, 12, DEFAULT_PARAMS).map((l) => l.item);
  assert.deepEqual(items({ ...p, paysOwnFees: undefined }), ['hr_salaries', 'hr_gosi', 'hr_eosb', 'hr_levy', 'hr_iqama']);
  assert.deepEqual(items(p), ['hr_salaries', 'hr_gosi', 'hr_eosb']);
  const out = positionLines({ ...p, outsourced: true }, 12, DEFAULT_PARAMS);
  assert.deepEqual(out.map((l) => [l.item, l.amounts[0]]), [['hr_outsourced', 3000]]);
});
test('a first budget adds its branches to the company, keeps what is there, and fits the months of the round', async () => {
  const { cleanFirstBudget, DEFAULT_PARAMS, compareTargets, consolidate, monthKeys, branchPl, exploreRows, areasOf, cleanStructure } = await import('../src/index');
  const mine = [{ id: 'c1', name: { en: 'Riyadh', ar: 'الرياض' }, branches: [{ id: 'b9', name: { en: 'north', ar: 'فرع' } }, { id: 'b8', name: { en: 'Old', ar: 'قديم' } }] }, { id: 'hq', name: { en: 'Head office', ar: 'المركز' } }];
  const go = (months: number, startMonth = '2027-01', f: any = firstFile()) => cleanFirstBudget(f, { pack: KSA_LPG, regions: mine as any, params: DEFAULT_PARAMS, startMonth, months });
  const f = go(36);
  assert.deepEqual(f.regions.map((r) => [r.id, (r.branches || []).map((b) => b.id)]), [['c1', ['b9', 'b8', 'next']], ['hq', []], ['hail', ['hail1']]], 'same names keep their own ids, nothing is removed');
  assert.deepEqual(f.regions[0].branches![0].ops, { stores: 1, cars: 3, own: 2, outsourced: 1 }, 'only known facts are kept');
  assert.deepEqual([f.regions[0].branches![0].units, f.regions[0].branches![0].costCentre], [[{ kind: 'store', name: 'North store', pos: '7' }, { kind: 'car', name: 'North car', plate: 'ABC 1' }], 'North centre']);
  assert.deepEqual([f.departments.sales.lines[0].region, f.departments.sales.lines[0].branch, f.departments.hr.positions[0].branch], ['c1', 'b9', 'b9']);
  const keys = monthKeys('2027-01', 36), t = compareTargets(f.targets, keys, consolidate(KSA_LPG, keys, Object.entries(f.departments).map(([dept, body]) => ({ dept, body }))).byItem);
  assert.deepEqual(t.rows.map((r) => r.years.map((y) => y.budget)), [[3600, 3600, 3600], [1200, 1200, 1200]]);
  const pl = branchPl(exploreRows(KSA_LPG, Object.entries(f.departments).map(([dept, body]) => ({ dept, body, status: 'draft', revision: 1 }))), [0, 11]).find((x) => x.branch === 'b9')!;
  assert.deepEqual([pl.revenue, pl.store, pl.cars, pl.people, pl.contribution], [3000, 1200, 1800, 1200, 1800]);
  assert.deepEqual(areasOf(f.regions).map((a) => [a.area.en, a.branches.length]), [['North Riyadh', 1], ['Riyadh', 2], ['Hail', 1]]);
  // a one-year round in 2028 takes that year; the second driver starts in March
  const y = go(12, '2028-01'); assert.equal(y.departments.sales.lines[0].amounts.length, 12); assert.deepEqual([y.departments.hr.positions[1].from, y.departments.hr.positions[1].to], [2, 11]);
  assert.throws(() => go(12, '2026-07'), /months_not_covered/); assert.throws(() => go(12, '2027-01', { a: 1 }), /not_a_budget_file/);
  const bad: any = firstFile(); bad.departments.sales.lines[0].point = 'truck'; assert.throws(() => go(12, '2027-01', bad), /unknown_point/);
  assert.throws(() => cleanStructure({ nodes: [{ id: 'a', parent: 'b', title: { en: 'A' } }, { id: 'b', parent: 'a', title: { en: 'B' } }] }), /invalid_id/, 'a loop is refused');
});
