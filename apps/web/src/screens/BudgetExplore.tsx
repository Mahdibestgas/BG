import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { addRows, addUp, exploreKpi, filterRows, periodsOf, pivot, type BudgetFilter, type DrillMeasure, PL_LINES, PL_NAMES, toSpan, weeksOf, type Dim, type ExploreRow, type Measure, type Node, type PlLine, type Span } from '@cf13/budget';
import { api, ApiError } from '../api';
import { useSession } from '../App';
import { acc, date, m } from '../format';
import { useI18n } from '../i18n';
import { CountUp, HBars, MonthColumns } from '../ui/bgtCharts';
import { Loading } from '../ui/Loading';
import { Num, useBudgetDrill } from '../ui/Drill';
import { useBudgetMeta } from './Budget';

interface Data { cycle: { id: string; name: string; monthKeys: string[] }; statuses: Array<{ dept: string; status: string }>; rows: ExploreRow[] }
const VIEWS: Array<{ id: string; dims: Dim[]; en: string; ar: string }> = [
  { id: 'branch', dims: ['region', 'branch', 'dept', 'item'], en: 'City and branch', ar: 'المدينة والفرع' },
  { id: 'dept', dims: ['dept', 'group', 'item'], en: 'Department', ar: 'الإدارة' },
  { id: 'deptcity', dims: ['dept', 'region', 'branch', 'item'], en: 'Department, then city', ar: 'الإدارة ثم المدينة' },
  { id: 'item', dims: ['item', 'region', 'branch'], en: 'Item, then city', ar: 'البند ثم المدينة' },
  { id: 'point', dims: ['point', 'region', 'branch', 'item'], en: 'Store or cars', ar: 'المتجر أو السيارات' },
  { id: 'pl', dims: ['pl', 'dept', 'item'], en: 'Type of money', ar: 'نوع المبلغ' }
];

/** Any budget, from any side: branch, city, department or item across months, weeks or quarters, and the Excel of it. */
export function BudgetExplore() {
  const params = useParams(), [sp] = useSearchParams(), s = useSession();
  const { lang, txt, err } = useI18n();
  const T = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const { meta, error } = useBudgetMeta();
  const [pick, setPick] = useState(''), [scope, setScope] = useState<'latest' | 'approved'>('latest'), [d, setD] = useState<Data | null>(null), [e, setE] = useState('');
  const [dept, setDept] = useState(sp.get('dept') || ''), [region, setRegion] = useState(''), [branch, setBranch] = useState(''), [text, setText] = useState('');
  const [view, setView] = useState('branch'), [span, setSpan] = useState<Span>('month'), [measure, setMeasure] = useState<Measure>('spend');
  const [open, setOpen] = useState<Set<string>>(new Set()), [busy, setBusy] = useState(false), [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const cycleId = params.cycle || pick || meta?.cycles.find((c) => c.status === 'open')?.id || meta?.cycles[0]?.id || '';
  useEffect(() => {
    if (!cycleId) return;
    let live = true; setD(null); setE('');
    api<Data>('GET', `/api/budget/cycles/${cycleId}/explore?scope=${scope}`).then((r) => { if (live) setD(r); }).catch((x) => { if (live) setE(err(x instanceof ApiError ? x.code : 'network')); });
    return () => { live = false; };
  }, [cycleId, scope, err]);

  const contributor = s.me.role === 'contributor';
  const keys = useMemo(() => d?.cycle.monthKeys || [], [d]);
  const rows = useMemo(() => filterRows(d?.rows || [], { dept: contributor ? '' : dept, region, branch, text }), [d, contributor, dept, region, branch, text]);
  const dims = VIEWS.find((v) => v.id === view)!.dims;
  const periods = useMemo(() => (keys.length ? periodsOf(span, keys) : []), [span, keys]);
  const tree = useMemo(() => (keys.length ? pivot(rows, dims, measure, span, keys) : { nodes: [] as Node[], total: [] as number[] }), [rows, dims, measure, span, keys]);
  const kpi = useMemo(() => exploreKpi(rows), [rows]);
  const drill = useBudgetDrill(cycleId, meta, scope, rows);
  const chart = useMemo(() => {
    if (!keys.length) return null;
    const w = weeksOf(keys), of = (f: (r: ExploreRow) => boolean) => addRows(rows.filter(f).map((r) => toSpan(r.amounts, span, w)), periods.length);
    return { rev: of((r) => r.pl === 'revenue'), cost: of((r) => r.pl !== 'revenue') };
  }, [rows, span, keys, periods]);

  if (error) return <p className="msg err">{err(error)}</p>;
  if (!meta) return <Loading />;
  if (!meta.cycles.length) return <p className="empty">{T('No budget round yet.', 'لا توجد دورة ميزانية بعد.')}</p>;
  const cities = [{ id: 'company', name: { en: 'Whole company', ar: 'الشركة كاملة' } }, ...meta.regions];
  const cityName = (id: string) => txt(cities.find((c) => c.id === id)?.name) || id;
  const branches = meta.regions.filter((r) => !region || r.id === region).flatMap((r) => (r.branches || []).map((b) => ({ ...b, city: r.id })));
  const label = (x: Node) => {
    switch (x.dim) {
      case 'dept': return txt(meta.pack.allDepartments.find((y) => y.id === x.id)?.name) || x.id;
      case 'region': return cityName(x.id);
      case 'branch': return x.id === '-' ? T('No branch given', 'بدون فرع') : txt(meta.regions.flatMap((r) => r.branches || []).find((b) => b.id === x.id)?.name) || x.id;
      case 'point': return x.id === 'store' ? T('Store', 'المتجر') : x.id === 'cars' ? T('Cars', 'السيارات') : T('Not split', 'غير موزع');
      case 'item': return txt(x.row.name);
      case 'group': return txt(x.row.group);
      case 'pl': return txt(PL_NAMES[x.id as PlLine]);
      default: return x.row.desc;
    }
  };
  const perLabel = (p: { start: string; index: number }) => (span === 'month' ? date(p.start, lang, { month: 'short', year: '2-digit' }) : span === 'week' ? T('W', 'أ') + (p.index + 1) : span === 'quarter' ? T('Q', 'ر') + (p.index + 1) : T('Total', 'الإجمالي'));
  const hasRev = rows.some((r) => r.pl === 'revenue'), hasBranches = meta.regions.some((r) => r.branches?.length);
  const flat: Array<{ n: Node; depth: number }> = [];
  const walk = (list: Node[], depth: number) => list.forEach((x) => { flat.push({ n: x, depth }); if (open.has(x.path)) walk(x.children, depth + 1); });
  walk(tree.nodes, 0);
  const max = Math.max(1, ...tree.nodes.flatMap((x) => x.values.map(Math.abs))), grand = addUp(tree.total);
  const toggle = (p: string) => setOpen((o) => { const x = new Set(o); if (x.has(p)) x.delete(p); else x.add(p); return x; });
  const openTo = (k: number) => { const x = new Set<string>(); const go = (l: Node[], i: number) => { if (i < k) l.forEach((y) => { x.add(y.path); go(y.children, i + 1); }); }; go(tree.nodes, 0); setOpen(x); };
  const filtered = !!((!contributor && dept) || region || branch);
  // a table cell opens to its lines; weeks are a spread of the months, so a week opens the months it takes from
  const MEASURE = (x: Measure): DrillMeasure => (x === 'below' ? 'costs' : x);
  const at = (i: number): [number, number] | undefined => { if (span === 'month') return [i, i]; if (span === 'quarter') { const q = periods[i]; const ks = keys.map((k, j) => (k >= q.start.slice(0, 7) && k <= q.end.slice(0, 7) ? j : -1)).filter((j) => j >= 0); return [ks[0], ks[ks.length - 1]]; } if (span === 'week') { const p = periods[i], ks = keys.map((k, j) => (k >= p.start.slice(0, 7) && k <= p.end.slice(0, 7) ? j : -1)).filter((j) => j >= 0); return [ks[0], ks[ks.length - 1]]; } return undefined; };
  const nodeFilter = (x: Node): BudgetFilter => { const f: Record<string, string> = {}; x.path.split('/').slice(1).forEach((id, i) => { const d = dims[i]; if (d !== 'pl' && d !== 'line') f[d] = id; }); return f as BudgetFilter; };
  const nodeMeasure = (x: Node): DrillMeasure => { const i = dims.indexOf('pl'), p = i >= 0 ? x.path.split('/')[i + 1] : ''; return p && measure !== 'net' ? MEASURE(p as PlLine) : MEASURE(measure); };
  const see = (title: string, m2: DrillMeasure, filter?: BudgetFilter, value?: number, i?: number) => drill({ title, measure: m2, filter, value: i !== undefined && span === 'week' ? undefined : value, range: i === undefined ? undefined : at(i), note: i !== undefined && span === 'week' ? T('A week is a share of its month: this shows the whole month it belongs to.', 'الأسبوع جزء من شهره: يُعرض هنا الشهر كاملًا.') : undefined });
  async function excel(whole: boolean) {
    setBusy(true); setMsg(null);
    try {
      const p = new URLSearchParams({ scope, lang, ...(whole ? {} : { ...(dept ? { dept } : {}), ...(region ? { region } : {}), ...(branch ? { branch } : {}) }) });
      const r = await fetch(`/api/budget/cycles/${cycleId}/export.xlsx?${p}`, { credentials: 'same-origin' });
      if (!r.ok) { const b = await r.json().catch(() => ({})); if (r.status === 401) window.dispatchEvent(new Event('cf13:signed-out')); throw new ApiError(b.error || 'server_error', r.status); }
      const name = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(r.headers.get('content-disposition') || '')?.[1] || 'budget.xlsx');
      const url = URL.createObjectURL(await r.blob()), a = document.createElement('a');
      a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10000);
      setMsg({ ok: true, t: T('The Excel file is ready in your downloads.', 'ملف Excel جاهز في التنزيلات.') });
    } catch (x) { setMsg({ ok: false, t: err(x instanceof ApiError ? x.code : 'network') }); } finally { setBusy(false); }
  }
  const pending = (d?.statuses || []).filter((x) => x.status !== 'approved').length;
  const v0 = VIEWS.find((v) => v.id === view)!;
  return (
    <div className="bgt bx">
      <div className="head">
        <div><span className="an-eyebrow">{d?.cycle.name}</span><h1>{T('Budget explorer', 'مستكشف الميزانية')}</h1>
          <p className="sub">{T('Every budget line by branch, city, month or week. SAR, excluding VAT.', 'كل سطر ميزانية حسب الفرع أو المدينة أو الشهر أو الأسبوع. بالريال وبدون ضريبة.')}</p></div>
        <div className="pills">
          {!params.cycle && meta.cycles.length > 1 && <select className="pill" value={cycleId} onChange={(x) => setPick(x.target.value)} aria-label={T('Budget round', 'دورة الميزانية')}>{meta.cycles.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
          <button type="button" className="btn bx-xl" disabled={busy || !d} onClick={() => excel(false)}><svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M10 3v9m0 0 4-4m-4 4L6 8M4 16h12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>{busy ? T('Preparing Excel…', 'جارٍ تجهيز Excel…') : filtered ? T('Export this view', 'تصدير هذا العرض') : T('Export to Excel', 'تصدير إلى Excel')}</button>
          {filtered && !contributor && <button type="button" className="btn ghost" disabled={busy || !d} onClick={() => excel(true)}>{T('Export everything', 'تصدير الكل')}</button>}
          <Link className="btn ghost" to="/budget">{T('Departments', 'الإدارات')}</Link>
        </div>
      </div>
      {msg && <p className={'msg ' + (msg.ok ? 'ok' : 'err')} role="status">{msg.t}</p>}
      <div className="bx-bar">
        <div className="seg" role="group" aria-label={T('Budgets included', 'الميزانيات المشمولة')}><button type="button" aria-pressed={scope === 'latest'} onClick={() => setScope('latest')}>{T('Latest entered', 'آخر ما أُدخل')}</button><button type="button" aria-pressed={scope === 'approved'} onClick={() => setScope('approved')}>{T('Approved only', 'المعتمدة فقط')}</button></div>
        {!contributor && <select className="pill" value={dept} onChange={(x) => setDept(x.target.value)} aria-label={T('Department', 'الإدارة')}><option value="">{T('All departments', 'كل الإدارات')}</option>{meta.pack.allDepartments.map((x) => <option key={x.id} value={x.id}>{txt(x.name)}</option>)}</select>}
        <select className="pill" value={region} onChange={(x) => { setRegion(x.target.value); setBranch(''); }} aria-label={T('City', 'المدينة')}><option value="">{T('All cities', 'كل المدن')}</option>{cities.map((x) => <option key={x.id} value={x.id}>{txt(x.name)}</option>)}</select>
        {hasBranches && region !== 'company' && <select className="pill" value={branch} onChange={(x) => { const b = branches.find((y) => y.id === x.target.value); if (b) setRegion(b.city); setBranch(x.target.value); }} aria-label={T('Branch', 'الفرع')}><option value="">{T('All branches', 'كل الفروع')}</option>{branches.map((b) => <option key={b.id} value={b.id}>{region ? '' : cityName(b.city) + ' · '}{txt(b.name)}</option>)}<option value="-">{T('No branch given', 'بدون فرع')}</option></select>}
        <input className="pill" value={text} onChange={(x) => setText(x.target.value)} placeholder={T('Find an item', 'ابحث عن بند')} aria-label={T('Find an item', 'ابحث عن بند')} />
        {(filtered || text) && <button type="button" className="link" onClick={() => { setDept(''); setRegion(''); setBranch(''); setText(''); }}>{T('Clear', 'مسح')}</button>}
      </div>
      {text && <p className="sub">{T('The search changes this screen only; the Excel file follows the department, city and branch choices.', 'البحث يغيّر هذه الشاشة فقط؛ ويتبع ملف Excel اختيار الإدارة والمدينة والفرع.')}</p>}
      {e && <p className="msg err">{e}</p>}
      {!d && !e && <Loading />}
      {d && <>
        {scope === 'latest' && pending > 0 && <p className="sub"><b className="warn-t">{contributor ? T('Not approved yet: these are the latest figures entered.', 'لم تُعتمد بعد: هذه آخر الأرقام المدخلة.') : T(`Departments not approved yet: ${pending}. Their latest figures, if any, are included here.`, `إدارات لم تُعتمد بعد: ${pending}. آخر أرقامها إن وجدت مشمولة هنا.`)}</b></p>}
        {!hasBranches && <div className="demo" role="note">{T('No branches are set up yet, so figures stop at the city. ', 'لم تُضف فروع بعد، فتتوقف الأرقام عند المدينة. ')}{s.me.role === 'owner' ? <Link className="link" to="/budget">{T('Add them under Department budgets, in "Cities, branches and Saudi HR rates".', 'أضفها من ميزانيات الإدارات في «المدن والفروع».')}</Link> : T('The owner adds them.', 'يضيفها المالك.')}</div>}
        <div className="an-kpis">
          {hasRev && <div className="an-kpi t-rec"><span className="l">{T('Revenue', 'الإيرادات')}</span><span className="v num"><Num on={() => see(T('Revenue', 'الإيرادات'), 'revenue', undefined, kpi.revenue)}><CountUp value={kpi.revenue} format={m} /></Num></span></div>}
          <div className="an-kpi t-pay"><span className="l">{T('Spending', 'الإنفاق')}</span><span className="v num"><Num on={() => see(T('Spending', 'الإنفاق'), 'spend', undefined, kpi.spend)}><CountUp value={kpi.spend} format={m} /></Num></span><span className="s">{T('a month ', 'شهريًا ')}{m(kpi.spend / Math.max(1, keys.length))}</span></div>
          {hasRev && !filtered && !text && !contributor && <div className="an-kpi t-brand"><span className="l">EBITDA</span><span className="v num"><Num on={() => see('EBITDA', 'ebitda', undefined, kpi.ebitda)}><CountUp value={kpi.ebitda} format={m} /></Num></span><span className="s">{kpi.revenue ? ((kpi.ebitda / kpi.revenue) * 100).toFixed(1) + '%' : ''}</span></div>}
          <div className="an-kpi t-brand"><span className="l">{T('Capex, in spending', 'الرأسمالية ضمن الإنفاق')}</span><span className="v num"><Num on={() => see(T('Capex', 'الرأسمالية'), 'capex', undefined, kpi.capex)}><CountUp value={kpi.capex} format={m} /></Num></span></div>
          <div className="an-kpi t-brand"><span className="l">{T('Lines', 'السطور')}</span><span className="v num">{rows.length}</span></div>
        </div>
        {rows.length === 0 ? <p className="empty">{T('No budget lines match this choice.', 'لا توجد سطور ميزانية تطابق هذا الاختيار.')}</p> : <>
          <div className="bgt-dash">
            {chart && <section className="card wide"><h2>{span === 'week' ? T('Week by week', 'أسبوعًا بأسبوع') : span === 'quarter' ? T('Quarter by quarter', 'ربعًا بربع') : span === 'year' ? T('Whole period', 'الفترة كاملة') : T('Month by month', 'شهرًا بشهر')}</h2>
              <MonthColumns months={periods.map(perLabel)} revenue={chart.rev} costs={chart.cost} labels={{ revenue: T('Revenue', 'الإيرادات'), costs: T('Spending', 'الإنفاق') }} onPick={(i) => see(perLabel(periods[i]), 'net', undefined, undefined, i)} /></section>}
            {tree.nodes.length > 1 && <section className="card wide"><h2>{T('Largest in this view', 'الأكبر في هذا العرض')}</h2><HBars rows={tree.nodes.slice(0, 8).map((x) => ({ id: x.path, label: label(x), a: x.total }))} labels={{ a: T('Total', 'الإجمالي') }} onPick={(id) => { const x = tree.nodes.find((y) => y.path === id); if (x) see(label(x), nodeMeasure(x), nodeFilter(x), x.total); }} /></section>}
          </div>
          <section className="card" style={{ marginTop: 20 }}>
            <div className="bx-bar">
              <select className="pill" value={view} onChange={(x) => { setView(x.target.value); if (x.target.value === 'point') setMeasure('revenue'); setOpen(new Set()); }} aria-label={T('Rows', 'الصفوف')}>{VIEWS.map((v) => <option key={v.id} value={v.id}>{T(v.en, v.ar)}</option>)}</select>
              <div className="seg" role="group" aria-label={T('Columns', 'الأعمدة')}>{([['week', T('Week', 'أسبوع')], ['month', T('Month', 'شهر')], ['quarter', T('Quarter', 'ربع')], ['year', T('Total', 'الإجمالي')]] as Array<[Span, string]>).map(([k, l]) => <button key={k} type="button" aria-pressed={span === k} onClick={() => setSpan(k)}>{l}</button>)}</div>
              <select className="pill" value={measure} onChange={(x) => setMeasure(x.target.value as Measure)} aria-label={T('Figure', 'الرقم')}><option value="spend">{T('Spending', 'الإنفاق')}</option><option value="net">{T('Revenue less spending', 'الإيرادات ناقص الإنفاق')}</option>{PL_LINES.map((p) => <option key={p} value={p}>{txt(PL_NAMES[p])}</option>)}</select>
              <span className="bx-lv">{T('Open to level', 'افتح حتى مستوى')} {dims.map((_, i) => <button key={i} type="button" className="link" onClick={() => openTo(i)}>{i + 1}</button>)}</span>
            </div>
            {span === 'week' && <p className="sub">{T('Weeks run Sunday to Saturday. Departments budget by month; each month is spread over its days, and the weeks add back to it exactly.', 'الأسابيع من الأحد إلى السبت. تُعد الميزانية شهريًا ويوزع كل شهر على أيامه، ومجموع الأسابيع يطابقه تمامًا.')}</p>}
            {tree.nodes.length === 0 ? <p className="empty">{T('Nothing of this kind in this choice.', 'لا يوجد من هذا النوع في هذا الاختيار.')}</p> :
              <div className="bx-wrap" tabIndex={0} role="region" aria-label={T('Budget table', 'جدول الميزانية')}><table className="bx-t">
                <thead><tr><th className="bx-l">{T(v0.en, v0.ar)}</th><th>{T('Total', 'الإجمالي')}</th><th>%</th>{span !== 'year' && periods.map((p) => <th key={p.key} title={p.start + ' – ' + p.end}>{perLabel(p)}{span === 'week' && <small>{date(p.start, lang, { day: 'numeric', month: 'short' })}</small>}</th>)}</tr></thead>
                <tbody>{flat.map(({ n: x, depth }) => <tr key={x.path} className={'d' + depth}>
                  <th className="bx-l" scope="row" style={{ paddingInlineStart: 10 + depth * 18 }}>{x.children.length ? <button type="button" className={'bx-x' + (open.has(x.path) ? ' on' : '')} aria-expanded={open.has(x.path)} aria-label={label(x)} onClick={() => toggle(x.path)}>›</button> : <span className="bx-x" />}{label(x)}</th>
                  <td className="bx-tot"><Num on={() => see(label(x), nodeMeasure(x), nodeFilter(x), x.total)}>{acc(x.total)}</Num></td><td className="sub">{grand ? ((x.total / grand) * 100).toFixed(1) + '%' : ''}</td>
                  {span !== 'year' && x.values.map((v, i) => <td key={i} style={{ background: `color-mix(in oklab, var(--brand) ${Math.round(Math.min(1, Math.abs(v) / max) * 26)}%, transparent)` }}><Num on={v ? () => see(label(x), nodeMeasure(x), nodeFilter(x), v, i) : undefined}>{acc(v)}</Num></td>)}
                </tr>)}
                  <tr className="bx-sum"><th className="bx-l" scope="row">{T('Total', 'الإجمالي')}</th><td className="bx-tot"><Num on={() => see(T('Total', 'الإجمالي'), MEASURE(measure), undefined, grand)}>{acc(grand)}</Num></td><td />{span !== 'year' && tree.total.map((v, i) => <td key={i}><Num on={v ? () => see(perLabel(periods[i]), MEASURE(measure), undefined, v, i) : undefined}>{acc(v)}</Num></td>)}</tr></tbody>
              </table></div>}
          </section>
        </>}
      </>}
    </div>
  );
}
