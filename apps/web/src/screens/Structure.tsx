import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { addOps, addUp, areasOf, branchPl, type BranchOps, type BranchPl, type BudgetFilter, type DrillMeasure, type ExploreRow, type OrgNode, type SalesUnit, type Structure as Org } from '@cf13/budget';
import { api, ApiError } from '../api';
import { useSession } from '../App';
import { m } from '../format';
import { useI18n } from '../i18n';
import { Num, useBudgetDrill } from '../ui/Drill';
import { Loading } from '../ui/Loading';
import { useBudgetMeta } from './Budget';

interface Data { cycle: { id: string; name: string; monthKeys: string[] }; rows: ExploreRow[] }
const people = (o?: BranchOps) => (o?.own || 0) + (o?.outsourced || 0);

/** One small mark per sales point, so a branch with fourteen cars looks like one. */
function Points({ ops, label }: { ops?: BranchOps; label: string }) {
  const cars = ops?.cars || 0;
  return (
    <span className="st-pts" role="img" aria-label={label} title={label}>
      {ops?.stores ? <svg className="shop" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 6.5 3.2 3h9.6L14 6.5M3 7v6h10V7M6.5 13V9.5h3V13" /></svg> : null}
      {Array.from({ length: Math.min(cars, 16) }, (_, i) => <svg key={i} className="car" viewBox="0 0 16 10" aria-hidden="true"><path d="M1 7.5V2h8v5.5M9 4h3.2L15 6v1.5h-1M4 7.5h6" /><circle cx="3.6" cy="8" r="1.3" /><circle cx="12" cy="8" r="1.3" /></svg>)}
    </span>
  );
}

/** The branch opened up: its cost centre, then the store and every car, as they are set up in Odoo. */
function Units({ units, centre, branch }: { units: SalesUnit[]; centre?: string; branch: string }) {
  const { lang } = useI18n(), T = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const KIND = { store: T('Store', 'متجر'), car: T('Car', 'سيارة'), machine: T('Machine', 'مكينة') };
  return (
    <div className="st-units">
      <div className="st-uh"><b>{T('Sales points in Odoo', 'نقاط البيع في أودو')}</b><span className="sub">{centre ? <>{T('Cost centre: ', 'مركز التكلفة: ')}<bdi>{centre}</bdi></> : T('No cost centre in Odoo yet', 'لا يوجد مركز تكلفة في أودو بعد')}</span></div>
      <ul aria-label={branch}>{units.map((u, i) => <li key={i} className={u.kind}>
        <svg viewBox="0 0 16 16" aria-hidden="true">{u.kind === 'car' ? <><path d="M1 11V5h8v6M9 7h3.2L15 9.2V11h-1M4.5 11h6" /><circle cx="3.6" cy="11.5" r="1.4" /><circle cx="12" cy="11.5" r="1.4" /></> : u.kind === 'store' ? <path d="M2 6.5 3.2 3h9.6L14 6.5M3 7v6h10V7M6.5 13V9.5h3V13" /> : <path d="M4 2h8v12H4zM6 5h4M6 8h4M7 11h2" />}</svg>
        <span><b>{u.plate ? <bdi>{u.plate}</bdi> : KIND[u.kind]}</b><small><bdi>{u.name}</bdi></small></span>{u.pos && <small className="num">{T('ID ', 'رقم ')}{u.pos}</small>}
      </li>)}</ul>
    </div>
  );
}

/** The company from the CEO down to each branch, its store and its cars, with what every branch earns and costs. */
export function StructureScreen() {
  const s = useSession(), { lang, txt, err } = useI18n();
  const T = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const { meta, error, reload } = useBudgetMeta();
  const [pick, setPick] = useState(''), [d, setD] = useState<Data | null>(null), [e, setE] = useState(''), [year, setYear] = useState(''), [city, setCity] = useState(''), [q, setQ] = useState(''), [open, setOpen] = useState('');
  const cycleId = pick || meta?.cycles.find((c) => c.status === 'open')?.id || meta?.cycles[0]?.id || '';
  useEffect(() => {
    if (!cycleId) return;
    let live = true; setD(null);
    api<Data>('GET', `/api/budget/cycles/${cycleId}/explore?scope=latest`).then((r) => { if (live) setD(r); }).catch((x) => { if (live) setE(err(x instanceof ApiError ? x.code : 'network')); });
    return () => { live = false; };
  }, [cycleId, err]);
  const keys = d?.cycle.monthKeys || [], years = [...new Set(keys.map((k) => k.slice(0, 4)))], yr = years.includes(year) ? year : years[0] || '';
  const range = useMemo<[number, number]>(() => { const at = keys.flatMap((k, i) => (k.startsWith(yr) ? [i] : [])); return [at[0] ?? 0, at[at.length - 1] ?? 0]; }, [d, yr]); // eslint-disable-line react-hooks/exhaustive-deps
  const pl = useMemo(() => new Map(branchPl(d?.rows || [], range).map((x) => [x.region + '/' + x.branch, x])), [d, range]);
  const open2 = useBudgetDrill(cycleId, meta, 'latest', d?.rows);
  if (error) return <p className="msg err">{err(error)}</p>;
  if (!meta || (cycleId && !d && !e)) return <Loading />;

  const areas = areasOf(meta.regions), all = areas.flatMap((a) => a.branches), openNow = all.filter((b) => b.ops && !b.planned);
  const total = addOps(all.map((b) => b.ops)), org = meta.structure;
  const see = (title: string, measure: DrillMeasure, value: number, filter: BudgetFilter) => open2({ title: title + ' · ' + yr, measure, value, filter, range });
  const none: BranchPl = { region: '', branch: '', revenue: 0, store: 0, cars: 0, cogs: 0, opex: 0, people: 0, capex: 0, contribution: 0 };
  const of = (region: string, b: string) => pl.get(region + '/' + b) || none;
  const find = q.trim().toLowerCase();
  const shown = areas.filter((a) => !city || a.region === city).map((a) => ({ ...a, branches: a.branches.filter((b) => !find || (b.name.en + ' ' + b.name.ar + ' ' + a.area.en + ' ' + a.area.ar).toLowerCase().includes(find)).sort((x, y) => of(a.region, y.id).revenue - of(a.region, x.id).revenue) })).filter((a) => a.branches.length);
  const top = Math.max(1, ...all.map((b) => { const a = areas.find((x) => x.branches.includes(b))!; return of(a.region, b.id).revenue; }));
  // Arabic counts change form: one, two, three to ten, eleven and up
  const ar = (n: number, one: string, two: string, few: string, many: string) => (n === 1 ? one : n === 2 ? two : n <= 10 ? `${n} ${few}` : `${n} ${many}`);
  const howMany = (list: typeof all, region: string) => { const n = list.length;
    if (list.every((b) => b.planned)) return T(n === 1 ? '1 planned site' : `${n} planned groups of sites`, ar(n, 'موقع مخطط', 'مجموعتان مخططتان', 'مجموعات مخططة', 'مجموعة مخططة'));
    if (region === 'channels') return T(`${n} sales channels`, ar(n, 'قناة بيع', 'قناتا بيع', 'قنوات بيع', 'قناة بيع'));
    return T(n === 1 ? '1 branch' : `${n} branches`, ar(n, 'فرع واحد', 'فرعان', 'فروع', 'فرعًا')); };
  const cities = [...new Map(areas.map((a) => [a.region, a.city])).entries()];

  return (
    <div className="bgt st">
      <div className="head">
        <div><h1>{T('Company structure', 'هيكل الشركة')}</h1>
          <p className="sub">{T('From the CEO to each branch, its store and its cars, with what every branch earns and costs. SAR, excluding VAT.', 'من الرئيس التنفيذي إلى كل فرع ومتجره وسياراته، مع إيرادات وتكاليف كل فرع. بالريال وبدون ضريبة.')}</p></div>
        <div className="pills">
          {meta.cycles.length > 1 && <select className="pill" value={cycleId} onChange={(x) => setPick(x.target.value)} aria-label={T('Budget round', 'دورة الميزانية')}>{meta.cycles.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
          {years.length > 1 && <div className="seg" role="group" aria-label={T('Year', 'السنة')}>{years.map((y) => <button key={y} type="button" aria-pressed={y === yr} onClick={() => setYear(y)}>{y}</button>)}</div>}
          {cycleId && <Link className="btn ghost" to={`/budget/${cycleId}/explore`}>{T('Explore and export Excel', 'استكشاف وتصدير Excel')}</Link>}
        </div>
      </div>
      {e && <p className="msg err">{e}</p>}
      {!org && !openNow.length && <div className="demo" role="note">{T('No structure is loaded yet. The owner loads it with the first budget file under Department budgets.', 'لم يُحمّل الهيكل بعد. يحمّله المالك مع ملف الميزانية الأولى من ميزانيات الإدارات.')} <Link className="link" to="/budget">{T('Department budgets', 'ميزانيات الإدارات')}</Link></div>}

      {openNow.length > 0 && <div className="st-sum">
        {([[T('Branches', 'الفروع'), openNow.length], [T('Stores', 'المتاجر'), total.stores], [T('Cars', 'السيارات'), total.cars], [T('Branch staff', 'موظفو الفروع'), people(total)], [T('of them outsourced', 'منهم عمالة خارجية'), total.outsourced], [T('Cylinders a day', 'أسطوانات يوميًا'), total.unitsDay]] as Array<[string, number]>).map(([l, v]) => <div key={l}><b className="num">{Math.round(v).toLocaleString('en-US')}</b><span>{l}</span></div>)}
      </div>}

      {org && <Chart org={org} owner={s.me.role === 'owner'} onSaved={reload} />}

      {areas.length > 0 && <section className="card" style={{ marginTop: 20 }}>
        <div className="guide-head"><h2>{T('Branches, stores and cars', 'الفروع والمتاجر والسيارات')} <span className="sub">{yr}</span></h2>
          <div className="bx-bar" style={{ margin: 0 }}>
            <select className="pill" value={city} onChange={(x) => setCity(x.target.value)} aria-label={T('City', 'المدينة')}><option value="">{T('All cities', 'كل المدن')}</option>{cities.map(([id, n]) => <option key={id} value={id}>{txt(n)}</option>)}</select>
            <input className="pill" value={q} onChange={(x) => setQ(x.target.value)} placeholder={T('Find a branch', 'ابحث عن فرع')} aria-label={T('Find a branch', 'ابحث عن فرع')} />
          </div></div>
        <p className="sub st-key"><i className="k-store" />{T('Store sales', 'مبيعات المتجر')}<i className="k-cars" />{T('Car sales', 'مبيعات السيارات')}<i className="k-other" />{T('Other sales', 'مبيعات أخرى')}<span>{T('Select a branch to see its costs. Head office costs are not shared out.', 'اختر فرعًا لترى تكاليفه. تكاليف المركز الرئيسي غير موزعة.')}</span></p>
        {!shown.length && <p className="empty">{T('No branch matches.', 'لا يوجد فرع مطابق.')}</p>}
        {shown.length > 0 && <div className="st-hd sub" aria-hidden="true"><span>{T('Sales', 'المبيعات')}</span><span>{T('Branch profit', 'ربح الفرع')}</span></div>}
        {shown.map((a) => {
          const t = a.branches.reduce((x, b) => { const v = of(a.region, b.id); return { r: addUp([x.r, v.revenue]), p: addUp([x.p, v.contribution]) }; }, { r: 0, p: 0 }), o = addOps(a.branches.map((b) => b.ops));
          return (
            <div className="st-area" key={a.key}>
              <div className="st-ah"><h3>{txt(a.area)}{txt(a.area) !== txt(a.city) && <small>{txt(a.city)}</small>}</h3><span className="sub">{howMany(a.branches, a.region)}{o.cars ? T(o.cars === 1 ? ' with 1 car' : ` with ${o.cars} cars`, ' و' + ar(o.cars, 'سيارة', 'سيارتان', 'سيارات', 'سيارة')) : ''}</span><span className="num st-at">{m(t.r)}</span><span className={'num st-ap ' + (t.p < 0 ? 'neg' : '')}>{m(t.p)}</span></div>
              {a.branches.map((b) => {
                const v = of(a.region, b.id), k = a.region + '/' + b.id, on = open === k, other = addUp([v.revenue, -v.store, -v.cars]), f = { region: a.region, branch: b.id };
                return (
                  <div className={'st-b' + (on ? ' on' : '') + (b.planned ? ' planned' : '')} key={b.id}>
                    <button type="button" className="st-row" aria-expanded={on} onClick={() => setOpen(on ? '' : k)}>
                      <span className="st-n">{txt(b.name)}{b.planned && <small>{T('planned', 'مخطط')}</small>}</span>
                      <Points ops={b.ops} label={T(`${b.ops?.stores || 0} store, ${b.ops?.cars || 0} cars`, `${b.ops?.stores || 0} متجر و${b.ops?.cars || 0} سيارة`)} />
                      <span className="st-bar" aria-hidden="true"><span style={{ width: Math.max(0, (v.revenue / top) * 100) + '%' }}><i className="k-store" style={{ flexGrow: Math.max(0, v.store) }} /><i className="k-cars" style={{ flexGrow: Math.max(0, v.cars) }} /><i className="k-other" style={{ flexGrow: Math.max(0, other) }} /></span></span>
                      <span className="num st-v"><small>{T('Sales', 'المبيعات')}</small>{m(v.revenue)}</span>
                      <span className={'num st-v ' + (v.contribution < 0 ? 'neg' : 'pos')}><small>{T('Branch profit', 'ربح الفرع')}</small>{m(v.contribution)}</span>
                    </button>
                    {on && <div className="st-in">
                      <dl>
                        {([[T('Store sales', 'مبيعات المتجر'), v.store, null], [T('Car sales', 'مبيعات السيارات'), v.cars, null], [T('Other sales', 'مبيعات أخرى'), other, null], [T('All sales', 'كل المبيعات'), v.revenue, 'revenue'], [T('Cost of sales', 'تكلفة المبيعات'), v.cogs, 'cogs'], [T('People', 'الموظفون'), v.people, null], [T('Rent and other running costs', 'الإيجار ومصاريف التشغيل'), addUp([v.opex, -v.people]), null], [T('All running costs', 'كل مصاريف التشغيل'), v.opex, 'opex'], [T('Branch profit', 'ربح الفرع'), v.contribution, 'ebitda'], [T('Capital spending', 'النفقات الرأسمالية'), v.capex, 'capex']] as Array<[string, number, DrillMeasure | null]>)
                          .map(([l, x, how]) => <div key={l} className={how ? 'st-tt' : ''}><dt>{l}</dt><dd className="num">{how && x ? <Num on={() => see(txt(b.name) + ' · ' + l, how, x, f)}>{m(x)}</Num> : m(x)}</dd></div>)}
                      </dl>
                      {b.ops && <dl>
                        {([[T('Branch managers', 'مديرو الفرع'), b.ops.managers], [T('Drivers', 'السائقون'), b.ops.drivers], [T('Store workers', 'عمال المتجر'), b.ops.workers], [T('On our sponsorship', 'على كفالتنا'), b.ops.own], [T('Outsourced', 'عمالة خارجية'), b.ops.outsourced], [T('Store POS devices', 'أجهزة المتجر'), b.ops.storePos], [T('Car POS devices', 'أجهزة السيارات'), b.ops.carPos], [T('Cylinders a day', 'أسطوانات يوميًا'), b.ops.unitsDay], [T('of them by car', 'منها بالسيارات'), b.ops.carUnitsDay]] as Array<[string, number | undefined]>).map(([l, x]) => <div key={l}><dt>{l}</dt><dd className="num">{x ? Math.round(x).toLocaleString('en-US') : '–'}</dd></div>)}
                      </dl>}
                      {b.units && <Units units={b.units} centre={b.costCentre} branch={txt(b.name)} />}
                    </div>}
                  </div>
                );
              })}
            </div>
          );
        })}
      </section>}
    </div>
  );
}

/** The chain of command, drawn as one supply line running down from the CEO. The owner can correct who reports to whom. */
function Chart({ org, owner, onSaved }: { org: Org; owner: boolean; onSaved: () => void }) {
  const { lang, txt, err } = useI18n();
  const T = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const [edit, setEdit] = useState<OrgNode[] | null>(null), [busy, setBusy] = useState(false), [msg, setMsg] = useState('');
  const nodes = edit || org.nodes, max = Math.max(1, ...nodes.map((n) => n.own + n.outsourced));
  const under = (id: string): Set<string> => { const out = new Set([id]); let more = true; while (more) { more = false; for (const n of nodes) if (out.has(n.parent) && !out.has(n.id)) { out.add(n.id); more = true; } } return out; };
  const team = (id: string) => { const u = under(id); return nodes.filter((n) => u.has(n.id)).reduce((t, n) => t + n.own + n.outsourced, 0); };
  const branch = (parent: string, lv: number): ReactNode => nodes.filter((n) => n.parent === parent).map((n) => {
    const t = team(n.id), kids = nodes.some((x) => x.parent === n.id);
    return <li key={n.id} className={lv === 0 ? 'top' : ''}>
      <div className="st-line">
        <span className="st-node">
          {edit ? <input value={txt(n.title)} aria-label={T('Position', 'المنصب')} onChange={(x) => setEdit(nodes.map((y) => (y.id === n.id ? { ...y, title: { ...y.title, [lang === 'ar' ? 'ar' : 'en']: x.target.value } } : y)))} /> : <b>{txt(n.title)}</b>}
          {edit && n.parent && <label>{T('reports to', 'يتبع')} <select value={n.parent} onChange={(x) => setEdit(nodes.map((y) => (y.id === n.id ? { ...y, parent: x.target.value } : y)))}>{nodes.filter((y) => !under(n.id).has(y.id)).map((y) => <option key={y.id} value={y.id}>{txt(y.title)}</option>)}</select></label>}
        </span>
        <span className="st-hc" aria-hidden="true"><i className="k-store" style={{ width: (n.own / max) * 100 + '%' }} /><i className="k-cars" style={{ width: (n.outsourced / max) * 100 + '%' }} /></span>
        <span className="num st-c">{n.own + n.outsourced}</span>
        <span className="num st-c st-t">{t > n.own + n.outsourced ? t : ''}</span>
      </div>
      {kids && <ul>{branch(n.id, lv + 1)}</ul>}
    </li>;
  });
  async function save() {
    setBusy(true); setMsg('');
    try { await api('PUT', '/api/budget/structure', { ...org, nodes }); setEdit(null); onSaved(); }
    catch (x) { setMsg(err(x instanceof ApiError ? x.code : 'network')); } finally { setBusy(false); }
  }
  return (
    <section className="card" style={{ marginTop: 20 }}>
      <div className="guide-head"><h2>{T('Who runs the company', 'من يدير الشركة')}</h2>
        {owner && <div className="actions" style={{ margin: 0 }}>{edit ? <><button type="button" className="btn" disabled={busy} onClick={save}>{T('Save the structure', 'حفظ الهيكل')}</button><button type="button" className="link" onClick={() => { setEdit(null); setMsg(''); }}>{T('Cancel', 'إلغاء')}</button></> : <button type="button" className="btn ghost" onClick={() => setEdit(org.nodes)}>{T('Correct it', 'تصحيح الهيكل')}</button>}</div>}</div>
      <p className="sub st-key"><i className="k-store" />{T('On our sponsorship', 'على كفالتنا')}<i className="k-cars" />{T('Outsourced', 'عمالة خارجية')}</p>
      <p className="sub">{lang === 'en' && org.note ? org.note : T('Reporting lines may be a draft. Please confirm or correct them.', 'قد تكون خطوط التبعية مسودة. يرجى تأكيدها أو تصحيحها.')}</p>
      <div className="st-line st-cols sub" aria-hidden="true"><span /><span /><span className="st-c">{T('People', 'العدد')}</span><span className="st-c">{T('With team', 'مع الفريق')}</span></div>
      {msg && <p className="msg err">{msg}</p>}
      <ul className="st-org">{branch('', 0)}</ul>
    </section>
  );
}
