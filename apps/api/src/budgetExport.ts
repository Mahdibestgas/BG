// The budget workbook. Every summary is a live SUMIFS formula over the "Budget lines" sheet, and carries the value the
// server calculated, so it reads correctly anywhere and recalculates in Excel. Weeks are the only calculated values
// written as figures: they come from the months by days, and the Checks sheet proves they add back.
import {
  addOps, addRows, addUp, areasOf, CAUSES, compareTargets, exploreKpi, OPS_NAMES, favourable, PL_LINES, PL_NAMES, STUDY_FIELDS, toWeeks, weeksOf,
  type CityDef, type ExploreEntry, type ExploreRow, type Pack, type PlLine, type Structure, type Targets, type Txt
} from '@cf13/budget';
import { A, Book, col, q, range, type Chart, type Series, type Sheet, type Style } from './xlsx';

export interface ExportInput {
  lang: 'en' | 'ar'; company: string; companyOther: string; cycle: string; months: string[]; pack: Pack; regions: CityDef[];
  entries: ExploreEntry[]; rows: ExploreRow[]; statuses: Array<{ dept: string; status: string; revision: number | null }>;
  scope: 'approved' | 'latest'; filters: string[]; filtered: boolean; single: string | null; by: string; guidance: { source: string; period: string; items: Record<string, number> } | null;
  actuals: { asOf: string; rows: Array<{ dept: string; item: string; region: string; kind: ExploreRow['kind']; budget: number; actual: number }> } | null;
  comments: Array<{ item: string; region: string; cause: string; explanation: string; action: string; status: string; reply: string | null }>;
  targets?: Targets | null; structure?: Structure | null;
  theme: { brand: string; brandDeep: string; brandSoft: string; paper: string; ink: string; ink2: string; rule: string };
  logo: { data: Uint8Array; ext: 'png' | 'jpeg'; w: number; h: number } | null;
}
const REC = '0A6FB5', PAY = 'C2552B', GOOD = '1F7A4D', WARN = '8F5A0C', BAD = 'B42318';
const CATS = ['3E6F9E', 'C08A2B', '7A5C99', '4C8C86', 'A65B72', '6B7F3A', '8A6F55'];
const MONEY = '#,##0;(#,##0);"-"', MONEY2 = '#,##0.00;(#,##0.00);"-"', PCT = '0.0%;(0.0%);"-"';

export function budgetWorkbook(o: ExportInput): Uint8Array {
  const ar = o.lang === 'ar', T = (en: string, a: string) => (ar ? a : en), L = (t?: Txt) => (t ? t[o.lang] || t.en : '');
  const th = o.theme, n = o.months.length;
  const MON = ar ? ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'] : ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const mon = (k: string) => MON[+k.slice(5, 7) - 1] + ' ' + k.slice(2, 4), day = (d: string) => +d.slice(8, 10) + ' ' + MON[+d.slice(5, 7) - 1];
  const ML = o.months.map(mon), nQ = Math.ceil(n / 3), qStart = +o.months[0].slice(5, 7) % 3 === 1;
  const QL = Array.from({ length: nQ }, (_, i) => { const k = o.months[i * 3]; return T('Q', 'ر') + (qStart ? Math.ceil(+k.slice(5, 7) / 3) + (n > 12 ? ' ' + k.slice(2, 4) : '') : i + 1); });
  // calendar years of the round, each with its first and last month; a round inside one year has no year columns
  const YR = [...new Set(o.months.map((k) => k.slice(0, 4)))].map((y) => { const at = o.months.flatMap((k, i) => (k.startsWith(y) ? [i] : [])); return { y, a: at[0], b: at[at.length - 1] }; });
  const nY = YR.length > 1 ? YR.length : 0;

  // ---- names used as SUMIFS criteria: unique, and without characters Excel treats as wildcards or operators
  const safe = (s: string) => s.replace(/[*?~]/g, ' ').replace(/^[<>=\s]+/, '').replace(/\s+/g, ' ').trim().slice(0, 200) || '—';
  const uniq = (list: Array<[string, string]>) => { const used = new Set<string>(), m = new Map<string, string>(); for (const [id, name] of list) { let x = safe(name), i = 2; while (used.has(x.toLowerCase())) x = safe(name) + ' (' + i++ + ')'; used.add(x.toLowerCase()); m.set(id, x); } return m; };
  const WHOLE = T('Whole company', 'الشركة كاملة'), NOBR = T('No branch given', 'بدون فرع');
  const deptN = uniq(o.pack.departments.map((d) => [d.id, L(d.name)]));
  const cityN = uniq([['company', WHOLE], ...o.regions.map((r): [string, string] => [r.id, L(r.name)])]);
  const brN = uniq([['-', NOBR], ...o.regions.flatMap((r) => (r.branches || []).map((b): [string, string] => [r.id + '/' + b.id, L(r.name) + ' · ' + L(b.name)]))]);
  const itemN = uniq(o.pack.items.map((i) => [i.id, L(i.name)]));
  const plN = uniq(PL_LINES.map((p) => [p, L(PL_NAMES[p])]));
  const D = (id: string) => deptN.get(id) || safe(id), C = (id: string) => cityN.get(id) || safe(id), I = (id: string) => itemN.get(id) || safe(id), P = (p: PlLine) => plN.get(p)!;
  const brKey = (r: ExploreRow) => (r.branch ? r.region + '/' + r.branch : '-'), B = (r: ExploreRow) => brN.get(brKey(r)) || safe(r.branch);
  const PT = (p: string) => (p === 'store' ? T('Store', 'المتجر') : p === 'cars' ? T('Cars', 'السيارات') : '');
  const STAT: Record<string, string> = { approved: T('Approved', 'معتمدة'), submitted: T('Waiting for approval', 'بانتظار الاعتماد'), draft: T('Draft', 'مسودة'), returned: T('Returned', 'أعيدت'), not_started: T('Not started', 'لم تبدأ') };
  const statColor = (s: string) => (s === 'approved' ? GOOD : s === 'submitted' ? WARN : s === 'returned' ? BAD : th.ink2);

  const ink = th.ink.replace('#', ''), mut = th.ink2.replace('#', ''), brand = th.brand.replace('#', ''), deep = th.brandDeep.replace('#', ''), soft = th.brandSoft.replace('#', ''), paper = th.paper.replace('#', ''), rule = th.rule.replace('#', '');
  const end: 'right' | 'left' = ar ? 'left' : 'right', start: 'right' | 'left' = ar ? 'right' : 'left';
  const S = {
    head: { b: true, color: 'FFFFFF', fill: brand, h: 'center', wrap: true } as Style, headL: { b: true, color: 'FFFFFF', fill: brand, h: start, indent: 1 } as Style,
    lab: { color: ink, h: start, indent: 1, bottom: rule, rtl: ar } as Style, labB: { b: true, color: ink, fill: soft, h: start, indent: 1, top: brand, bottom: brand, rtl: ar } as Style,
    num: { color: ink, num: MONEY, h: end, bottom: rule } as Style, numB: { b: true, color: ink, fill: soft, num: MONEY, h: end, top: brand, bottom: brand } as Style,
    key: { b: true, color: ink, fill: soft, num: MONEY, h: end, top: brand, bottom: brand, dbl: true } as Style, keyL: { b: true, color: ink, fill: soft, h: start, indent: 1, top: brand, bottom: brand, dbl: true, rtl: ar } as Style,
    pct: { color: mut, num: PCT, h: end, bottom: rule, i: true } as Style, note: { i: true, color: mut, sz: 9, h: start, wrap: true, v: 'top', rtl: ar } as Style,
    sec: { b: true, sz: 12, color: deep, h: start, bottom: brand, rtl: ar } as Style, txt: { color: ink, h: start, wrap: true, v: 'top', bottom: rule, indent: 1, rtl: ar } as Style
  };
  const bk = new Book({ rtl: ar, title: `${o.company} · ${o.cycle}`, creator: o.company, logo: o.logo });

  // ---- sheet names, in order
  const N = {
    cover: T('Cover', 'الغلاف'), dash: T('Dashboard', 'لوحة المؤشرات'), ex: T('Explorer', 'المستكشف'), pl: T('P&L by month', 'النتائج شهريًا'), dept: T('Departments', 'الإدارات'), city: T('Cities', 'المدن'),
    br: T('Branches', 'الفروع'), brd: T('Branch detail', 'تفصيل الفروع'), wk: T('Weeks', 'الأسابيع'), item: T('Items', 'البنود'), ppl: T('People', 'الموظفون'), yr: T('Yearly summary', 'الملخص السنوي'), tg: T('Plan against budget', 'الخطة مقابل الميزانية'), bpl: T('Branch P&L', 'أرباح وخسائر الفروع'), org: T('Structure', 'الهيكل التشغيلي'), act: T('Budget vs actual', 'الميزانية والفعلي'),
    plan: T('Study and plan', 'الدراسة والخطة'), lines: T('Budget lines', 'سطور الميزانية'), chk: T('Checks', 'المطابقات'), data: T('Chart data', 'بيانات الرسوم')
  };
  const rows = o.rows, weeks = weeksOf(o.months), kpi = exploreKpi(rows);
  const hasRev = rows.some((r) => r.pl === 'revenue'), showEbitda = hasRev && !o.single && !o.filtered;
  const spendRows = rows.filter((r) => r.pl !== 'revenue'), revRows = rows.filter((r) => r.pl === 'revenue');
  const sumRows = (l: ExploreRow[]) => addRows(l.map((r) => r.amounts), n);
  const deptIds = o.pack.departments.map((d) => d.id).filter((d) => rows.some((r) => r.dept === d));
  const cityIds = ['company', ...o.regions.map((r) => r.id)].filter((c) => rows.some((r) => r.region === c));
  for (const r of rows) { if (!deptIds.includes(r.dept)) deptIds.push(r.dept); if (!cityIds.includes(r.region)) cityIds.push(r.region); }
  const brOf = (c: string) => { const keys = o.regions.find((r) => r.id === c)?.branches?.map((b) => b.id) || []; const used = [...new Set(rows.filter((r) => r.region === c).map((r) => r.branch))]; return [...keys.filter((b) => used.includes(b)), ...used.filter((b) => b && !keys.includes(b)), ...(used.includes('') ? [''] : [])]; };
  const people = o.entries.flatMap((e) => e.body.positions.filter((p) => rows.some((r) => r.people && r.dept === e.dept && r.region === p.region && r.branch === (p.branch || ''))).map((p) => ({ p, e, cost: addRows(e.body.lines.filter((l) => l.posId === p.id).map((l) => l.amounts), n) })));
  const anyBranch = rows.some((r) => r.branch) || o.regions.some((r) => r.branches?.length);

  // ---- page header shared by every inner sheet
  const order: Sheet[] = [];
  const page = (name: string, title: string, sub: string, lastCol: number, tab = brand) => {
    const s = bk.add(name); s.tab = tab; order.push(s);
    s.w(0, 2); s.ht(0, 8); s.ht(1, 30); s.ht(2, 18); s.ht(3, 8);
    s.fill(0, 0, 3, lastCol, { fill: paper }); s.merge(1, 1, 1, Math.max(1, lastCol - 2)); s.merge(2, 1, 2, Math.max(1, lastCol - 2));
    s.set(1, 1, title, { b: true, sz: 18, color: deep, fill: paper, h: start, rtl: ar }); s.set(2, 1, sub, { i: true, sz: 9, color: mut, fill: paper, h: start, rtl: ar });
    s.set(1, lastCol, T('‹ Cover', '‹ الغلاف'), { u: true, sz: 9, color: brand, fill: paper, h: end }); s.link(1, lastCol, N.cover);
    return s;
  };
  const base = T('SAR, excluding VAT', 'بالريال وبدون ضريبة القيمة المضافة') + ' · ' + o.cycle;

  // ---- the line sheet: the one place figures are stored. Columns are fixed, so formulas can point at them.
  const LC = { no: 1, dept: 2, stat: 3, pl: 4, group: 5, item: 6, city: 7, br: 8, pt: 9, desc: 10, qty: 11, price: 12, tot: 13, m: 14, y: 14 + o.months.length }, L0 = 6, Ln = L0 + Math.max(1, rows.length) - 1;
  const lr = (c: number) => `${q(N.lines)}!${range(L0, c, Ln, c)}`;
  const lit = (s: string) => '"' + s.replace(/"/g, '""') + '"';
  type Crit = Partial<Record<'dept' | 'pl' | 'item' | 'city' | 'br' | 'pt', string>> & { not?: PlLine };
  /** SUMIFS over the lines for one month (or the total column). */
  const si = (c: number, k: Crit) => {
    const parts: string[] = [];
    for (const f of ['dept', 'pl', 'item', 'city', 'br', 'pt'] as const) if (k[f]) parts.push(lr(LC[f]) + ',' + lit(k[f]!));
    if (k.not) parts.push(lr(LC.pl) + ',' + lit('<>' + P(k.not)));
    return parts.length ? `SUMIFS(${lr(c)},${parts.join(',')})` : `SUM(${lr(c)})`;
  };

  /** One table of months: label, months, quarters, total and share. Returns the rows it used. */
  type Row = { label: string; crit?: Crit; f?: (c: string) => string; v: number[]; kind?: 'sub' | 'key' | 'plain' | 'pct'; level?: number };
  const table = (s: Sheet, r0: number, head: string, list: Row[], opt: { quarters?: boolean; share?: number; heat?: boolean } = {}) => {
    const c0 = 2, cq = c0 + n, quarters = opt.quarters !== false && nQ > 1, cy = quarters ? cq + nQ : cq, ct = cy + nY, cs = ct + 1;
    s.set(r0, 1, head, S.headL); ML.forEach((x, i) => s.set(r0, c0 + i, x, S.head)); if (quarters) QL.forEach((x, i) => s.set(r0, cq + i, x, { ...S.head, fill: deep }));
    for (let k = 0; k < nY; k++) s.set(r0, cy + k, YR[k].y, { ...S.head, fill: deep });
    s.set(r0, ct, T('Total', 'الإجمالي'), { ...S.head, fill: deep }); s.ht(r0, 22);
    if (opt.share !== undefined) s.set(r0, cs, T('Share', 'النسبة'), { ...S.head, fill: deep });
    list.forEach((x, i) => {
      const r = r0 + 1 + i, st = x.kind === 'key' ? S.key : x.kind === 'sub' ? S.numB : x.kind === 'pct' ? S.pct : S.num, ls = x.kind === 'key' ? S.keyL : x.kind === 'sub' ? S.labB : x.kind === 'pct' ? { ...S.lab, i: true, color: mut } : S.lab;
      s.set(r, 1, x.label, { ...ls, indent: 1 + (x.level || 0) }); if (x.level) s.outline.set(r, x.level);
      const pct = x.kind === 'pct';
      for (let m = 0; m < n; m++) s.set(r, c0 + m, x.v[m], st, x.f ? x.f(col(c0 + m)) : si(LC.m + m, x.crit!));
      if (quarters) for (let k = 0; k < nQ; k++) { const a = c0 + k * 3, b = Math.min(c0 + n - 1, a + 2), v = pct ? x.v[n + k] : addUp(x.v.slice(k * 3, k * 3 + 3)); s.set(r, cq + k, v, pct ? st : { ...st, fill: x.kind === 'plain' || !x.kind ? paper : st.fill }, x.f && (pct) ? x.f(col(cq + k)) : `SUM(${A(r, a)}:${A(r, b)})`); }
      for (let k = 0; k < nY; k++) { const y = YR[k], v = pct ? x.v[n + nQ + k] : addUp(x.v.slice(y.a, y.b + 1)); s.set(r, cy + k, v, pct ? st : { ...st, b: true, fill: x.kind === 'plain' || !x.kind ? paper : st.fill }, pct ? x.f!(col(cy + k)) : `SUM(${A(r, c0 + y.a)}:${A(r, c0 + y.b)})`); }
      const tot = pct ? x.v[x.v.length - 1] : addUp(x.v.slice(0, n));
      s.set(r, ct, tot, pct ? st : { ...st, b: true }, pct ? x.f!(col(ct)) : `SUM(${A(r, c0)}:${A(r, c0 + n - 1)})`);
      if (opt.share !== undefined) s.set(r, cs, opt.share ? tot / opt.share : 0, S.pct, `IFERROR(${A(r, ct)}/${A(r0 + list.length, ct, true)},0)`);
    });
    const plain = list.map((x, i) => (x.kind && x.kind !== 'plain' ? -1 : r0 + 1 + i)).filter((r) => r >= 0);
    if (plain.length > 1) { s.bars(range(plain[0], ct, plain[plain.length - 1], ct), opt.heat ? 'BBD7EC' : 'DDD6C4'); if (opt.heat) s.heat(range(plain[0], c0, plain[plain.length - 1], c0 + n - 1), 'FFFFFF', soft); }
    s.w(1, 48); for (let c = c0; c <= ct; c++) s.w(c, 13); s.w(cs, 10);
    return { first: r0 + 1, last: r0 + list.length, ct, next: r0 + list.length + 3 };
  };
  const wide = 2 + n + (nQ > 1 ? nQ : 0) + nY + 1;

  // ================================================================ cover
  const cov = bk.add(N.cover); cov.tab = deep; cov.landscape = false; cov.onePage = true; cov.zoom = 100;
  [3, 28, 24, 11, 15, 15, 10, 3].forEach((w, i) => cov.w(i, w));
  cov.fill(0, 0, 11, 7, { fill: deep }); cov.ht(0, 20); for (let r = 1; r < 5; r++) cov.ht(r, 22);
  cov.logoAt = [1, 1, 84];
  if (o.logo) cov.fill(1, 1, 4, 1, { fill: deep });
  cov.merge(6, 1, 6, 6, { fill: deep }); cov.set(6, 1, o.company, { b: true, sz: 26, color: 'FFFFFF', fill: deep, h: start, rtl: ar }); cov.ht(6, 38);
  cov.merge(7, 1, 7, 6, { fill: deep }); cov.set(7, 1, o.companyOther, { sz: 13, color: 'E6E1D3', fill: deep, h: start }); cov.ht(7, 22);
  cov.merge(8, 1, 8, 6, { fill: deep }); cov.set(8, 1, o.cycle + (o.single ? ' · ' + D(o.single) : ''), { b: true, sz: 16, color: 'FFFFFF', fill: deep, h: start, rtl: ar }); cov.ht(8, 28);
  cov.merge(9, 1, 9, 6, { fill: deep }); cov.set(9, 1, `${ML[0]} – ${ML[n - 1]} · ${T('SAR, excluding VAT', 'بالريال وبدون ضريبة القيمة المضافة')}`, { color: 'E6E1D3', fill: deep, h: start, rtl: ar });
  cov.fill(12, 0, 12, 7, { fill: brand }); cov.ht(12, 5);
  const facts: Array<[string, string]> = [[T('Budgets included', 'الميزانيات المشمولة'), o.scope === 'approved' ? T('Approved only', 'المعتمدة فقط') : T('Latest entered, including drafts and budgets waiting for approval', 'آخر ما أُدخل، ويشمل المسودات وما ينتظر الاعتماد')],
    [T('Filter', 'التصفية'), o.filters.length ? o.filters.join(' · ') : T('None: everything is included', 'بدون: كل شيء مشمول')], [T('Prepared', 'أُعدّ في'), new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') + T(' Riyadh time', ' بتوقيت الرياض') + ' · ' + o.by],
    [T('Weeks', 'الأسابيع'), T('Sunday to Saturday, spread from each month by days. They are not a separate weekly budget.', 'من الأحد إلى السبت، موزعة من كل شهر حسب الأيام. وليست ميزانية أسبوعية مستقلة.')]];
  facts.forEach(([a, b], i) => { const r = 14 + i; cov.set(r, 1, a, { b: true, color: mut, h: start, rtl: ar }); cov.merge(r, 2, r, 6); cov.set(r, 2, b, { color: ink, h: start, wrap: true, rtl: ar }); cov.ht(r, 32); });
  // department status is filled after the other sheets know their names
  let cr = 19; cov.merge(cr, 1, cr, 6, S.sec); cov.set(cr, 1, T('Departments', 'الإدارات'), S.sec); cr++;
  [T('Department', 'الإدارة'), T('Status', 'الحالة'), T('Revenue', 'الإيرادات'), T('Spending', 'الإنفاق'), T('Lines', 'السطور')].forEach((x, i) => cov.set(cr, 1 + i + (i > 0 ? 1 : 0), x, i < 2 ? S.headL : S.head)); cov.set(cr, 2, T('Status', 'الحالة'), S.headL); cov.set(cr, 3, T('Revision', 'المراجعة'), S.head);
  cr++;
  for (const st of o.statuses) {
    const mine = rows.filter((r) => r.dept === st.dept), rv = addUp(mine.filter((r) => r.pl === 'revenue').map((r) => addUp(r.amounts))), sp = addUp(mine.filter((r) => r.pl !== 'revenue').map((r) => addUp(r.amounts)));
    cov.set(cr, 1, D(st.dept), S.lab); cov.set(cr, 2, STAT[st.status] || st.status, { ...S.lab, b: true, color: statColor(st.status) }); cov.set(cr, 3, st.revision, { ...S.num, h: 'center' });
    cov.set(cr, 4, rv, S.num, si(LC.tot, { dept: D(st.dept), pl: P('revenue') })); cov.set(cr, 5, sp, S.num, si(LC.tot, { dept: D(st.dept), not: 'revenue' })); cov.set(cr, 6, mine.length, { ...S.num, num: '0;-0;"-"', h: 'center' }, `COUNTIFS(${lr(LC.dept)},${lit(D(st.dept))})`);
    cr++;
  }
  const contentsAt = cr + 1;

  // ================================================================ dashboard (its figures come from Chart data)
  const dash = page(N.dash, T('Dashboard', 'لوحة المؤشرات'), base + (o.filters.length ? ' · ' + o.filters.join(' · ') : ''), 24);
  for (let c = 1; c <= 24; c++) dash.w(c, 7.6);
  const data = new Map<string, { ref: string; cats: string }>();
  const dat = bk.add(N.data); dat.tab = rule; dat.w(0, 2); let dr = 1;
  dat.set(0, 1, T('These figures feed the charts. They are formulas over the budget lines.', 'هذه الأرقام تغذي الرسوم البيانية وهي معادلات على سطور الميزانية.'), S.note); dat.w(1, 40); for (let c = 2; c < 14; c++) dat.w(c, 15);
  /** A block of chart figures: one category per row, one series per column. */
  const block = (key: string, cats: string[], cols: Array<{ name: string; v: number[]; f: (i: number, r: number) => string | undefined }>) => {
    dr += 2; const h = dr; dat.set(h, 1, key, S.headL); cols.forEach((c, j) => dat.set(h, 2 + j, c.name, S.head));
    cats.forEach((x, i) => { dr++; dat.set(dr, 1, x, S.lab); cols.forEach((c, j) => dat.set(dr, 2 + j, c.v[i], S.num, c.f(i, dr))); });
    const ref = (j: number) => `${q(N.data)}!${range(h + 1, 2 + j, h + cats.length, 2 + j)}`;
    data.set(key, { ref: '', cats: `${q(N.data)}!${range(h + 1, 1, h + cats.length, 1)}` });
    return { cats: { ref: `${q(N.data)}!${range(h + 1, 1, h + cats.length, 1)}`, values: cats }, ref, first: h + 1 };
  };
  const revM = sumRows(revRows), spM = sumRows(spendRows);
  const ebM = addRows([revM, ...(['cogs', 'opex', 'eosb'] as PlLine[]).map((p) => sumRows(rows.filter((r) => r.pl === p)).map((x) => -x))], n), netM = addRows([revM, spM.map((x) => -x)], n);
  const bM = block('months', ML, [
    { name: T('Revenue', 'الإيرادات'), v: revM, f: (i) => si(LC.m + i, { pl: P('revenue') }) }, { name: T('Spending', 'الإنفاق'), v: spM, f: (i) => si(LC.m + i, { not: 'revenue' }) },
    { name: showEbitda ? 'EBITDA' : T('Revenue less spending', 'الإيرادات ناقص الإنفاق'), v: showEbitda ? ebM : netM, f: (i, r) => (showEbitda ? `${A(r, 2)}-${si(LC.m + i, { pl: P('cogs') })}-${si(LC.m + i, { pl: P('opex') })}-${si(LC.m + i, { pl: P('eosb') })}` : `${A(r, 2)}-${A(r, 3)}`) }
  ]);
  const cum = (a: number[]) => a.reduce<number[]>((t, x) => [...t, addUp([t[t.length - 1] || 0, x])], []);
  const tot = (l: ExploreRow[]) => addUp(l.map((r) => addUp(r.amounts)));
  const dSp = deptIds.map((d) => ({ d, v: tot(spendRows.filter((r) => r.dept === d)) })).filter((x) => x.v !== 0).sort((a, b) => b.v - a.v);
  const bD = block('departments', dSp.map((x) => D(x.d)), [{ name: T('Spending', 'الإنفاق'), v: dSp.map((x) => x.v), f: (i) => si(LC.tot, { dept: D(dSp[i].d), not: 'revenue' }) }]);
  const cSp = cityIds.map((c) => ({ c, s: tot(spendRows.filter((r) => r.region === c)), r: tot(revRows.filter((r) => r.region === c)) })).sort((a, b) => b.s + b.r - a.s - a.r);
  const bC = block('cities', cSp.map((x) => C(x.c)), [{ name: T('Revenue', 'الإيرادات'), v: cSp.map((x) => x.r), f: (i) => si(LC.tot, { city: C(cSp[i].c), pl: P('revenue') }) }, { name: T('Spending', 'الإنفاق'), v: cSp.map((x) => x.s), f: (i) => si(LC.tot, { city: C(cSp[i].c), not: 'revenue' }) }]);
  const byItem = new Map<string, ExploreRow[]>(); for (const r of spendRows) byItem.set(r.item, [...(byItem.get(r.item) || []), r]);
  const top = [...byItem].map(([i, l]) => ({ i, v: tot(l) })).sort((a, b) => b.v - a.v).slice(0, 10);
  const bT = block('items', top.map((x) => I(x.i)), [{ name: T('Spending', 'الإنفاق'), v: top.map((x) => x.v), f: (i) => si(LC.tot, { item: I(top[i].i), not: 'revenue' }) }]);
  const bS = block('department months', ML, dSp.map((x) => ({ name: D(x.d), v: sumRows(spendRows.filter((r) => r.dept === x.d)), f: (i: number) => si(LC.m + i, { dept: D(x.d), not: 'revenue' }) })));
  const wkOf = (l: ExploreRow[]) => addRows(l.map((r) => toWeeks(r.amounts, weeks)), weeks.length);
  const wkL = weeks.map((w, i) => T('W', 'أ') + (i + 1)), wRev = wkOf(revRows), wSp = wkOf(spendRows);
  const bBr = (() => { const keys = [...new Set(rows.filter((r) => r.branch).map(brKey))].map((k) => ({ k, s: tot(spendRows.filter((r) => brKey(r) === k && r.branch)), r: tot(revRows.filter((r) => brKey(r) === k && r.branch)) })).sort((a, b) => b.s + b.r - a.s - a.r).slice(0, 15);
    return keys.length ? { keys, b: block('branches', keys.map((x) => brN.get(x.k) || x.k), [{ name: T('Revenue', 'الإيرادات'), v: keys.map((x) => x.r), f: (i) => si(LC.tot, { br: brN.get(keys[i].k) || safe(keys[i].k), pl: P('revenue') }) }, { name: T('Spending', 'الإنفاق'), v: keys.map((x) => x.s), f: (i) => si(LC.tot, { br: brN.get(keys[i].k) || safe(keys[i].k), not: 'revenue' }) }]) } : null; })();
  const unit = T('M', 'م'), scale = Math.max(kpi.revenue, kpi.spend) / Math.max(1, n) >= 1e6 ? `#,##0.0,,"${unit}"` : `#,##0,"${T('k', 'ألف')}"`;
  const ser = (name: string, ref: string, values: number[], color: string, x: Partial<Series> = {}): Series => ({ name, ref, values, color, ...x });
  // the cards
  const peak = spM.length ? spM.indexOf(Math.max(...spM)) : 0;
  const avgT = T('average a month ', 'متوسط شهري '), ofRev = T('% of revenue', '% من الإيرادات');
  const share = (v: number) => (kpi.revenue ? (Math.round(v / kpi.revenue * 1000) / 10).toFixed(1) + ofRev : ''), shareF = (top: string) => `IFERROR(TEXT((${top})/${si(LC.tot, { pl: P('revenue') })}*100,"0.0")&${lit(ofRev)},"")`;
  const ebF = `SUM(${bM.ref(2)})`, gpF = `${si(LC.tot, { pl: P('revenue') })}-${si(LC.tot, { pl: P('cogs') })}`;
  const cards: Array<{ l: string; v: number | string; f?: string; c: string; num?: string; s: string; sf?: string }> = [
    ...(hasRev ? [{ l: T('Revenue', 'الإيرادات'), v: kpi.revenue, f: si(LC.tot, { pl: P('revenue') }), c: REC, s: avgT + Math.round(kpi.revenue / n).toLocaleString('en-US'), sf: `${lit(avgT)}&TEXT(${si(LC.tot, { pl: P('revenue') })}/${n},"#,##0")` }] : []),
    { l: T('Spending', 'الإنفاق'), v: kpi.spend, f: si(LC.tot, { not: 'revenue' }), c: PAY, s: avgT + Math.round(kpi.spend / n).toLocaleString('en-US'), sf: `${lit(avgT)}&TEXT(${si(LC.tot, { not: 'revenue' })}/${n},"#,##0")` },
    ...(showEbitda ? [{ l: 'EBITDA', v: kpi.ebitda, f: ebF, c: kpi.ebitda < 0 ? BAD : GOOD, s: share(kpi.ebitda), sf: shareF(ebF) },
      { l: T('Gross profit', 'مجمل الربح'), v: kpi.grossProfit, f: gpF, c: kpi.grossProfit < 0 ? BAD : GOOD, s: share(kpi.grossProfit), sf: shareF(gpF) }] : []),
    { l: T('Capital spending', 'النفقات الرأسمالية'), v: kpi.capex, f: si(LC.tot, { pl: P('capex') }), c: brand, s: T('included in spending', 'ضمن الإنفاق') },
    { l: T('Highest spending month', 'أعلى شهر إنفاقًا'), v: rows.length ? ML[peak] : '–', f: rows.length ? `INDEX(${bM.cats.ref},MATCH(MAX(${bM.ref(1)}),${bM.ref(1)},0))` : undefined, c: WARN, s: rows.length ? Math.round(spM[peak]).toLocaleString('en-US') : '', sf: rows.length ? `TEXT(MAX(${bM.ref(1)}),"#,##0")` : undefined },
    ...(people.length && !showEbitda ? [{ l: T('Headcount', 'عدد الموظفين'), v: people.reduce((t, x) => t + x.p.headcount, 0), c: brand, num: '0', s: T('people', 'موظفًا') }] : []),
    { l: T('Budget lines', 'سطور الميزانية'), v: rows.length, f: `COUNTA(${lr(LC.item)})`, c: mut, num: '0', s: T(`${deptIds.length} departments, ${cityIds.filter((c) => c !== 'company').length} cities`, `${deptIds.length} إدارات، ${cityIds.filter((c) => c !== 'company').length} مدن`) }
  ].slice(0, 6);
  dash.onePage = true; dash.landscape = false; dash.ht(4, 6); dash.ht(5, 18); dash.ht(6, 30); dash.ht(7, 18);
  cards.forEach((k, i) => {
    const c1 = 1 + i * 4, c2 = c1 + 3;
    for (let r = 5; r <= 7; r++) { dash.set(r, c1, null, { fill: 'FFFFFF' }); for (let c = c1; c < c2; c++) dash.set(r, c, null, { fill: 'FFFFFF', bottom: r === 7 ? rule : undefined, top: r === 5 ? k.c : undefined }); }
    dash.merge(5, c1, 5, c2 - 1); dash.merge(6, c1, 6, c2 - 1); dash.merge(7, c1, 7, c2 - 1);
    dash.set(5, c1, k.l, { color: mut, sz: 9, h: start, top: k.c, fill: 'FFFFFF', rtl: ar }); dash.set(6, c1, k.v, { b: true, sz: 18, color: k.c, h: start, fill: 'FFFFFF', num: k.num || MONEY }, k.f); dash.set(7, c1, k.s, { i: true, sz: 8, color: mut, h: start, fill: 'FFFFFF', bottom: rule, rtl: ar }, k.sf);
  });
  const CH: Chart[] = [];
  const grid = (i: number, span = 1): Chart['at'] => { const r = 9 + Math.floor(i / 2) * 17, c = 1 + (i % 2) * 12; return [r, span === 1 && i % 2 ? c : c, r + 16, span === 2 ? c + 23 : c + 11]; };
  let gi = 0; // a chart left alone on its row takes the whole row
  const addChart = (c: Omit<Chart, 'at'>, span = 1) => { if (span === 2 && gi % 2) { CH[CH.length - 1].at[3] = 24; gi++; } CH.push({ ...c, at: grid(gi, span) }); gi += span; };
  if (rows.length) {
    addChart({ kind: 'column', title: hasRev ? T('Revenue and spending by month', 'الإيرادات والإنفاق شهريًا') : T('Spending by month', 'الإنفاق شهريًا'), num: scale, cats: bM.cats, series: [...(hasRev ? [ser(T('Revenue', 'الإيرادات'), bM.ref(0), revM, REC)] : []), ser(T('Spending', 'الإنفاق'), bM.ref(1), spM, PAY), ...(hasRev ? [ser(showEbitda ? 'EBITDA' : T('Difference', 'الفرق'), bM.ref(2), showEbitda ? ebM : netM, ink, { line: true })] : [])] }, 2);
    if (dSp.length > 1) addChart({ kind: 'doughnut', title: T('Spending by department', 'الإنفاق حسب الإدارة'), labels: true, cats: bD.cats, series: [ser(T('Spending', 'الإنفاق'), bD.ref(0), dSp.map((x) => x.v), CATS[0], { points: dSp.map((_, i) => CATS[i % CATS.length]) })] });
    if (top.length) addChart({ kind: 'bar', title: T('The biggest cost items', 'أكبر بنود التكلفة'), labels: true, legend: false, num: scale, cats: bT.cats, series: [ser(T('Spending', 'الإنفاق'), bT.ref(0), top.map((x) => x.v), PAY)] });
    if (cSp.length) addChart({ kind: 'bar', title: T('Cities: revenue and spending', 'المدن: الإيرادات والإنفاق'), num: scale, cats: bC.cats, series: [...(hasRev ? [ser(T('Revenue', 'الإيرادات'), bC.ref(0), cSp.map((x) => x.r), REC)] : []), ser(T('Spending', 'الإنفاق'), bC.ref(1), cSp.map((x) => x.s), PAY)] });
    if (bBr) addChart({ kind: 'bar', title: T('Branches: revenue and spending', 'الفروع: الإيرادات والإنفاق'), num: scale, cats: bBr.b.cats, series: [...(hasRev ? [ser(T('Revenue', 'الإيرادات'), bBr.b.ref(0), bBr.keys.map((x) => x.r), REC)] : []), ser(T('Spending', 'الإنفاق'), bBr.b.ref(1), bBr.keys.map((x) => x.s), PAY)] });
    if (dSp.length > 1) addChart({ kind: 'stacked', title: T('Spending by department, month by month', 'الإنفاق حسب الإدارة شهرًا بشهر'), num: scale, cats: bS.cats, series: dSp.map((x, i) => ser(D(x.d), bS.ref(i), sumRows(spendRows.filter((r) => r.dept === x.d)), CATS[i % CATS.length])) });
    const wr = (r: number) => `${q(N.wk)}!${range(r, 3, r, 2 + weeks.length)}`;
    addChart({ kind: 'line', title: T('Week by week (from the months, by days; the first and last weeks can be short)', 'أسبوعًا بأسبوع (من الأشهر حسب الأيام، وقد يقصر الأول والأخير)'), num: scale, cats: { ref: `${q(N.wk)}!${range(5, 3, 5, 2 + weeks.length)}`, values: wkL }, series: [...(hasRev ? [ser(T('Revenue', 'الإيرادات'), wr(8), wRev, REC, { line: true })] : []), ser(T('Spending', 'الإنفاق'), wr(9), wSp, PAY, { line: true })] }, 2);
  } else { dash.merge(10, 1, 10, 20); dash.set(10, 1, T('No budget lines match this choice.', 'لا توجد سطور ميزانية تطابق هذا الاختيار.'), S.note); }
  if (gi % 2) CH[CH.length - 1].at[3] = 24;
  dash.charts = CH;

  // ================================================================ explorer: pick, and everything recalculates
  const ex = page(N.ex, T('Explorer', 'المستكشف'), T('Pick from the green cells: every figure and chart on this page follows.', 'اختر من الخلايا الخضراء: تتبعها كل الأرقام والرسوم في هذه الصفحة.'), wide, REC);
  const ALL = T('All', 'الكل'), lists: string[][] = [[ALL, ...deptIds.map(D)], [ALL, ...cityIds.map(C)], [ALL, ...[...new Set(rows.map(B))]], [ALL, ...PL_LINES.filter((p) => rows.some((r) => r.pl === p)).map(P)]];
  const listCol = 20; lists.forEach((l, j) => l.forEach((x, i) => dat.set(1 + i, listCol + j, x, { color: mut, sz: 9 }))); for (let j = 0; j < 4; j++) dat.w(listCol + j, 26);
  const pickAt: Array<[number, string]> = [[5, T('Department', 'الإدارة')], [6, T('City', 'المدينة')], [7, T('Branch', 'الفرع')], [8, T('Type', 'النوع')]];
  pickAt.forEach(([r, l], j) => { ex.set(r, 1, l, { ...S.lab, b: true }); ex.merge(r, 2, r, 4, { fill: 'E4F3EB', top: GOOD, bottom: GOOD, left: GOOD, right: GOOD }); ex.set(r, 2, ALL, { b: true, color: GOOD, fill: 'E4F3EB', h: start, indent: 1, top: GOOD, bottom: GOOD, left: GOOD }); ex.list(A(r, 2), `${q(N.data)}!${range(1, listCol + j, lists[j].length, listCol + j)}`); });
  ex.merge(5, 6, 8, Math.min(wide, 14)); ex.set(5, 6, T('A branch name starts with its city. Choose "All" to clear a choice. A choice that has no lines shows dashes.', 'يبدأ اسم الفرع باسم مدينته. اختر «الكل» لإلغاء الاختيار. الاختيار الذي لا سطور له يظهر شرطات.'), S.note);
  const cr2 = (cell: string) => `IF(${cell}=${lit(ALL)},"*",${cell})`, sel = (skip?: number) => ([[LC.dept, 5], [LC.city, 6], [LC.br, 7], [LC.pl, 8]] as Array<[number, number]>).filter((_, i) => i !== skip).map(([c, r]) => `${lr(c)},${cr2(A(r, 2, true))}`).join(',');
  const exF = (c: number, pl: PlLine) => `SUMIFS(${lr(c)},${sel()},${lr(LC.pl)},${lit(P(pl))})`;
  const ex0 = 10, plUsed = PL_LINES, exRows: Row[] = plUsed.map((p) => ({ label: P(p), v: sumRows(rows.filter((r) => r.pl === p)), f: (c: string) => exF(LC.m + (colIdx(c) - 2), p) }));
  function colIdx(c: string) { let k = 0; for (const ch of c) k = k * 26 + ch.charCodeAt(0) - 64; return k - 1; }
  const eR = ex0 + 1, rowOf = (p: PlLine) => eR + plUsed.indexOf(p);
  exRows.push({ label: T('Spending', 'الإنفاق'), kind: 'sub', v: spM, f: (c) => `SUM(${c}${rowOf('cogs') + 1}:${c}${rowOf('financing') + 1})` }, { label: T('Revenue less spending', 'الإيرادات ناقص الإنفاق'), kind: 'key', v: netM, f: (c) => `${c}${rowOf('revenue') + 1}-${c}${eR + plUsed.length + 1}` });
  const et = table(ex, ex0, T('Month by month', 'شهرًا بشهر'), exRows);
  const exD = et.next; ex.set(exD, 1, T('By department', 'حسب الإدارة'), S.headL); ex.set(exD, 2, T('Revenue', 'الإيرادات'), S.head); ex.set(exD, 3, T('Spending', 'الإنفاق'), S.head);
  const mini = (r0: number, names: string[], c: number, skip: number, get: (i: number) => ExploreRow[]) => names.forEach((x, i) => { const r = r0 + 1 + i, l = get(i); ex.set(r, 1, x, S.lab); [true, false].forEach((isRev, j) => ex.set(r, 2 + j, tot(l.filter((y) => (y.pl === 'revenue') === isRev)), S.num, `SUMIFS(${lr(LC.tot)},${sel(skip)},${lr(c)},${A(r, 1)},${lr(LC.pl)},${isRev ? lit(P('revenue')) : lit('<>' + P('revenue'))})`)); });
  mini(exD, deptIds.map(D), LC.dept, 0, (i) => rows.filter((r) => r.dept === deptIds[i])); ex.bars(range(exD + 1, 3, exD + deptIds.length, 3), 'F2C9B5');
  const exC = exD + deptIds.length + 3; ex.set(exC, 1, T('By city', 'حسب المدينة'), S.headL); ex.set(exC, 2, T('Revenue', 'الإيرادات'), S.head); ex.set(exC, 3, T('Spending', 'الإنفاق'), S.head);
  mini(exC, cityIds.map(C), LC.city, 1, (i) => rows.filter((r) => r.region === cityIds[i])); ex.bars(range(exC + 1, 3, exC + cityIds.length, 3), 'F2C9B5');
  const exB = exC + cityIds.length + 3, brNames = [...new Set(rows.map(B))]; ex.set(exB, 1, T('By branch', 'حسب الفرع'), S.headL); ex.set(exB, 2, T('Revenue', 'الإيرادات'), S.head); ex.set(exB, 3, T('Spending', 'الإنفاق'), S.head);
  mini(exB, brNames, LC.br, 2, (i) => rows.filter((r) => B(r) === brNames[i])); ex.bars(range(exB + 1, 3, exB + Math.max(1, brNames.length), 3), 'F2C9B5');
  const eref = (r: number) => `${q(N.ex)}!${range(r, 2, r, 1 + n)}`;
  if (rows.length) ex.charts.push({ kind: 'column', title: T('Your choice, month by month', 'اختيارك شهرًا بشهر'), num: scale, at: [exD, 5, exD + 18, Math.max(12, Math.min(wide, 15))], cats: { ref: `${q(N.ex)}!${range(ex0, 2, ex0, 1 + n)}`, values: ML }, series: [ser(T('Revenue', 'الإيرادات'), eref(rowOf('revenue')), revM, REC), ser(T('Spending', 'الإنفاق'), eref(eR + plUsed.length), spM, PAY)] });
  ex.freeze = [10, 2];

  // ================================================================ P&L
  const pl = page(N.pl, T('P&L by month', 'النتائج شهريًا'), base, wide), pr = (p: PlLine) => sumRows(rows.filter((r) => r.pl === p));
  const R: Record<string, number> = {}; const plRows: Row[] = []; const push = (id: string, r: Row) => { R[id] = 6 + plRows.length; plRows.push(r); };
  const ratio = (num: number[], den: number[]) => { const q2 = Array.from({ length: nQ }, (_, k) => { const a = addUp(num.slice(k * 3, k * 3 + 3)), b = addUp(den.slice(k * 3, k * 3 + 3)); return b ? a / b : 0; }), tn = addUp(num), td = addUp(den); return [...num.map((x, i) => (den[i] ? x / den[i] : 0)), ...q2, ...YR.slice(0, nY).map((y) => { const b = addUp(den.slice(y.a, y.b + 1)); return b ? addUp(num.slice(y.a, y.b + 1)) / b : 0; }), td ? tn / td : 0]; };
  push('rev', { label: P('revenue'), crit: { pl: P('revenue') }, v: pr('revenue'), kind: 'sub' }); push('cogs', { label: P('cogs'), crit: { pl: P('cogs') }, v: pr('cogs') });
  const gpM = addRows([pr('revenue'), pr('cogs').map((x) => -x)], n);
  push('gp', { label: T('Gross profit', 'مجمل الربح'), kind: 'sub', v: gpM, f: (c) => `${c}${R.rev + 1}-${c}${R.cogs + 1}` }); if (hasRev) push('gpp', { label: T('Gross margin', 'هامش مجمل الربح'), kind: 'pct', v: ratio(gpM, revM), f: (c) => `IFERROR(${c}${R.gp + 1}/${c}${R.rev + 1},0)` });
  push('opex', { label: P('opex'), crit: { pl: P('opex') }, v: pr('opex') }); push('eosb', { label: P('eosb'), crit: { pl: P('eosb') }, v: pr('eosb') });
  push('eb', { label: 'EBITDA', kind: 'key', v: ebM, f: (c) => `${c}${R.gp + 1}-${c}${R.opex + 1}-${c}${R.eosb + 1}` }); if (hasRev) push('ebp', { label: T('EBITDA margin', 'هامش EBITDA'), kind: 'pct', v: ratio(ebM, revM), f: (c) => `IFERROR(${c}${R.eb + 1}/${c}${R.rev + 1},0)` });
  push('below', { label: P('below'), crit: { pl: P('below') }, v: pr('below') }); push('capex', { label: P('capex'), crit: { pl: P('capex') }, v: pr('capex') }); push('fin', { label: P('financing'), crit: { pl: P('financing') }, v: pr('financing') });
  const afterM = addRows([ebM, pr('capex').map((x) => -x), pr('financing').map((x) => -x)], n);
  push('after', { label: T('EBITDA after capex and financing', 'EBITDA بعد الرأسمالية والتمويل'), kind: 'key', v: afterM, f: (c) => `${c}${R.eb + 1}-${c}${R.capex + 1}-${c}${R.fin + 1}` });
  const pt = table(pl, 5, T('Line', 'البند'), plRows); pl.freeze = [6, 2]; pl.titleRows = [6, 6];
  pl.merge(pt.next, 1, pt.next, 10); pl.set(pt.next, 1, T('EBITDA counts end of service but not depreciation. Budgets hold no interest or tax below this line beyond the items entered under financing.', 'تشمل EBITDA نهاية الخدمة ولا تشمل الإهلاك.'), S.note); pl.ht(pt.next, 28);
  if (o.single || o.filtered) { pl.merge(pt.next + 1, 1, pt.next + 1, 10); pl.set(pt.next + 1, 1, T('This file holds only part of the company, so these subtotals are for that part, not the company result.', 'هذا الملف جزء من الشركة، فالمجاميع تخص هذا الجزء وليست نتيجة الشركة.'), { ...S.note, color: WARN, b: true }); }
  if (rows.length) pl.charts.push({ kind: 'column', title: T('EBITDA by month', 'EBITDA شهريًا'), legend: false, num: scale, at: [pt.next + 3, 1, pt.next + 20, 9], cats: { ref: `${q(N.pl)}!${range(5, 2, 5, 1 + n)}`, values: ML }, series: [ser('EBITDA', `${q(N.pl)}!${range(R.eb, 2, R.eb, 1 + n)}`, ebM, GOOD)] });

  // ================================================================ the plan's yearly targets against this budget
  const YC = nY ? YR.map((y, k) => ({ ...y, c: LC.y + k })) : [{ ...YR[0], c: LC.tot }], yv = (l: ExploreRow[], y: { a: number; b: number }) => addUp(l.map((r) => addUp(r.amounts.slice(y.a, y.b + 1))));
  const byItemAll = [...new Set(rows.map((r) => r.item))].map((item) => ({ item, amounts: sumRows(rows.filter((r) => r.item === item)) }));
  const cmp = o.targets && !o.filtered && !o.single ? compareTargets(o.targets, o.months, byItemAll) : null;
  const tieOut: Array<[string, number, string, number, string]> = [];
  if (cmp && cmp.years.length) {
    const ys = YC.filter((y) => cmp.years.includes(y.y)), s = page(N.tg, T('Plan against budget', 'الخطة مقابل الميزانية'), o.targets!.source + (o.targets!.scenario ? ' · ' + o.targets!.scenario : ''), 2 + ys.length * 4, REC);
    s.w(1, 46); s.w(2, 30); s.set(6, 1, T('Plan line', 'بند الخطة'), S.headL); s.set(6, 2, T('Type', 'النوع'), S.headL); s.set(5, 1, null, S.headL); s.set(5, 2, null, S.headL); s.ht(6, 22);
    ys.forEach((y, k) => { const c = 3 + k * 4; s.merge(5, c, 5, c + 3, { ...S.head, fill: deep }); s.set(5, c, y.y, { ...S.head, fill: deep }); [T('Plan', 'الخطة'), T('Budget', 'الميزانية'), T('Difference', 'الفرق'), '%'].forEach((x, j) => { s.set(6, c + j, x, S.head); s.w(c + j, j === 3 ? 9 : 16); }); });
    const KN: Record<string, string> = { revenue: P('revenue'), cogs: P('cogs'), opex: P('opex'), zakat: T('Zakat', 'الزكاة'), noncash: P('below'), capex: P('capex'), financing: P('financing') };
    const put = (r: number, c: number, plan: number, bud: number, fp: string | undefined, fb: string, earns: boolean, st: Style) => {
      const d = Math.round(addUp([bud, -plan])) || 0, off = Math.abs(d) > Math.max(1, Math.abs(plan) * 0.005), bad = off && (earns ? d < 0 : d > 0);
      s.set(r, c, plan, st, fp); s.set(r, c + 1, bud, st, fb); s.set(r, c + 2, d, { ...st, color: bad ? BAD : off ? GOOD : ink }, `ROUND(${A(r, c + 1)}-${A(r, c)},0)`); s.set(r, c + 3, plan ? d / plan : 0, S.pct, `IFERROR(${A(r, c + 2)}/${A(r, c)},0)`);
    };
    cmp.rows.forEach((x, i) => {
      const r = 7 + i, ids = o.targets!.lines.find((l) => l.id === x.id)!.items.filter((it) => byItemAll.some((b) => b.item === it)); s.set(r, 1, L(x.name), S.lab); s.set(r, 2, KN[x.kind], { ...S.lab, color: mut });
      ys.forEach((y, k) => { const v = x.years.find((z) => z.year === y.y)!; put(r, 3 + k * 4, v.target, v.budget, undefined, ids.length ? ids.map((it) => si(y.c, { item: I(it) })).join('+') : '0', x.kind === 'revenue', S.num); });
    });
    const e = 7 + cmp.rows.length, sumK = (c: number, kinds: string[]) => { const at = cmp.rows.flatMap((x, i) => (kinds.includes(x.kind) ? [A(7 + i, c)] : [])); return at.length ? at.join('+') : '0'; };
    ([[T('Revenue', 'الإيرادات'), ['revenue'], [], true], [T('EBITDA (before zakat)', 'EBITDA (قبل الزكاة)'), ['revenue'], ['cogs', 'opex'], true], [T('Capital spending', 'النفقات الرأسمالية'), ['capex'], [], false]] as Array<[string, string[], string[], boolean]>).forEach(([t, plus, minus, earns], i) => {
      const r = e + 1 + i, val = (k: number, w: 'target' | 'budget') => addUp(cmp.rows.map((x) => (plus.includes(x.kind) ? 1 : minus.includes(x.kind) ? -1 : 0) * x.years[cmp.years.indexOf(ys[k].y)][w]));
      s.set(r, 1, t, S.keyL); s.set(r, 2, null, S.key); const f = (c: number) => `(${sumK(c, plus)})` + (minus.length ? `-(${sumK(c, minus)})` : '');
      ys.forEach((y, k) => { const c = 3 + k * 4; put(r, c, val(k, 'target'), val(k, 'budget'), f(c), f(c + 1), earns, S.key); });
      if (i === 0) ys.forEach((y, k) => tieOut.push([T('Revenue in "Plan against budget" equals the lines, ', 'إيرادات «الخطة مقابل الميزانية» = السطور، ') + y.y, val(k, 'budget'), `${q(N.tg)}!${A(r, 4 + k * 4, true)}`, yv(rows.filter((x) => x.pl === 'revenue' && o.targets!.lines.some((l) => l.items.includes(x.item))), y), '(' + (o.targets!.lines.flatMap((l) => l.items).filter((it) => rows.some((x) => x.item === it && x.pl === 'revenue')).map((it) => si(y.c, { item: I(it) })).join('+') || '0') + ')']));
    });
    if (o.targets!.note) { s.merge(e + 5, 1, e + 5, 8); s.set(e + 5, 1, o.targets!.note, S.note); s.ht(e + 5, 44); }
    if (cmp.outside.length) { s.merge(e + 6, 1, e + 6, 8); s.set(e + 6, 1, T('In the budget but not in the plan: ', 'في الميزانية وليست في الخطة: ') + cmp.outside.map(I).join(T(', ', '، ')), { ...S.note, color: WARN }); s.ht(e + 6, 30); }
    s.freeze = [7, 3]; s.titleRows = [6, 7];
  }

  // ================================================================ year by year, with growth
  if (nY) {
    const lastC = 1 + nY * 2, s = page(N.yr, T('Yearly summary', 'الملخص السنوي'), base, lastC, REC); s.onePage = true; s.landscape = false; s.w(1, 48); for (let c = 2; c <= lastC; c++) s.w(c, 16);
    type YRow = { label: string; v: number[]; f: (k: number, c: string) => string; kind?: 'sub' | 'key' | 'pct' };
    const yt = (r0: number, title: string, list: YRow[]) => {
      s.set(r0, 1, title, S.headL); YR.forEach((y, k) => s.set(r0, 2 + k, y.y, { ...S.head, fill: deep })); for (let k = 1; k < nY; k++) s.set(r0, 1 + nY + k, T('Growth ', 'النمو ') + YR[k].y, S.head); s.set(r0, lastC, T('Total', 'الإجمالي'), { ...S.head, fill: deep }); s.ht(r0, 24);
      list.forEach((x, i) => { const r = r0 + 1 + i, st = x.kind === 'key' ? S.key : x.kind === 'sub' ? S.numB : x.kind === 'pct' ? S.pct : S.num, ls = x.kind === 'key' ? S.keyL : x.kind === 'sub' ? S.labB : S.lab; s.set(r, 1, x.label, ls);
        YR.forEach((_, k) => s.set(r, 2 + k, x.v[k], st, x.f(k, col(2 + k)))); for (let k = 1; k < nY; k++) s.set(r, 1 + nY + k, x.kind === 'pct' || !x.v[k - 1] ? null : (x.v[k] - x.v[k - 1]) / Math.abs(x.v[k - 1]), S.pct, x.kind === 'pct' || !x.v[k - 1] ? undefined : `IFERROR((${A(r, 2 + k)}-${A(r, 1 + k)})/ABS(${A(r, 1 + k)}),0)`);
        if (x.kind !== 'pct') s.set(r, lastC, addUp(x.v), { ...st, b: true }, `SUM(${A(r, 2)}:${A(r, 1 + nY)})`); else s.set(r, lastC, null, st); });
      return r0 + list.length + 3;
    };
    const row = (label: string, crit: Crit, get: (r: ExploreRow) => boolean, kind?: YRow['kind']): YRow => ({ label, kind, v: YR.map((y) => yv(rows.filter(get), y)), f: (k) => si(LC.y + k, crit) });
    const is = (p: PlLine) => row(P(p), { pl: P(p) }, (r) => r.pl === p, p === 'revenue' ? 'sub' : undefined), g = (a: YRow, ...b: YRow[]) => YR.map((_, k) => addUp([a.v[k], ...b.map((x) => -x.v[k])]));
    const rv = is('revenue'), cg = is('cogs'), ox = is('opex'), es = is('eosb'), be = is('below'), cx = is('capex'), fi = is('financing'), at = (i: number) => 7 + i;   // Excel row of the i-th line of the first table
    const gpv = g(rv, cg), ebv = YR.map((_, k) => addUp([gpv[k], -ox.v[k], -es.v[k]])), pc = (a: number[]) => YR.map((_, k) => (rv.v[k] ? a[k] / rv.v[k] : 0));
    let y0 = yt(5, T('Result by year', 'النتائج السنوية'), [rv, cg, { label: T('Gross profit', 'مجمل الربح'), kind: 'sub', v: gpv, f: (_, c) => `${c}${at(0)}-${c}${at(1)}` }, { label: T('Gross margin', 'هامش مجمل الربح'), kind: 'pct', v: pc(gpv), f: (_, c) => `IFERROR(${c}${at(2)}/${c}${at(0)},0)` }, ox, es,
      { label: 'EBITDA', kind: 'key', v: ebv, f: (_, c) => `${c}${at(2)}-${c}${at(4)}-${c}${at(5)}` }, { label: T('EBITDA margin', 'هامش EBITDA'), kind: 'pct', v: pc(ebv), f: (_, c) => `IFERROR(${c}${at(6)}/${c}${at(0)},0)` }, be, cx, fi]);
    const chartAt = y0;
    if (rows.length) { s.charts.push({ kind: 'column', title: T('Revenue and EBITDA by year', 'الإيرادات و EBITDA سنويًا'), labels: true, num: scale, at: [y0, 1, y0 + 17, lastC], cats: { ref: `${q(N.yr)}!${range(5, 2, 5, 1 + nY)}`, values: YR.map((y) => y.y) }, series: [ser(T('Revenue', 'الإيرادات'), `${q(N.yr)}!${range(6, 2, 6, 1 + nY)}`, rv.v, REC), ser('EBITDA', `${q(N.yr)}!${range(12, 2, 12, 1 + nY)}`, ebv, GOOD)] }); y0 = chartAt + 19; }
    const big = (l: YRow[]) => l.filter((x) => x.v.some((v) => v)).sort((a, b) => b.v[0] - a.v[0]);
    y0 = yt(y0, T('Revenue by stream', 'الإيرادات حسب المصدر'), big([...new Set(revRows.map((r) => r.item))].map((i) => row(I(i), { item: I(i), pl: P('revenue') }, (r) => r.item === i && r.pl === 'revenue'))));
    if (revRows.some((r) => r.point)) y0 = yt(y0, T('Revenue by sales point', 'الإيرادات حسب نقطة البيع'), (['store', 'cars'] as const).map((p) => row(PT(p), { pt: PT(p), pl: P('revenue') }, (r) => r.point === p && r.pl === 'revenue')));
    y0 = yt(y0, T('Revenue by city', 'الإيرادات حسب المدينة'), big(cityIds.map((c) => row(C(c), { city: C(c), pl: P('revenue') }, (r) => r.region === c && r.pl === 'revenue'))));
    y0 = yt(y0, T('Spending by department', 'الإنفاق حسب الإدارة'), big(deptIds.map((d) => row(D(d), { dept: D(d), not: 'revenue' }, (r) => r.dept === d && r.pl !== 'revenue'))));
    yt(y0, T('Capital spending by item', 'النفقات الرأسمالية حسب البند'), big([...new Set(rows.filter((r) => r.pl === 'capex').map((r) => r.item))].map((i) => row(I(i), { item: I(i), pl: P('capex') }, (r) => r.item === i))));
    s.freeze = [4, 2];
  }

  // ================================================================ every branch as a small P&L
  const brDef = (k: string) => { const [c, b] = k.split('/'); return o.regions.find((x) => x.id === c)?.branches?.find((x) => x.id === b); };
  const brKeys = [...new Set(rows.filter((r) => r.branch).map(brKey))].map((k) => ({ k, l: rows.filter((r) => r.branch && brKey(r) === k) })).sort((a, b) => yv(b.l.filter((r) => r.pl === 'revenue'), YC[0]) - yv(a.l.filter((r) => r.pl === 'revenue'), YC[0]));
  if (brKeys.length) {
    const hasHr = !!deptIds.includes('hr'), hasRent = rows.some((r) => r.item === 'op_rent'), hasPt = rows.some((r) => r.point), s = page(N.bpl, T('Branch P&L', 'أرباح وخسائر الفروع'), base + ' · ' + T('Head office costs, heavy trucks and the balancing line are not shared out to branches.', 'تكاليف المركز الرئيسي والشاحنات وسطر الموازنة غير موزعة على الفروع.'), 18, GOOD);
    const H = [T('Branch', 'الفرع'), T('Area', 'المنطقة'), T('Store sales', 'مبيعات المتجر'), T('Car sales', 'مبيعات السيارات'), T('Other sales', 'مبيعات أخرى'), P('revenue'), P('cogs'), T('Gross profit', 'مجمل الربح'), T('People', 'الموظفون'), T('Rent', 'الإيجار'), T('Other running costs', 'مصاريف تشغيل أخرى'), T('Branch profit', 'ربح الفرع'), T('Margin', 'الهامش'), P('capex'), T('Profit after capex', 'الربح بعد الرأسمالية'), T('Cars', 'السيارات'), T('Staff', 'الموظفون (عدد)'), T('Car sales per car', 'مبيعات السيارة الواحدة')];
    H.forEach((_, i) => s.w(1 + i, i === 0 ? 56 : i === 1 ? 20 : i === 12 ? 9 : i === 15 || i === 16 ? 10 : 14.5));
    let r0 = 5;
    YC.forEach((y) => {
      s.merge(r0, 1, r0, 6, S.sec); s.set(r0, 1, nY ? y.y : T('Whole period', 'الفترة كاملة'), S.sec); const h = r0 + 1; H.forEach((x, i) => s.set(h, 1 + i, x, i < 2 ? S.headL : { ...S.head, fill: [5, 7, 11].includes(i) ? deep : brand })); s.ht(h, 34);
      brKeys.forEach(({ k, l }, i) => {
        const r = h + 1 + i, nm = brN.get(k) || safe(k), d = brDef(k), v = (f: (x: ExploreRow) => boolean) => yv(l.filter(f), y), op = d?.ops, c0 = { br: nm };
        const st = v((x) => x.pl === 'revenue' && x.point === 'store'), ca = v((x) => x.pl === 'revenue' && x.point === 'cars'), re = v((x) => x.pl === 'revenue'), co = v((x) => x.pl === 'cogs'), run = (x: ExploreRow) => x.pl === 'opex' || x.pl === 'eosb', pe = hasHr ? v((x) => run(x) && x.dept === 'hr') : 0, rt = v((x) => x.item === 'op_rent'), al = v(run), cx = v((x) => x.pl === 'capex');
        s.set(r, 1, nm + (d?.planned ? T(' (planned)', ' (مخطط)') : ''), S.lab); s.set(r, 2, d?.area ? L(d.area) : '', { ...S.lab, color: mut });
        s.set(r, 3, st, S.num, hasPt ? si(y.c, { ...c0, pl: P('revenue'), pt: PT('store') }) : undefined); s.set(r, 4, ca, S.num, hasPt ? si(y.c, { ...c0, pl: P('revenue'), pt: PT('cars') }) : undefined); s.set(r, 5, addUp([re, -st, -ca]), S.num, `${A(r, 6)}-${A(r, 3)}-${A(r, 4)}`);
        s.set(r, 6, re, { ...S.num, b: true, fill: paper }, si(y.c, { ...c0, pl: P('revenue') })); s.set(r, 7, co, S.num, si(y.c, { ...c0, pl: P('cogs') })); s.set(r, 8, addUp([re, -co]), { ...S.num, b: true, fill: paper }, `${A(r, 6)}-${A(r, 7)}`);
        s.set(r, 9, pe, S.num, hasHr ? `${si(y.c, { ...c0, dept: D('hr'), pl: P('opex') })}+${si(y.c, { ...c0, dept: D('hr'), pl: P('eosb') })}` : undefined); s.set(r, 10, rt, S.num, hasRent ? si(y.c, { ...c0, item: I('op_rent') }) : undefined);
        s.set(r, 11, addUp([al, -pe, -rt]), S.num, `${si(y.c, { ...c0, pl: P('opex') })}+${si(y.c, { ...c0, pl: P('eosb') })}-${A(r, 9)}-${A(r, 10)}`); const pf = addUp([re, -co, -al]);
        s.set(r, 12, pf, { ...S.num, b: true, fill: paper, color: pf < 0 ? BAD : GOOD }, `${A(r, 8)}-${A(r, 9)}-${A(r, 10)}-${A(r, 11)}`); s.set(r, 13, re ? pf / re : 0, S.pct, `IFERROR(${A(r, 12)}/${A(r, 6)},0)`); s.set(r, 14, cx, S.num, si(y.c, { ...c0, pl: P('capex') })); s.set(r, 15, addUp([pf, -cx]), S.num, `${A(r, 12)}-${A(r, 14)}`);
        s.set(r, 16, op?.cars ?? null, S.num); s.set(r, 17, op ? (op.own || 0) + (op.outsourced || 0) || null : null, S.num); s.set(r, 18, op?.cars ? ca / op.cars : null, S.num, op?.cars ? `IFERROR(${A(r, 4)}/${A(r, 16)},0)` : undefined);
      });
      const a = h + 1, b = h + brKeys.length, t = b + 1; s.fill(t, 1, t, 18, S.key); s.set(t, 1, T('All branches', 'كل الفروع'), S.keyL);
      for (const c of [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16, 17]) { let sum = 0; for (let i = a; i <= b; i++) { const cell = s.get(i, c); sum = addUp([sum, typeof cell === 'number' ? cell : 0]); } s.set(t, c, sum, S.key, `SUM(${A(a, c)}:${A(b, c)})`); }
      const rt = s.get(t, 6) as number, pt2 = s.get(t, 12) as number; s.set(t, 13, rt ? pt2 / rt : 0, { ...S.key, num: PCT }, `IFERROR(${A(t, 12)}/${A(t, 6)},0)`);
      s.bars(range(a, 6, b, 6), 'BBD7EC'); s.heat(range(a, 13, b, 13), 'F3D9CC', 'CFE6D6');
      tieOut.push([T('Branch P&L revenue equals the lines given to a branch', 'إيرادات أرباح وخسائر الفروع = سطور الفروع') + (nY ? ', ' + y.y : ''), rt, `${q(N.bpl)}!${A(t, 6, true)}`, yv(rows.filter((x) => x.branch && x.pl === 'revenue'), y), `${si(y.c, { pl: P('revenue') })}-${si(y.c, { pl: P('revenue'), br: NOBR })}`]);
      r0 = t + 3;
    });
    s.freeze = [4, 2];
  }

  // ================================================================ who runs the company: from the CEO to the store and the cars
  const areas = areasOf(o.regions).filter((g) => g.branches.some((b) => b.ops || b.planned));
  if (!o.single && !o.filtered && ((o.structure && o.structure.nodes.length) || areas.length)) {
    const s = page(N.org, T('Structure', 'الهيكل التشغيلي'), T('From the CEO to the branch, its store and its cars. Headcount only, no names and no pay.', 'من الرئيس التنفيذي إلى الفرع ومتجره وسياراته. أعداد فقط بلا أسماء ولا رواتب.'), 13); let r = 5;
    if (o.structure) {
      [T('Position', 'المنصب'), T('Our sponsorship', 'على كفالتنا'), T('Outsourced', 'عمالة خارجية'), T('Total', 'الإجمالي')].forEach((x, i) => s.set(r, 1 + i, x, i ? S.head : S.headL)); s.ht(r, 30); r++; const a = r;
      const walk = (p: string, lv: number) => { for (const x of o.structure!.nodes.filter((y) => y.parent === p)) { s.set(r, 1, L(x.title), { ...S.lab, b: lv < 2, indent: 1 + lv * 3 }); s.set(r, 2, x.own, S.num); s.set(r, 3, x.outsourced, S.num); s.set(r, 4, x.own + x.outsourced, { ...S.num, b: true }, `${A(r, 2)}+${A(r, 3)}`); r++; walk(x.id, lv + 1); } };
      walk('', 0); s.set(r, 1, T('Everyone', 'الجميع'), S.keyL); for (let c = 2; c <= 4; c++) s.set(r, c, o.structure.nodes.reduce((t, x) => t + (c === 2 ? x.own : c === 3 ? x.outsourced : x.own + x.outsourced), 0), S.key, `SUM(${A(a, c)}:${A(r - 1, c)})`); r += 2;
      const nt = [o.structure.source, o.structure.note].filter(Boolean).join('. '); if (nt) { s.merge(r, 1, r, 10); s.set(r, 1, nt, S.note); s.ht(r, 30); r += 2; }
    }
    if (areas.length) {
      const keys = ['stores', 'cars', 'storePos', 'carPos', 'managers', 'drivers', 'workers', 'own', 'outsourced', 'unitsDay', 'carUnitsDay'] as const;
      [T('City, area, branch', 'المدينة والمنطقة والفرع'), ...keys.map((k) => L(OPS_NAMES[k])), T('Status', 'الحالة')].forEach((x, i) => s.set(r, 1 + i, x, i ? S.head : S.headL)); s.ht(r, 46); r++; const subs: number[] = [];
      for (const g of areas) {
        const top = r, sumO = addOps(g.branches.map((b) => b.ops)); subs.push(top); r++;
        for (const b of g.branches) { s.set(r, 1, L(b.name), { ...S.lab, indent: 3 }); s.outline.set(r, 1); keys.forEach((k, i) => s.set(r, 2 + i, b.ops?.[k] ?? null, S.num)); s.set(r, 13, b.planned ? T('Planned', 'مخطط') : T('Open', 'مفتوح'), { ...S.lab, color: b.planned ? WARN : GOOD }); r++; }
        s.set(top, 1, L(g.city) + (L(g.area) !== L(g.city) ? ' · ' + L(g.area) : '') + ` (${g.branches.length})`, S.labB); keys.forEach((k, i) => s.set(top, 2 + i, sumO[k], S.numB, `SUM(${A(top + 1, 2 + i)}:${A(r - 1, 2 + i)})`)); s.set(top, 13, null, S.numB);
      }
      const all = addOps(areas.flatMap((g) => g.branches.map((b) => b.ops))); s.set(r, 1, T('All branches', 'كل الفروع'), S.keyL); keys.forEach((k, i) => s.set(r, 2 + i, all[k], S.key, subs.map((x) => A(x, 2 + i)).join('+'))); s.set(r, 13, null, S.key); r += 2;
      // every store, car and machine, with the cost centre it is booked to
      const units = o.regions.flatMap((g) => (g.branches || []).flatMap((b) => (b.units || []).map((u) => ({ g, b, u }))));
      if (units.length) {
        [T('Sales point in the sales system', 'نقطة البيع في نظام المبيعات'), T('Type', 'النوع'), T('Plate', 'اللوحة'), T('ID', 'الرقم'), T('City', 'المدينة'), T('Branch', 'الفرع'), T('Cost centre', 'مركز التكلفة')].forEach((x, i) => s.set(r, 1 + i, x, i ? S.head : S.headL)); s.ht(r, 30); r++;
        for (const { g, b, u } of units) { [u.name, u.kind === 'store' ? T('Store', 'متجر') : u.kind === 'car' ? T('Car', 'سيارة') : T('Machine', 'مكينة'), u.plate || null, u.pos || null, L(g.name), L(b.name), b.costCentre || null].forEach((x, i) => s.set(r, 1 + i, x, S.lab)); r++; }
      }
    }
    s.w(1, 50); for (let c = 2; c <= 13; c++) s.w(c, 13); s.freeze = [4, 2];
  }

  // ================================================================ departments, cities, branches
  const totalRow = (label: string, l: ExploreRow[], crit: Crit): Row => ({ label, kind: 'key', crit, v: sumRows(l) });
  const three = (s: Sheet, r0: number, parts: Array<{ label: string; crit: Crit; get: (r: ExploreRow) => boolean; level?: number; kind?: Row['kind'] }>, what: string) => {
    let r = r0; const blocks: Array<[string, ExploreRow[], Crit, boolean]> = [[T('Revenue', 'الإيرادات'), revRows, { pl: P('revenue') }, true], [T('Spending', 'الإنفاق'), spendRows, { not: 'revenue' }, true], [T('of which capital spending', 'منها رأسمالية'), rows.filter((x) => x.pl === 'capex'), { pl: P('capex') }, true]];
    for (const [title, l, crit] of blocks) {
      if (!l.length) continue;
      const list: Row[] = parts.map((p): Row => ({ label: p.label, crit: { ...crit, ...p.crit }, v: sumRows(l.filter(p.get)), level: p.level, kind: p.kind })).filter((x) => x.v.some((y) => y !== 0));
      s.merge(r, 1, r, 6, S.sec); s.set(r, 1, title, S.sec);
      r = table(s, r + 1, what, [...list, totalRow(T('Total', 'الإجمالي'), l, crit)], { share: tot(l), heat: true }).next;
    }
    s.freeze = [4, 2];
    return r;
  };
  const sd = page(N.dept, T('Departments', 'الإدارات'), base, wide + 1); three(sd, 5, deptIds.map((d) => ({ label: D(d), crit: { dept: D(d) }, get: (r) => r.dept === d })), T('Department', 'الإدارة'));
  const sc = page(N.city, T('Cities', 'المدن'), base + ' · ' + T('"Whole company" holds lines not given to one city.', '«الشركة كاملة» تضم السطور غير المخصصة لمدينة.'), wide + 1);
  let rc = three(sc, 5, cityIds.map((c) => ({ label: C(c), crit: { city: C(c) }, get: (r) => r.region === c })), T('City', 'المدينة'));
  /** A cross table of totals: one thing down, departments across. */
  const cross = (s: Sheet, r0: number, title: string, first: string, down: Array<{ label: string; crit: Crit; get: (r: ExploreRow) => boolean }>) => {
    s.merge(r0, 1, r0, 6, S.sec); s.set(r0, 1, title, S.sec); const h = r0 + 1; s.set(h, 1, first, S.headL); deptIds.forEach((d, j) => s.set(h, 2 + j, D(d), S.head)); s.set(h, 2 + deptIds.length, T('Total', 'الإجمالي'), { ...S.head, fill: deep }); s.ht(h, 34);
    down.forEach((x, i) => { const r = h + 1 + i; s.set(r, 1, x.label, S.lab); deptIds.forEach((d, j) => s.set(r, 2 + j, tot(spendRows.filter((y) => x.get(y) && y.dept === d)), S.num, si(LC.tot, { ...x.crit, dept: D(d), not: 'revenue' }))); s.set(r, 2 + deptIds.length, tot(spendRows.filter(x.get)), { ...S.num, b: true }, `SUM(${A(r, 2)}:${A(r, 1 + deptIds.length)})`); });
    const e = h + down.length; s.set(e + 1, 1, T('Total', 'الإجمالي'), S.keyL); for (let j = 0; j <= deptIds.length; j++) s.set(e + 1, 2 + j, tot(j < deptIds.length ? spendRows.filter((y) => y.dept === deptIds[j] && down.some((x) => x.get(y))) : spendRows.filter((y) => down.some((x) => x.get(y)))), S.key, `SUM(${A(h + 1, 2 + j)}:${A(e, 2 + j)})`);
    if (down.length && deptIds.length) s.heat(range(h + 1, 2, e, 1 + deptIds.length), 'FFFFFF', 'F3D9CC');
    return e + 4;
  };
  if (rows.length) rc = cross(sc, rc, T('Spending: city by department, whole period', 'الإنفاق: المدينة حسب الإدارة، الفترة كاملة'), T('City', 'المدينة'), cityIds.map((c) => ({ label: C(c), crit: { city: C(c) }, get: (r) => r.region === c })));
  const sb = page(N.br, T('Branches', 'الفروع'), base + ' · ' + T('"No branch given" holds lines entered for a whole city or the whole company.', '«بدون فرع» تضم السطور المدخلة لمدينة كاملة أو للشركة كاملة.'), wide + 1);
  const bparts = cityIds.flatMap((c) => brOf(c).map((b) => { const name = b ? brN.get(c + '/' + b) || safe(b) : NOBR; return { label: b ? name : C(c) + ' · ' + NOBR, crit: { city: C(c), br: name } as Crit, get: (r: ExploreRow) => r.region === c && r.branch === b }; }));
  if (!anyBranch) { sb.merge(5, 1, 5, 10); sb.set(5, 1, T('No branches are set up yet. The owner adds them under Department budgets, "Cities, branches and Saudi HR rates"; departments then choose a branch on each line.', 'لم تُضف فروع بعد. يضيفها المالك من ميزانيات الإدارات، ثم تختار الإدارات الفرع في كل سطر.'), { ...S.note, color: WARN, b: true }); sb.ht(5, 30); }
  let rb = three(sb, anyBranch ? 5 : 7, bparts, T('City and branch', 'المدينة والفرع'));
  if (rows.length) rb = cross(sb, rb, T('Spending: branch by department, whole period', 'الإنفاق: الفرع حسب الإدارة، الفترة كاملة'), T('City and branch', 'المدينة والفرع'), bparts);
  // branch detail: city, branch, department, item, open and close with the outline buttons
  const bd = page(N.brd, T('Branch detail', 'تفصيل الفروع'), base + ' · ' + T('City, branch, department, item. Use the 1 2 3 buttons to fold.', 'المدينة ثم الفرع ثم الإدارة والبند. استخدم الأزرار 1 2 3 للطي.'), wide);
  const BIG = bparts.length > 150;   // beyond this, the branch-by-item detail and per-branch weeks are skipped (a note says so) so the file still builds fast
  const det: Row[] = [];
  if (!BIG) for (const p of bparts) {
    for (const [isRev, nm] of [[true, T('Revenue', 'الإيرادات')], [false, T('Spending', 'الإنفاق')]] as Array<[boolean, string]>) {
      const l = rows.filter((r) => p.get(r) && (r.pl === 'revenue') === isRev); if (!l.length) continue;
      const cb: Crit = { ...p.crit, ...(isRev ? { pl: P('revenue') } : { not: 'revenue' as PlLine }) };
      det.push({ label: p.label + ' — ' + nm, kind: 'sub', crit: cb, v: sumRows(l) });
      for (const d of deptIds) { const ld = l.filter((r) => r.dept === d); if (!ld.length) continue; det.push({ label: D(d), level: 1, crit: { ...cb, dept: D(d) }, v: sumRows(ld) }); for (const it of [...new Set(ld.map((r) => r.item))]) det.push({ label: I(it), level: 2, crit: { ...cb, dept: D(d), item: I(it) }, v: sumRows(ld.filter((r) => r.item === it)) }); }
    }
  }
  if (det.length) { const c0 = table(bd, 5, T('Branch, department, item', 'الفرع والإدارة والبند'), det); bd.cf = []; void c0; }
  else { bd.merge(5, 1, 5, 10); bd.set(5, 1, T(`Too many branch-parts (${bparts.length}) to list item by item here. Use the Branches sheet, or export one city or branch for its detail.`, `عدد الفروع كبير (${bparts.length}) لعرضه بندًا ببند هنا. استخدم صفحة الفروع أو صدّر مدينة أو فرعًا واحدًا لتفصيله.`), { ...S.note, color: WARN, b: true }); bd.ht(5, 30); } bd.freeze = [6, 2]; bd.titleRows = [6, 6];

  // ================================================================ weeks
  const wk = page(N.wk, T('Weeks', 'الأسابيع'), base + ' · ' + T('Each month spread over its days, Sunday to Saturday. Not a separate weekly budget.', 'كل شهر موزع على أيامه من الأحد إلى السبت. وليست ميزانية أسبوعية مستقلة.'), 3 + weeks.length);
  wk.w(1, 48); wk.ht(5, 20); wk.w(2, 14); wk.set(5, 1, T('Week', 'الأسبوع'), S.headL); wk.set(5, 2, T('Total', 'الإجمالي'), { ...S.head, fill: deep }); wk.set(6, 1, T('Dates', 'التواريخ'), { ...S.headL, fill: deep }); wk.set(6, 2, null, { fill: deep }); wk.ht(6, 30);
  weeks.forEach((w, i) => { wk.w(3 + i, 12); wk.set(5, 3 + i, wkL[i], S.head); wk.set(6, 3 + i, day(w.start) + '\n' + day(w.end), { ...S.head, fill: deep, b: false, sz: 8 }); });
  const wkRow = (r: number, label: string, v: number[], sub = false, indent = 1) => { const st = sub ? S.numB : S.num; wk.set(r, 1, label, { ...(sub ? S.labB : S.lab), indent }); wk.set(r, 2, addUp(v), { ...st, b: true }, `SUM(${A(r, 3)}:${A(r, 2 + weeks.length)})`); v.forEach((x, i) => wk.set(r, 3 + i, x, st)); };
  const wkSec = (r: number, t: string) => { wk.fill(r, 1, r, 2 + weeks.length, { fill: paper, bottom: brand }); wk.set(r, 1, t, { ...S.sec, fill: paper }); };
  wkSec(7, T('The whole view', 'الإجمالي')); wkRow(8, T('Revenue', 'الإيرادات'), wRev, true); wkRow(9, T('Spending', 'الإنفاق'), wSp, true); wkRow(10, T('Revenue less spending', 'الإيرادات ناقص الإنفاق'), addRows([wRev, wSp.map((x) => -x)], weeks.length), true);
  wk.heat(range(9, 3, 9, 2 + weeks.length), 'FFFFFF', 'F3D9CC');
  let w0 = 12; const wkBlock = (t: string, list: Array<{ label: string; l: ExploreRow[] }>) => { const use = list.map((x) => ({ label: x.label, v: wkOf(x.l) })).filter((x) => x.v.some((y) => y)); if (!use.length) return; wkSec(w0++, t); const a = w0; use.forEach((x) => wkRow(w0++, x.label, x.v, false, 2)); wk.heat(range(a, 3, w0 - 1, 2 + weeks.length), 'FFFFFF', soft); w0++; };
  wkBlock(T('By type', 'حسب النوع'), PL_LINES.map((p) => ({ label: P(p), l: rows.filter((r) => r.pl === p) })));
  wkBlock(T('Spending by department', 'الإنفاق حسب الإدارة'), deptIds.map((d) => ({ label: D(d), l: spendRows.filter((r) => r.dept === d) })));
  wkBlock(T('Revenue by city', 'الإيرادات حسب المدينة'), cityIds.map((c) => ({ label: C(c), l: revRows.filter((r) => r.region === c) })));
  wkBlock(T('Spending by city', 'الإنفاق حسب المدينة'), cityIds.map((c) => ({ label: C(c), l: spendRows.filter((r) => r.region === c) })));
  if (!BIG) { wkBlock(T('Revenue by branch', 'الإيرادات حسب الفرع'), bparts.map((p) => ({ label: p.label, l: revRows.filter(p.get) })));
  wkBlock(T('Spending by branch', 'الإنفاق حسب الفرع'), bparts.map((p) => ({ label: p.label, l: spendRows.filter(p.get) }))); }
  wk.freeze = [7, 3]; wk.titleRows = [6, 7];

  // ================================================================ items
  const it = page(N.item, T('Items', 'البنود'), base + (o.guidance ? ' · ' + T('Guide: ', 'الإرشاد: ') + o.guidance.source + (o.guidance.period ? ', ' + o.guidance.period : '') : ''), wide + 3);
  const itRows: Row[] = [], itemAt: Array<[number, string]> = [];
  for (const d of deptIds) {
    const ld = rows.filter((r) => r.dept === d);
    // money in and money out are never added together
    for (const isRev of [true, false]) {
      const lk = ld.filter((r) => (r.pl === 'revenue') === isRev); if (!lk.length) continue;
      itRows.push({ label: D(d) + ' — ' + (isRev ? T('Revenue', 'الإيرادات') : T('Spending', 'الإنفاق')), kind: 'sub', crit: { dept: D(d), ...(isRev ? { pl: P('revenue') } : { not: 'revenue' as PlLine }) }, v: sumRows(lk) });
      const itot = new Map<string, number>(); for (const r of ld) itot.set(r.item, addUp([itot.get(r.item) || 0, addUp(r.amounts)]));
      const ids = [...new Set(lk.map((r) => r.item))].sort((a, b) => (itot.get(b) || 0) - (itot.get(a) || 0));
    for (const x of ids) { itemAt.push([6 + itRows.length, x]); itRows.push({ label: I(x), level: 1, crit: { dept: D(d), item: I(x) }, v: sumRows(ld.filter((r) => r.item === x)) }); }
    }
  }
  if (itRows.length) {
    const t2 = table(it, 5, T('Department and item', 'الإدارة والبند'), itRows); it.cf = [];
    const g0 = t2.ct + 1; it.set(5, g0, T('Average a month', 'المتوسط الشهري'), { ...S.head, fill: deep }); it.set(5, g0 + 1, T('Guide a month', 'الإرشاد الشهري'), { ...S.head, fill: deep }); it.set(5, g0 + 2, T('Against guide', 'مقابل الإرشاد'), { ...S.head, fill: deep }); it.ht(5, 34);
    for (const [r, x] of itemAt) { const v = addUp(itRows[r - 6].v) / n, g = !o.filtered ? o.guidance?.items[x] : undefined; it.set(r, g0, v, S.num, `${A(r, t2.ct)}/${n}`); if (g) { it.set(r, g0 + 1, g, S.num); it.set(r, g0 + 2, (v - g) / g, { ...S.pct, color: Math.abs(v - g) / g > 0.1 ? WARN : mut, b: Math.abs(v - g) / g > 0.1 }, `IFERROR((${A(r, g0)}-${A(r, g0 + 1)})/${A(r, g0 + 1)},0)`); } else { it.set(r, g0 + 1, null, S.num); it.set(r, g0 + 2, null, S.pct); } }
    for (let k = 0; k < 3; k++) it.w(g0 + k, 13);
    it.bars(range(6, t2.ct, 5 + itRows.length, t2.ct), 'C9BFA6');
  }
  it.freeze = [6, 2]; it.titleRows = [6, 6];

  // ================================================================ people
  if (people.length) {
    // one row per position: the monthly pay, then what the company adds, for the first month the position runs
    const parts: Array<[string, string[]]> = [[T('Pay', 'الراتب'), ['hr_salaries']], [T('Outsourced service', 'خدمة خارجية'), ['hr_outsourced']], [T('GOSI', 'التأمينات'), ['hr_gosi']], [T('End of service', 'نهاية الخدمة'), ['hr_eosb']], [T('Levy and iqama', 'المقابل المالي والإقامة'), ['hr_levy', 'hr_iqama']], [T('Medical and tickets', 'التأمين الطبي والتذاكر'), ['hr_medical', 'hr_tickets']]];
    const linesOf = new Map<string, Array<{ item: string; amounts: number[] }>>(); for (const e of o.entries) for (const l of e.body.lines) if (l.posId) linesOf.set(e.dept + '/' + l.posId, [...(linesOf.get(e.dept + '/' + l.posId) || []), l]);
    const yrs = nY ? YR : [{ y: T('Whole period', 'الفترة كاملة'), a: 0, b: n - 1 }], c1 = 8, cm = c1 + parts.length, cyr = cm + 1, last = cyr + yrs.length;
    const s = page(N.ppl, T('People', 'الموظفون'), base + ' · ' + T('One row per position. Monthly cost first, then the cost by year. Outsourced staff cost their service only; staff on our sponsorship add what the company pays for them.', 'سطر لكل وظيفة. التكلفة الشهرية ثم السنوية. العمالة الخارجية تكلفتها الخدمة فقط، ومن على كفالتنا يضاف ما تتحمله الشركة عنهم.'), last);
    const h = [T('Role', 'الوظيفة'), T('Works in', 'تعمل في'), T('City', 'المدينة'), T('Branch', 'الفرع'), T('Nationality', 'الجنسية'), T('Employment', 'نوع التوظيف'), T('Headcount', 'العدد'), ...parts.map((x) => x[0]), T('Total a month', 'الإجمالي شهريًا'), ...yrs.map((y) => y.y), T('Share', 'النسبة')];
    h.forEach((x, i) => { s.set(5, 1 + i, x, i < 6 ? S.headL : { ...S.head, fill: i >= cm - 1 ? deep : brand }); s.w(1 + i, i < 6 ? [38, 22, 14, 26, 13, 22][i] : i === last - 1 ? 9 : 13); }); s.ht(5, 34);
    const empl = (p: { outsourced?: boolean; paysOwnFees?: boolean }) => (p.outsourced ? T('Outsourced', 'عمالة خارجية') : p.paysOwnFees ? T('Our sponsorship, pays own fees', 'على كفالتنا ويتحمل رسومه') : T('Our sponsorship', 'على كفالتنا'));
    const tp = addUp(people.map((x) => addUp(x.cost)));
    people.forEach(({ p, e, cost }, i) => {
      const r = 6 + i, mine = linesOf.get(e.dept + '/' + p.id) || [];
      [p.title, D(p.forDept), C(p.region), p.branch ? brN.get(p.region + '/' + p.branch) || p.branch : '–', p.saudi ? T('Saudi', 'سعودي') : T('Non-Saudi', 'غير سعودي'), empl(p)].forEach((x, j) => s.set(r, 1 + j, x, S.lab)); s.set(r, 7, p.headcount, S.num);
      const pv = parts.map(([, ids]) => addUp(mine.filter((l) => ids.includes(l.item)).map((l) => l.amounts[p.from] || 0)));
      pv.forEach((v, j) => s.set(r, c1 + j, v, S.num)); s.set(r, cm, addUp(pv), { ...S.num, b: true, fill: paper }, `SUM(${A(r, c1)}:${A(r, cm - 1)})`);
      yrs.forEach((y, k) => s.set(r, cyr + k, addUp(cost.slice(y.a, y.b + 1)), { ...S.num, b: true }));
      s.set(r, last, tp ? addUp(cost) / tp : 0, S.pct, `IFERROR(SUM(${A(r, cyr)}:${A(r, last - 1)})/SUM(${A(6 + people.length, cyr, true)}:${A(6 + people.length, last - 1, true)}),0)`);
    });
    const r = 6 + people.length; s.fill(r, 1, r, last, S.key); s.set(r, 1, T('Total', 'الإجمالي'), S.keyL);
    const colV = (f: (x: (typeof people)[number]) => number) => addUp(people.map(f));
    s.set(r, 7, people.reduce((t, x) => t + x.p.headcount, 0), S.key, `SUM(${A(6, 7)}:${A(r - 1, 7)})`);
    parts.forEach(([, ids], j) => s.set(r, c1 + j, colV(({ p, e }) => addUp((linesOf.get(e.dept + '/' + p.id) || []).filter((l) => ids.includes(l.item)).map((l) => l.amounts[p.from] || 0))), S.key, `SUM(${A(6, c1 + j)}:${A(r - 1, c1 + j)})`));
    s.set(r, cm, colV(({ p, e }) => addUp((linesOf.get(e.dept + '/' + p.id) || []).filter((l) => parts.some((q2) => q2[1].includes(l.item))).map((l) => l.amounts[p.from] || 0))), S.key, `SUM(${A(6, cm)}:${A(r - 1, cm)})`);
    yrs.forEach((y, k) => s.set(r, cyr + k, colV((x) => addUp(x.cost.slice(y.a, y.b + 1))), S.key, `SUM(${A(6, cyr + k)}:${A(r - 1, cyr + k)})`));
    s.bars(range(6, cyr, r - 1, cyr), 'C9BFA6'); s.freeze = [6, 2]; s.titleRows = [6, 6]; s.filter = `${A(5, 1)}:${A(r - 1, last)}`;
    // the same staff by employment type
    const t0 = r + 3, types = [...new Set(people.map((x) => empl(x.p)))]; s.merge(t0, 1, t0, 4, S.sec); s.set(t0, 1, T('By employment type', 'حسب نوع التوظيف'), S.sec);
    [T('Employment', 'نوع التوظيف'), T('Headcount', 'العدد'), T('Total a month', 'الإجمالي شهريًا'), ...yrs.map((y) => y.y)].forEach((x, i) => s.set(t0 + 1, 1 + i, x, i ? S.head : S.headL));
    types.forEach((t, i) => { const y0 = t0 + 2 + i, crit = `${A(6, 6, true)}:${A(r - 1, 6, true)},${A(y0, 1)}`, l = people.filter((x) => empl(x.p) === t), f = (c: number) => `SUMIFS(${A(6, c, true)}:${A(r - 1, c, true)},${crit})`; s.set(y0, 1, t, S.lab); s.set(y0, 2, l.reduce((v, x) => v + x.p.headcount, 0), S.num, f(7));
      s.set(y0, 3, addUp(l.map(({ p, e }) => addUp((linesOf.get(e.dept + '/' + p.id) || []).filter((z) => parts.some((q2) => q2[1].includes(z.item))).map((z) => z.amounts[p.from] || 0)))), S.num, f(cm)); yrs.forEach((y, k) => s.set(y0, 4 + k, addUp(l.map((x) => addUp(x.cost.slice(y.a, y.b + 1)))), S.num, f(cyr + k))); });
  }

  // ================================================================ budget vs actual, with the explanations
  if (o.actuals && o.actuals.rows.length) {
    const s = page(N.act, T('Budget vs actual', 'الميزانية مقابل الفعلي'), T('Approved budgets, year to date to ', 'الميزانيات المعتمدة، منذ البداية حتى ') + mon(o.actuals.asOf) + ' · ' + T('Positive is in our favour.', 'الموجب في صالحنا.'), 10, REC);
    const h = [T('Department', 'الإدارة'), T('Item', 'البند'), T('City', 'المدينة'), T('Budget', 'الميزانية'), T('Actual', 'الفعلي'), T('Variance', 'الانحراف'), '%', T('Cause', 'السبب'), T('Explanation and action', 'التفسير والإجراء'), T('Review', 'المراجعة')];
    const CT: Record<string, string> = { volume: T('Volume', 'الكمية'), price: T('Price', 'السعر'), timing: T('Timing', 'التوقيت'), one_off: T('One-off', 'لمرة واحدة'), coding: T('Wrong item or city', 'قيد خاطئ'), other: T('Other', 'أخرى') }; void CAUSES;
    h.forEach((x, i) => { s.set(5, 1 + i, x, i < 3 || i > 6 ? S.headL : S.head); s.w(1 + i, [24, 38, 18, 15, 15, 15, 10, 18, 60, 20][i]); });
    const list = [...o.actuals.rows].map((x) => ({ ...x, fav: favourable(x.kind, x.budget, x.actual) })).sort((a, b) => Math.abs(b.fav) - Math.abs(a.fav));
    list.forEach((x, i) => { const r = 6 + i, c = o.comments.find((y) => y.item === x.item && y.region === x.region); [D(x.dept), I(x.item), C(x.region)].forEach((y, j) => s.set(r, 1 + j, y, S.lab)); s.set(r, 4, x.budget, S.num); s.set(r, 5, x.actual, S.num); s.set(r, 6, addUp([x.fav]), { ...S.num, b: true, color: x.fav < -0.5 ? BAD : x.fav > 0.5 ? GOOD : ink }, x.kind === 'revenue' ? `${A(r, 5)}-${A(r, 4)}` : `${A(r, 4)}-${A(r, 5)}`); s.set(r, 7, x.budget ? x.fav / Math.abs(x.budget) : 0, S.pct, `IFERROR(${A(r, 6)}/ABS(${A(r, 4)}),0)`);
      s.set(r, 8, c ? CT[c.cause] || c.cause : '', S.lab); s.set(r, 9, c ? c.explanation + (c.action ? '\n' + T('Action: ', 'الإجراء: ') + c.action : '') + (c.reply ? '\n' + T('Finance: ', 'المالية: ') + c.reply : '') : '', S.txt); s.set(r, 10, c ? ({ explained: T('Waiting for review', 'بانتظار المراجعة'), reviewed: T('Reviewed', 'تمت المراجعة'), reopened: T('Asked again', 'طُلب التوضيح') } as Record<string, string>)[c.status] || c.status : '', S.lab); if (c) s.ht(r, 18 * Math.min(8, 1 + Math.ceil(c.explanation.length / 62) + (c.action ? 1 : 0) + (c.reply ? 1 : 0))); });
    s.freeze = [6, 3]; s.filter = `${A(5, 1)}:${A(5 + list.length, 10)}`; s.titleRows = [6, 6];
  }

  // ================================================================ study and plan
  const texts = o.entries.filter((e) => (e.body.study && Object.values(e.body.study).some((x) => x)) || (e.body.plan && (e.body.plan.vision || e.body.plan.objectives.length || e.body.plan.risks.length || e.body.plan.initiatives.length)));
  if (texts.length) {
    const s = page(N.plan, T('Study and plan', 'الدراسة والخطة'), o.cycle, 5); [34, 44, 22, 16, 40].forEach((w, i) => s.w(1 + i, w)); let r = 5;
    for (const e of texts) {
      s.merge(r, 1, r, 5, { ...S.headL, sz: 13 }); s.set(r, 1, D(e.dept), { ...S.headL, sz: 13 }); s.ht(r, 26); r++;
      for (const f of STUDY_FIELDS) { const v = e.body.study?.[f.key]; if (!v) continue; s.set(r, 1, L(f.name), { ...S.txt, b: true }); s.merge(r, 2, r, 5, S.txt); s.set(r, 2, v, S.txt); s.ht(r, Math.min(400, 18 * (1 + Math.ceil(v.length / 115) + (v.match(/\n/g) || []).length))); r++; }
      const pn = e.body.plan; if (!pn) { r++; continue; }
      if (pn.vision) { s.set(r, 1, T('Vision', 'الرؤية'), { ...S.txt, b: true }); s.merge(r, 2, r, 5, S.txt); s.set(r, 2, pn.vision, S.txt); s.ht(r, Math.min(400, 18 * (1 + Math.ceil(pn.vision.length / 115)))); r++; }
      for (const b of pn.objectives) { s.set(r, 1, T('Objective', 'هدف'), { ...S.txt, b: true, color: GOOD }); s.set(r, 2, b.text, S.txt); s.set(r, 3, b.kpi, S.txt); s.set(r, 4, b.unit, S.txt); s.set(r, 5, `${b.baseline ?? '–'} → ${b.target ?? '–'}`, S.txt); s.ht(r, 18 * Math.max(1, Math.ceil(b.text.length / 42))); r++; }
      for (const b of pn.initiatives) { s.set(r, 1, T('Initiative', 'مبادرة'), { ...S.txt, b: true, color: REC }); s.set(r, 2, b.title, S.txt); s.set(r, 3, b.owner, S.txt); s.set(r, 4, b.month === null ? '' : ML[b.month] || '', S.txt); s.set(r, 5, '', S.txt); s.ht(r, 18 * Math.max(1, Math.ceil(b.title.length / 42))); r++; }
      for (const b of pn.risks) { s.set(r, 1, T('Risk', 'خطر'), { ...S.txt, b: true, color: BAD }); s.set(r, 2, b.risk, S.txt); s.set(r, 3, ({ low: T('Low', 'منخفض'), medium: T('Medium', 'متوسط'), high: T('High', 'مرتفع') })[b.impact], S.txt); s.merge(r, 4, r, 5, S.txt); s.set(r, 4, b.mitigation, S.txt); s.ht(r, 18 * Math.max(1, Math.ceil(b.risk.length / 42), Math.ceil(b.mitigation.length / 50))); r++; }
      r++;
    }
  }

  // ================================================================ every line
  const ln = page(N.lines, T('Budget lines', 'سطور الميزانية'), base + ' · ' + T('Every line as entered. All other sheets read from here.', 'كل سطر كما أُدخل. وكل الصفحات الأخرى تقرأ من هنا.'), LC.y + nY - (nY ? 1 : 0), WARN);
  ([[LC.no, '#', 6], [LC.dept, T('Department', 'الإدارة'), 22], [LC.stat, T('Status', 'الحالة'), 18], [LC.pl, T('Type', 'النوع'), 22], [LC.group, T('Group', 'المجموعة'), 22], [LC.item, T('Item', 'البند'), 38], [LC.city, T('City', 'المدينة'), 18], [LC.br, T('Branch', 'الفرع'), 26], [LC.pt, T('Sales point', 'نقطة البيع'), 12], [LC.desc, T('Description and note', 'الوصف والملاحظة'), 40], [LC.qty, T('Quantity', 'الكمية'), 12], [LC.price, T('Unit price', 'سعر الوحدة'), 12], [LC.tot, T('Total', 'الإجمالي'), 15]] as Array<[number, string, number]>).forEach(([c, t, w]) => { ln.set(5, c, t, c >= LC.qty ? S.head : S.headL); ln.w(c, w); });
  ML.forEach((x, i) => { ln.set(5, LC.m + i, x, S.head); ln.w(LC.m + i, 13); }); for (let k = 0; k < nY; k++) { ln.set(5, LC.y + k, YR[k].y, { ...S.head, fill: deep }); ln.w(LC.y + k, 15); }
  rows.forEach((r, i) => {
    const y = L0 + i; ln.set(y, LC.no, i + 1, { ...S.num, color: mut, num: '0' });
    ([[LC.dept, D(r.dept)], [LC.pl, P(r.pl)], [LC.group, L(r.group)], [LC.item, I(r.item)], [LC.city, C(r.region)], [LC.br, B(r)], [LC.pt, PT(r.point)], [LC.desc, [r.desc, r.note].filter(Boolean).join(' — ')]] as Array<[number, string]>).forEach(([c, v]) => ln.set(y, c, v, S.lab));
    ln.set(y, LC.stat, STAT[r.status] || r.status, { ...S.lab, color: statColor(r.status) }); ln.set(y, LC.qty, r.qty ? addUp(r.qty) : null, { ...S.num, num: MONEY2 }); ln.set(y, LC.price, r.price, { ...S.num, num: MONEY2 });
    ln.set(y, LC.tot, addUp(r.amounts), { ...S.num, b: true, fill: paper }, `SUM(${A(y, LC.m)}:${A(y, LC.m + n - 1)})`); r.amounts.forEach((v, m) => ln.set(y, LC.m + m, v, S.num));
    for (let k = 0; k < nY; k++) ln.set(y, LC.y + k, addUp(r.amounts.slice(YR[k].a, YR[k].b + 1)), { ...S.num, b: true, fill: paper }, `SUM(${A(y, LC.m + YR[k].a)}:${A(y, LC.m + YR[k].b)})`);
  });
  ln.freeze = [6, LC.item + 1]; ln.titleRows = [6, 6]; if (rows.length) ln.filter = `${A(5, LC.no)}:${A(Ln, LC.m + n - 1)}`;

  // ================================================================ checks
  const ck = page(N.chk, T('Checks', 'المطابقات'), T('Each check compares two independent routes to the same figure.', 'كل مطابقة تقارن طريقتين مستقلتين للرقم نفسه.'), 5, GOOD);
  [T('Check', 'المطابقة'), T('This figure', 'هذا الرقم'), T('Against', 'مقابل'), T('Difference', 'الفرق'), T('Result', 'النتيجة')].forEach((x, i) => { ck.set(5, 1 + i, x, i ? S.head : S.headL); ck.w(1 + i, [60, 18, 18, 14, 14][i]); });
  const wkT = (r: number) => `${q(N.wk)}!${A(r, 2, true)}`, sumOf = (name: string, c: number, a: number, b: number) => `SUM(${q(name)}!${range(a, c, b, c)})`;
  const checks: Array<[string, number, string, number, string]> = [
    [T('Revenue: weeks add up to the lines', 'الإيرادات: مجموع الأسابيع = السطور'), addUp(wRev), wkT(8), kpi.revenue, si(LC.tot, { pl: P('revenue') })],
    [T('Spending: weeks add up to the lines', 'الإنفاق: مجموع الأسابيع = السطور'), addUp(wSp), wkT(9), kpi.spend, si(LC.tot, { not: 'revenue' })],
    [T('Spending: departments add up to the lines', 'الإنفاق: مجموع الإدارات = السطور'), addUp(dSp.map((x) => x.v)), sumOf(N.data, 2, bD.first, bD.first + Math.max(1, dSp.length) - 1), kpi.spend, si(LC.tot, { not: 'revenue' })],
    [T('Spending: cities add up to the lines', 'الإنفاق: مجموع المدن = السطور'), addUp(cSp.map((x) => x.s)), sumOf(N.data, 3, bC.first, bC.first + Math.max(1, cSp.length) - 1), kpi.spend, si(LC.tot, { not: 'revenue' })],
    [T('Revenue: cities add up to the lines', 'الإيرادات: مجموع المدن = السطور'), addUp(cSp.map((x) => x.r)), sumOf(N.data, 2, bC.first, bC.first + Math.max(1, cSp.length) - 1), kpi.revenue, si(LC.tot, { pl: P('revenue') })],
    [T('Explorer with "All" equals the lines (clear your choices first)', 'المستكشف مع «الكل» = السطور (ألغِ اختياراتك أولًا)'), kpi.spend, `${q(N.ex)}!${A(eR + plUsed.length, et.ct, true)}`, kpi.spend, si(LC.tot, { not: 'revenue' })],
    [T('Months add up to line totals', 'مجموع الأشهر = إجمالي السطور'), addUp([kpi.revenue, kpi.spend]), `SUM(${q(N.lines)}!${range(L0, LC.m, Ln, LC.m + n - 1)})`, addUp([kpi.revenue, kpi.spend]), `SUM(${lr(LC.tot)})`],
    ...(nY ? [[T('Years add up to line totals', 'مجموع السنوات = إجمالي السطور'), addUp([kpi.revenue, kpi.spend]), `SUM(${q(N.lines)}!${range(L0, LC.y, Ln, LC.y + nY - 1)})`, addUp([kpi.revenue, kpi.spend]), `SUM(${lr(LC.tot)})`] as [string, number, string, number, string]] : []),
    ...tieOut
  ];
  checks.forEach(([t, a, fa, b, fb], i) => { const r = 6 + i, ok = Math.abs(a - b) < 0.005; ck.set(r, 1, t, S.lab); ck.set(r, 2, a, { ...S.num, num: MONEY2 }, fa); ck.set(r, 3, b, { ...S.num, num: MONEY2 }, fb); ck.set(r, 4, addUp([a, -b]), { ...S.num, num: MONEY2 }, `ROUND(${A(r, 2)}-${A(r, 3)},2)`); ck.set(r, 5, ok ? T('OK', 'مطابق') : T('CHECK', 'راجع'), { b: true, color: ok ? GOOD : BAD, h: 'center', bottom: rule }, `IF(ABS(${A(r, 4)})<0.005,${lit(T('OK', 'مطابق'))},${lit(T('CHECK', 'راجع'))})`); });
  void cum;

  // the lines, checks and chart data go last; then the cover can list every sheet
  bk.sheets = [...bk.sheets.filter((s) => s !== dat), dat];
  const about: Record<string, string> = {
    [N.dash]: T('Key figures and charts', 'الأرقام الرئيسية والرسوم'), [N.ex]: T('Pick a department, city, branch or type; figures and chart follow', 'اختر إدارة أو مدينة أو فرعًا أو نوعًا'), [N.pl]: T('Revenue to EBITDA, months and quarters', 'من الإيرادات إلى EBITDA، أشهر وأرباع'),
    [N.dept]: T('Revenue, spending and capex by department', 'الإيرادات والإنفاق حسب الإدارة'), [N.city]: T('By city, and city against department', 'حسب المدينة، والمدينة مقابل الإدارة'), [N.br]: T('By branch, and branch against department', 'حسب الفرع، والفرع مقابل الإدارة'), [N.brd]: T('Branch, department and item, month by month', 'الفرع والإدارة والبند شهريًا'),
    [N.wk]: T('Week by week: type, department, city, branch', 'أسبوعيًا: النوع والإدارة والمدينة والفرع'), [N.yr]: T('Results, streams, cities and departments by year, with growth', 'النتائج والمصادر والمدن والإدارات سنويًا مع النمو'), [N.tg]: T('Every line of the business plan next to this budget', 'كل بند في خطة العمل بجانب هذه الميزانية'), [N.bpl]: T('Each branch: store and car sales, costs, profit, capex', 'كل فرع: مبيعات المتجر والسيارات والتكاليف والربح والرأسمالية'), [N.org]: T('From the CEO to each branch, its store and cars', 'من الرئيس التنفيذي إلى كل فرع ومتجره وسياراته'), [N.item]: T('Every item against the guide', 'كل بند مقابل الإرشاد'), [N.ppl]: T('Positions, headcount and cost', 'الوظائف والأعداد والتكلفة'), [N.act]: T('Variances and explanations', 'الانحرافات والتفسيرات'),
    [N.plan]: T('What each department wrote', 'ما كتبته كل إدارة'), [N.lines]: T('Every line as entered, with filters', 'كل سطر كما أُدخل مع التصفية'), [N.chk]: T('Proof that the sheets agree', 'إثبات تطابق الصفحات'), [N.data]: T('Figures behind the charts', 'أرقام الرسوم')
  };
  let k = contentsAt; cov.merge(k, 1, k, 6, S.sec); cov.set(k, 1, T('Contents', 'المحتويات'), S.sec); k++;
  for (const s of bk.sheets.slice(1)) { cov.set(k, 1, s.name, { ...S.lab, u: true, b: true, color: brand }); cov.link(k, 1, s.name); cov.merge(k, 2, k, 6, S.lab); cov.set(k, 2, about[s.name] || '', { ...S.lab, color: mut }); k++; }
  k++; cov.set(k, 1, T('Checks', 'المطابقات'), { ...S.lab, b: true }); cov.merge(k, 2, k, 6, S.lab);
  const bad = checks.filter((c) => Math.abs(c[1] - c[3]) >= 0.005).length, okT = T('All checks pass', 'كل المطابقات سليمة'), noT = T('Some checks need review', 'بعض المطابقات تحتاج مراجعة');
  cov.set(k, 2, bad ? noT : okT, { ...S.lab, b: true, color: bad ? BAD : GOOD }, `IF(SUMPRODUCT(--(ABS(${q(N.chk)}!${range(6, 4, 5 + checks.length, 4)})>=0.005))=0,${lit(okT)},${lit(noT)})`);
  return bk.build();
}
