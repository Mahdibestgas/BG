import { useState } from 'react';
import type { Txt } from '@cf13/budget';
import { api, ApiError } from '../api';
import { acc } from '../format';
import { useI18n } from '../i18n';

interface Preview {
  source: string; newCities: number; newBranches: number;
  plan: Array<{ department: string; lines: number; positions: number; now: string; nowLines: number; action: 'fill' | 'replace' | 'keep' | 'locked' }>;
  years: Array<{ year: string; revenue: number; planRevenue: number; ebitda: number; planEbitda: number; capex: number; planCapex: number }>;
}
/** The owner loads a budget file prepared from the business plan: first a preview, and only then the drafts. */
export function FirstBudgetLoader({ cycle, departments, onDone }: { cycle: { id: string; name: string }; departments: Array<{ id: string; name: Txt }>; onDone: (t: string) => void }) {
  const { lang, txt, err } = useI18n();
  const T = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const [file, setFile] = useState<unknown>(null), [p, setP] = useState<Preview | null>(null), [rep, setRep] = useState<string[]>([]), [busy, setBusy] = useState(false), [msg, setMsg] = useState('');
  const say = (e: unknown) => { const c = e instanceof ApiError ? e.code : 'network'; return c === 'not_a_budget_file' ? T('That file is not a Khitta budget file.', 'هذا الملف ليس ملف ميزانية خِطّة.') : c === 'months_not_covered' ? T('The file does not cover the months of this round. Choose a round that starts in 2027.', 'الملف لا يغطي أشهر هذه الدورة. اختر دورة تبدأ في 2027.') : err(c); };
  async function look(f: unknown, replace: string[]) {
    setBusy(true); setMsg('');
    try { setP(await api<Preview>('POST', `/api/budget/cycles/${cycle.id}/first-budget`, { file: f, preview: true, replace })); setFile(f); setRep(replace); }
    catch (e) { setMsg(say(e)); setP(null); } finally { setBusy(false); }
  }
  async function pick(f: File | undefined) {
    if (!f) return;
    let j: unknown; try { j = JSON.parse(await f.text()); } catch { setMsg(T('That file is not a Khitta budget file.', 'هذا الملف ليس ملف ميزانية خِطّة.')); return; }
    await look(j, []);
  }
  async function load() {
    setBusy(true); setMsg('');
    try { await api('POST', `/api/budget/cycles/${cycle.id}/first-budget`, { file, replace: rep }); setP(null); setFile(null); onDone(T('The budget is loaded as drafts. Open each department to review it, or see it all in the explorer and in Company structure.', 'تم تحميل الميزانية كمسودات. افتح كل إدارة لمراجعتها، أو شاهدها كاملة في المستكشف وفي هيكل الشركة.')); }
    catch (e) { setMsg(say(e)); } finally { setBusy(false); }
  }
  const name = (id: string) => txt(departments.find((d) => d.id === id)?.name) || id;
  const will = p ? p.plan.filter((x) => x.action === 'fill' || x.action === 'replace').length : 0;
  return (
    <section className="card" style={{ marginTop: 20 }}>
      <h2>{T('Load a budget file', 'تحميل ملف ميزانية')}</h2>
      <p className="sub">{T('A file prepared from the business plan: branches, targets, structure and a draft for each department. You see a preview first; nothing is submitted or approved.', 'ملف معدّ من خطة العمل: الفروع والمستهدفات والهيكل ومسودة لكل إدارة. تظهر لك معاينة أولًا، ولا يُسلّم أو يُعتمد شيء.')}</p>
      <div className="actions">
        <label className={'btn' + (p ? ' ghost' : '')} style={{ cursor: busy ? 'wait' : 'pointer' }}>{busy && !p ? T('Reading…', 'جارٍ القراءة…') : p ? T('Choose another file', 'اختيار ملف آخر') : T('Choose the budget file', 'اختيار ملف الميزانية')}
          <input type="file" accept=".json,application/json" hidden disabled={busy} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} /></label>
        {msg && <span className="msg err" role="alert">{msg}</span>}
      </div>
      {p && <>
        <h3 className="an-h3">{T('What the file holds', 'ما يحتويه الملف')}</h3>
        <p className="sub">{p.source}. {T(`Adds ${p.newBranches} branches and ${p.newCities} cities or groups to ${cycle.name}.`, `يضيف ${p.newBranches} فرعًا و${p.newCities} مدن أو مجموعات إلى ${cycle.name}.`)}</p>
        <div className="khz-scroll"><table className="tbl"><thead><tr><th>{T('Year', 'السنة')}</th><th className="n">{T('Revenue', 'الإيرادات')}</th><th className="n">{T('in the plan', 'في الخطة')}</th><th className="n">EBITDA</th><th className="n">{T('in the plan', 'في الخطة')}</th><th className="n">{T('Capital spending', 'النفقات الرأسمالية')}</th><th className="n">{T('in the plan', 'في الخطة')}</th></tr></thead>
          <tbody>{p.years.map((y) => <tr key={y.year}><td><b>{y.year}</b></td>{([[y.revenue, y.planRevenue], [y.ebitda, y.planEbitda], [y.capex, y.planCapex]] as const).map(([a, b], i) => <FragmentPair key={i} a={a} b={b} />)}</tr>)}</tbody></table></div>
        <div className="khz-scroll" style={{ marginTop: 14 }}><table className="tbl"><thead><tr><th>{T('Department', 'الإدارة')}</th><th className="n">{T('Lines in the file', 'السطور في الملف')}</th><th className="n">{T('Employees', 'الموظفون')}</th><th>{T('What happens', 'ما سيحدث')}</th></tr></thead>
          <tbody>{p.plan.map((x) => <tr key={x.department}><td>{name(x.department)}</td><td className="n num">{x.lines}</td><td className="n num">{x.positions || '–'}</td><td>
            {x.action === 'fill' ? T('Filled as a draft', 'تُعبّأ كمسودة') : x.action === 'locked' ? <span className="warn-t">{T('Left alone: submitted or approved', 'تُترك: مُسلّمة أو معتمدة')}</span>
              : <label className="st-rep"><input type="checkbox" checked={rep.includes(x.department)} disabled={busy} onChange={(e) => look(file, e.target.checked ? [...rep, x.department] : rep.filter((y) => y !== x.department))} /> {T(`Replace the ${x.nowLines} lines already entered`, `استبدال ${x.nowLines} سطرًا مُدخلًا`)}</label>}</td></tr>)}</tbody></table></div>
        <div className="actions"><button type="button" className="btn" disabled={busy} onClick={load}>{busy ? T('Loading…', 'جارٍ التحميل…') : !will ? T('Update branches and structure only', 'تحديث الفروع والهيكل فقط') : T(`Load into ${will} departments`, `تحميل إلى ${will} إدارات`)}</button><button type="button" className="link" onClick={() => { setP(null); setFile(null); setMsg(''); }}>{T('Cancel', 'إلغاء')}</button></div>
      </>}
    </section>
  );
}
function FragmentPair({ a, b }: { a: number; b: number }) { return <><td className="n num"><b>{acc(a)}</b></td><td className={'n num ' + (Math.abs(a - b) > Math.max(1, Math.abs(b) * 0.001) ? 'warn-t' : 'sub')}>{acc(b)}</td></>; }
