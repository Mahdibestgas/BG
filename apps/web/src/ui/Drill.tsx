// One panel behind every figure: click a number, see what it is made of, click again to go one level deeper, down to
// the line or the payment. It shows what the lines add up to, and says so when that differs from the figure clicked.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { DRILL_SIGNS, drillFilter, drillGroup, drillNext, drillRows, drillTotal, drillValues, PL_NAMES, plOf, type BudgetFilter, type DrillLeaf, type DrillMeasure, type DrillRange, type ExploreRow } from '@cf13/budget';
import { api, ApiError, type Forecast, type Item, type PlanSummary } from '../api';
import { acc, date, m, repeatsMonths } from '../format';
import { useSession } from '../App';
import { useI18n } from '../i18n';
import type { Meta } from '../screens/Budget';

export interface DrillSpec {
  title: string; sub?: string;
  /** The figure as shown on screen: the panel checks its own total against it. */
  value?: number;
  dims: Array<{ id: string; label: string }>;
  periods: string[]; range?: DrillRange;
  leaves: DrillLeaf[] | (() => Promise<DrillLeaf[]>);
  /** The rows behind one line, when the server keeps more detail than the line itself. */
  deeper?: (leaf: DrillLeaf) => Promise<DrillLeaf[]>;
  link?: { to: string; label: string }; note?: string;
  /** Owner and finance can turn what they are looking at into a task. */
  taskFor?: { department?: string };
}
const Ctx = createContext<((s: DrillSpec) => void) | null>(null);
export const useDrill = () => { const c = useContext(Ctx); if (!c) throw new Error('no drill'); return c; };

/** A figure that opens. Same look as the text around it, a dotted line under it, and it works from the keyboard. */
export function Num({ on, children, className = '', label }: { on?: () => void; children: ReactNode; className?: string; label?: string }) {
  return on ? <button type="button" className={'dn ' + className} aria-label={label} onClick={(e) => { e.stopPropagation(); on(); }}>{children}</button> : <span className={className}>{children}</span>;
}

export function DrillProvider({ children }: { children: ReactNode }) {
  const [spec, setSpec] = useState<{ s: DrillSpec; n: number } | null>(null), n = useRef(0);
  const open = useCallback((s: DrillSpec) => setSpec({ s, n: ++n.current }), []);
  return <Ctx.Provider value={open}>{children}{spec && <Panel key={spec.n} spec={spec.s} onClose={() => setSpec(null)} />}</Ctx.Provider>;
}

function Panel({ spec, onClose }: { spec: DrillSpec; onClose: () => void }) {
  const { lang, err } = useI18n();
  const T = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const dlg = useRef<HTMLDialogElement>(null), s = useSession();
  const N = spec.periods.length, full: DrillRange = spec.range || [0, Math.max(0, N - 1)];
  const [leaves, setLeaves] = useState<DrillLeaf[] | null>(Array.isArray(spec.leaves) ? spec.leaves : null), [e, setE] = useState('');
  const [path, setPath] = useState<Array<{ dim: string; id: string; label: string }>>([]), [pick, setPick] = useState<string | null>(null), [range, setRange] = useState<DrillRange>(full);
  const [more, setMore] = useState<DrillLeaf[] | null>(null), [showAll, setShowAll] = useState(false);
  useEffect(() => { const d = dlg.current; if (d && !d.open) d.showModal(); }, []);
  useEffect(() => {
    if (Array.isArray(spec.leaves)) return;
    let live = true;
    spec.leaves().then((l) => { if (live) setLeaves(l); }).catch((x) => { if (live) setE(err(x instanceof ApiError ? x.code : 'network')); });
    return () => { live = false; };
  }, [spec, err]);

  const used = useMemo(() => Object.fromEntries(path.map((p) => [p.dim, p.id])), [path]);
  const here = useMemo(() => drillFilter(leaves || [], used), [leaves, used]);
  const next = useMemo(() => drillNext(here, spec.dims.map((d) => d.id), used), [here, spec.dims, used]);
  const single = here.length === 1 ? here[0] : null, bottom = !!single && (path.length > 0 || !next.length);
  useEffect(() => {
    setMore(null);
    if (!bottom || !single || !spec.deeper) return;
    let live = true;
    spec.deeper(single).then((l) => { if (live) setMore(l); }).catch(() => { if (live) setMore([]); });
    return () => { live = false; };
  }, [bottom, single, spec]);

  const dim = pick && next.includes(pick) ? pick : next[0];
  const total = drillTotal(here, range), values = useMemo(() => drillValues(here), [here]);
  const groups = useMemo(() => (dim && !bottom ? drillGroup(here, dim, range).filter((g) => g.total || range[0] === full[0] && range[1] === full[1]) : []), [here, dim, bottom, range, full]);
  // a share of the total means nothing when some parts add and others take away
  const mixed = groups.some((g) => g.total < 0) && groups.some((g) => g.total > 0);
  const max = Math.max(1, ...groups.map((g) => Math.abs(g.total))), shown = showAll ? groups : groups.slice(0, 40);
  const one = range[0] === range[1] && N > 1, whole = range[0] === full[0] && range[1] === full[1];
  const rangeLabel = one ? spec.periods[range[0]] : N > 1 ? spec.periods[range[0]] + ' – ' + spec.periods[range[1]] : '';
  const gap = spec.value !== undefined && !path.length && whole && leaves ? total - spec.value : 0;
  const go = (k: number) => { setPath(path.slice(0, k)); setPick(null); setShowAll(false); };
  const peak = Math.max(1, ...values.map(Math.abs));
  const csv = () => {
    const q = (v: string) => '"' + (/^[=+\-@\t]/.test(v) ? "'" + v : v).replace(/"/g, '""') + '"';
    const rows = [[...spec.dims.map((d) => d.label), ...spec.periods, T('Total', 'الإجمالي')], ...here.map((l) => [...spec.dims.map((d) => l.by[d.id]?.label || ''), ...l.values.map(String), String(drillTotal([l], [0, Math.max(0, N - 1)]))])];
    const text = rows.map((r, i) => r.map((v, j) => (i && j >= spec.dims.length ? v : q(v))).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' })), a = document.createElement('a');
    a.href = url; a.download = spec.title.replace(/[^\p{L}\p{N}]+/gu, '-') + '.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  return (
    <dialog ref={dlg} className="dx" aria-label={spec.title} onClose={onClose} onClick={(x) => { if (x.target === dlg.current) dlg.current?.close(); }}>
      <div className="dx-in">
        <header className="dx-top">
          <nav className="dx-path" aria-label={T('Where you are', 'موقعك')}>
            <button type="button" onClick={() => go(0)} disabled={!path.length}>{spec.title}</button>
            {path.map((p, i) => <button type="button" key={i} onClick={() => go(i + 1)} disabled={i === path.length - 1}>{p.label}</button>)}
          </nav>
          <button type="button" className="dx-x" aria-label={T('Close', 'إغلاق')} onClick={() => dlg.current?.close()}><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg></button>
        </header>
        {e && <p className="msg err">{e}</p>}
        {!leaves && !e && <p className="sub">{T('Opening…', 'جارٍ الفتح…')}</p>}
        {leaves && <>
          <div className="dx-fig" key={path.length + '|' + range.join()}><b className="num">{m(total)}</b><span className="sub">SAR{rangeLabel ? ' · ' + rangeLabel : ''}{!whole && <> · <button type="button" className="link" onClick={() => setRange(full)}>{T('show the whole period', 'اعرض الفترة كاملة')}</button></>}</span></div>
          {spec.sub && !path.length && <p className="sub">{spec.sub}</p>}
          {Math.abs(gap) > 5 && <p className="dx-gap">{T(`The screen shows ${m(spec.value!)}; the lines below add up to ${m(total)}, a difference of ${m(gap)}.`, `تعرض الشاشة ${m(spec.value!)}، ومجموع السطور أدناه ${m(total)}، بفارق ${m(gap)}.`)}</p>}
          {N > 1 && here.length > 0 && <div className="dx-bars" role="group" aria-label={T('Pick a period', 'اختر فترة')}>
            {values.map((v, i) => <button type="button" key={i} aria-pressed={one && range[0] === i} className={(i >= range[0] && i <= range[1] ? 'in' : '') + (v < 0 ? ' neg' : '')} title={spec.periods[i] + ' · ' + m(v)} aria-label={spec.periods[i] + ' ' + m(v)} onClick={() => setRange(one && range[0] === i ? full : [i, i])}><i style={{ height: Math.max(v ? 4 : 0, (Math.abs(v) / peak) * 100) + '%' }} /></button>)}
          </div>}
          {N > 1 && here.length > 0 && <div className="dx-ends sub"><span>{spec.periods[0]}</span><span>{spec.periods[N - 1]}</span></div>}
          {!here.length && <p className="empty">{T('Nothing has been entered behind this figure yet.', 'لم يُدخل شيء خلف هذا الرقم بعد.')}</p>}

          {!bottom && next.length > 0 && <>
            <div className="dx-by"><span className="sub">{T('Break down by', 'التقسيم حسب')}</span>
              <div className="seg" role="group" aria-label={T('Break down by', 'التقسيم حسب')}>{next.map((d) => <button type="button" key={d} aria-pressed={d === dim} onClick={() => { setPick(d); setShowAll(false); }}>{spec.dims.find((x) => x.id === d)?.label}</button>)}</div></div>
            <ul className="dx-list">{shown.map((g) => <li key={g.id}><button type="button" onClick={() => { setPath([...path, { dim, id: g.id, label: g.label }]); setPick(null); setShowAll(false); }}>
              <span className="n">{g.label}{g.count > 1 && <small>{T(`${g.count} lines`, `${g.count} سطور`)}</small>}</span><b className="num">{acc(g.total)}</b><span className="p sub">{total && !mixed ? ((g.total / total) * 100).toFixed(1) + '%' : ''}</span>
              <i className={g.total < 0 ? 'neg' : ''} style={{ width: (Math.abs(g.total) / max) * 100 + '%' }} /></button></li>)}</ul>
            {groups.length > shown.length && <button type="button" className="link" onClick={() => setShowAll(true)}>{T(`Show all ${groups.length}`, `اعرض الكل (${groups.length})`)}</button>}
          </>}

          {bottom && single && <div className="dx-leaf">
            <dl>{spec.dims.filter((d) => single.by[d.id] && single.by[d.id].label !== '–').map((d) => <div key={d.id}><dt>{d.label}</dt><dd>{single.by[d.id].label}</dd></div>)}
              {[...(single.facts || []), ...(more?.length === 1 ? more[0].facts || [] : [])].map(([k, v], i) => <div key={'f' + i}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
            {more && more.length > 1 && <><h3>{T('Entries behind this line', 'القيود خلف هذا السطر')}</h3>
              <ul className="dx-list">{more.map((l) => ({ l, t: drillTotal([l], range) })).filter((x) => x.t).sort((a, b) => Math.abs(b.t) - Math.abs(a.t)).slice(0, 200).map(({ l, t }, i) => <li key={i}><div className="row"><span className="n">{Object.values(l.by)[0]?.label}<small>{(l.facts || []).map(([k, v]) => k + ' ' + v).join(' · ')}</small></span><b className="num">{acc(t)}</b></div></li>)}</ul></>}
            {N > 1 && <table className="tbl"><tbody>{single.values.map((v, i) => (v || N <= 13) && i >= range[0] && i <= range[1] ? <tr key={i}><td>{spec.periods[i]}</td><td className="n num">{acc(v)}</td></tr> : null)}<tr className="tot"><td><b>{T('Total', 'الإجمالي')}</b></td><td className="n num"><b>{acc(total)}</b></td></tr></tbody></table>}
          </div>}
          {spec.note && <p className="sub">{spec.note}</p>}
          <footer className="dx-foot">
            {here.length > 0 && <button type="button" className="btn ghost" onClick={csv}>{T('Download these lines', 'تنزيل هذه السطور')}</button>}
            {spec.taskFor && (s.me.role === 'owner' || s.me.role === 'finance') && <Link className="btn ghost" to={`/tasks?${new URLSearchParams({ new: '1', title: [spec.title, ...path.map((p) => p.label)].join(', ').slice(0, 140), dept: used.dept || spec.taskFor.department || '' })}`} onClick={() => dlg.current?.close()}>{T('Assign a task about this', 'إسناد مهمة حول هذا')}</Link>}
            {spec.link && <Link className="btn ghost" to={spec.link.to} onClick={() => dlg.current?.close()}>{spec.link.label}</Link>}
          </footer>
        </>}
      </div>
    </dialog>
  );
}

// ---------------------------------------------------------------- budget figures
export interface BudgetDrill { title: string; measure: DrillMeasure; filter?: BudgetFilter; value?: number; month?: number; range?: DrillRange; note?: string }
/** Opens a budget figure down to the line, on the same budgets the screen counts (approved, latest, or with those waiting). */
export function useBudgetDrill(cycleId: string, meta: Meta | null, scope: 'approved' | 'latest' | 'preview', given?: ExploreRow[]) {
  const open = useDrill(), { lang, txt } = useI18n();
  return useCallback((o: BudgetDrill) => {
    if (!meta) return;
    const T = (en: string, ar: string) => (lang === 'ar' ? ar : en);
    const cities = new Map(meta.regions.map((r) => [r.id, txt(r.name)])), branches = new Map(meta.regions.flatMap((r) => (r.branches || []).map((b) => [b.id, txt(b.name)] as const)));
    const depts = new Map(meta.pack.allDepartments.map((d) => [d.id, txt(d.name)])), keys = meta.cycles.find((c) => c.id === cycleId)?.monthKeys || [];
    const STATUS: Record<string, string> = { draft: T('draft', 'مسودة'), submitted: T('waiting for approval', 'بانتظار الاعتماد'), approved: T('approved', 'معتمدة'), returned: T('returned', 'أعيدت') };
    const measures = Object.keys(DRILL_SIGNS[o.measure]).length;
    const build = (rows: ExploreRow[]): DrillLeaf[] => drillRows(rows, o.measure, o.filter).map(({ row: r, sign }, i) => ({
      by: {
        ...(measures > 1 ? { pl: { id: r.pl, label: txt(PL_NAMES[r.pl]) } } : {}), dept: { id: r.dept, label: depts.get(r.dept) || r.dept }, region: { id: r.region, label: r.region === 'company' ? T('Whole company', 'الشركة كاملة') : cities.get(r.region) || r.region },
        branch: { id: r.branch || '-', label: r.branch ? branches.get(r.branch) || r.branch : T('No branch given', 'بدون فرع') }, item: { id: r.item, label: txt(r.name) }, line: { id: String(i), label: r.desc || txt(r.name) }
      },
      values: r.amounts.map((v) => v * sign),
      facts: [[T('Budget', 'الميزانية'), T(`revision ${r.revision}, ${STATUS[r.status] || r.status}`, `المراجعة ${r.revision}، ${STATUS[r.status] || r.status}`)],
        ...(r.qty && r.price !== null ? [[T('Worked out as', 'طريقة الحساب'), T(`${acc(r.qty.reduce((a, b) => a + b, 0))} units × ${r.price.toLocaleString('en-US', { maximumFractionDigits: 4 })}`, `${acc(r.qty.reduce((a, b) => a + b, 0))} وحدة × ${r.price.toLocaleString('en-US', { maximumFractionDigits: 4 })}`)] as [string, string]] : []),
        ...(r.note ? [[T('Note', 'ملاحظة'), r.note] as [string, string]] : [])]
    }));
    open({
      title: o.title, value: o.value, range: o.range || (o.month === undefined ? undefined : [o.month, o.month]), note: o.note,
      dims: [...(measures > 1 ? [{ id: 'pl', label: T('Type', 'النوع') }] : []), { id: 'dept', label: T('Department', 'الإدارة') }, { id: 'region', label: T('City', 'المدينة') }, { id: 'branch', label: T('Branch', 'الفرع') }, { id: 'item', label: T('Item', 'البند') }, { id: 'line', label: T('Line', 'السطر') }],
      periods: keys.map((k) => date(k + '-01', lang, { month: 'short', year: '2-digit' })),
      leaves: given ? build(given) : () => api<{ rows: ExploreRow[] }>('GET', `/api/budget/cycles/${cycleId}/explore?scope=${scope}`).then((r) => build(r.rows)),
      taskFor: { department: o.filter?.dept },
      link: { to: `/budget/${cycleId}/explore`, label: T('Open the explorer', 'فتح المستكشف') }
    });
  }, [open, lang, txt, cycleId, meta, scope, given]);
}
/** The drill measure of a catalogue item, whichever P&L line it sits on. */
export const measureOf = (it: Parameters<typeof plOf>[0]): DrillMeasure => { const p = plOf(it); return p === 'below' ? 'costs' : p; };

// ---------------------------------------------------------------- cash figures
export interface CashDrill { title: string; what: 'receipts' | 'payments' | 'net' | 'closing' | 'opening'; cats?: string[]; l3?: string; value?: number; range?: DrillRange; note?: string }
/** Exact calendar months, when the plan carries each line's own monthly amounts. */
export interface CashMonths { labels: string[]; lines: Array<{ cat: string; l3: string; monthly?: number[] }>; opening: number }
/** Opens a cash figure: receipts or payments, their category, the line, and the entries behind it. */
export function useCashDrill(f: Forecast | null, plan: PlanSummary | null, months?: CashMonths | null) {
  const open = useDrill(), { lang, txt } = useI18n();
  return useCallback((o: CashDrill) => {
    if (!f || !plan) return;
    const T = (en: string, ar: string) => (lang === 'ar' ? ar : en), bal = o.what === 'closing' || o.what === 'opening', years = repeatsMonths(f.weeks);
    const n = months ? months.labels.length : f.weeks.length, dir = (s: string) => (o.what === 'payments' ? 1 : s === 'receipts' ? 1 : -1);
    const FLOW: Record<string, string> = { opening: T('Opening cash', 'النقد الافتتاحي'), receipts: T('Receipts', 'المقبوضات'), payments: T('Payments', 'المدفوعات'), other: T('Interest and facility', 'الفوائد والتسهيلات') };
    const leaves: DrillLeaf[] = [];
    for (const c of f.categories) {
      if (c.section !== 'receipts' && c.section !== 'payments') continue;
      if ((o.what === 'receipts' || o.what === 'payments') && c.section !== o.what) continue;
      if (o.cats && !o.cats.includes(c.id)) continue;
      for (const r of f.l3[c.id] || []) {
        if (o.l3 && r.l3 !== o.l3) continue;
        const v = months ? months.lines.filter((l) => l.cat === c.id && l.l3 === r.l3).reduce((a, l) => a.map((x, i) => x + (l.monthly?.[i] || 0)), new Array<number>(n).fill(0)) : r.values;
        leaves.push({ by: { flow: { id: c.section, label: FLOW[c.section] }, cat: { id: c.id, label: txt(c) }, l3: { id: c.id + '|' + r.l3, label: txt(r.label) } }, values: v.map((x) => x * dir(c.section)) });
      }
    }
    if (bal) {
      const first = new Array<number>(n).fill(0); first[0] = months ? months.opening : f.l1.opening[0];
      leaves.unshift({ by: { flow: { id: 'opening', label: FLOW.opening }, cat: { id: 'opening', label: FLOW.opening }, l3: { id: 'opening', label: FLOW.opening } }, values: first });
      if (!months) {
        const rest = f.weeks.map((_, i) => f.l1.closing[i] - f.l1.opening[i] - f.l1.receipts[i] + f.l1.payments[i]);
        if (rest.some((x) => Math.abs(x) > 0.5)) leaves.push({ by: { flow: { id: 'other', label: FLOW.other }, cat: { id: 'other', label: FLOW.other }, l3: { id: 'other', label: FLOW.other } }, values: rest });
      }
    }
    open({
      title: o.title, value: o.value, range: o.range, note: o.note ?? (bal ? T('A balance is the opening cash, plus every receipt, less every payment up to that date.', 'الرصيد هو النقد الافتتاحي مضافًا إليه كل مقبوض ومطروحًا منه كل مدفوع حتى ذلك التاريخ.') : undefined), leaves,
      dims: [...(bal || o.what === 'net' ? [{ id: 'flow', label: T('Flow', 'الاتجاه') }] : []), { id: 'cat', label: T('Category', 'الفئة') }, { id: 'l3', label: T('Line', 'السطر') }],
      periods: months ? months.labels : f.weeks.map((w) => w.label + ' · ' + date(w.start, lang, { day: 'numeric', month: 'short', ...(years ? { year: '2-digit' } : {}) })),
      deeper: async (leaf) => {
        const id = leaf.by.l3.id, at = id.indexOf('|');
        if (at < 0) return [];
        const r = await api<{ items: Item[] }>('GET', `/api/plans/${plan.id}/items?cat=${encodeURIComponent(id.slice(0, at))}&l3=${encodeURIComponent(id.slice(at + 1))}`);
        const by = new Map<string, DrillLeaf>(), sign = leaf.values.some((v) => v < 0) ? -1 : 1;
        for (const it of r.items) {
          const k = [it.note?.en, it.date, it.ref].join('|'), label = txt(it.note) || it.ref || '–';
          const l = by.get(k) || { by: { note: { id: k, label } }, values: new Array<number>(f.weeks.length).fill(0), facts: [...(it.date ? [[T('on', 'في'), date(it.date, lang)] as [string, string]] : []), ...(it.ref ? [[T('ref.', 'مرجع'), it.ref] as [string, string]] : []), ...(it.overdue ? [[T('overdue', 'متأخر'), ''] as [string, string]] : [])] };
          l.values[it.w] += it.amount * sign; by.set(k, l);
        }
        const out = [...by.values()];
        // one entry a week with the same explanation: that is the basis of the line, not a list worth showing
        if (out.length === 1) return [{ ...out[0], facts: [[T('How it is worked out', 'أساس الحساب'), out[0].by.note.label], ...(out[0].facts || [])] }];
        return months ? [] : out;
      },
      link: { to: '/cash-flow', label: T('Open the cash flow ledger', 'فتح سجل التدفق النقدي') }
    });
  }, [open, lang, txt, f, plan, months]);
}
