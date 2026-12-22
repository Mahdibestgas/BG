// Who does what to finish the budget round: each department prepares, the chosen people review and sign, the owner
// approves. The same tasks show on each department's own page, so nobody has to look in two places.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Txt } from '@cf13/budget';
import { api, ApiError } from '../api';
import { useSession } from '../App';
import { date } from '../format';
import { useI18n } from '../i18n';
import { Loading } from '../ui/Loading';
import { useBudgetMeta, type Meta } from './Budget';

export interface Task { id: string; kind: 'prepare' | 'review' | 'task'; department: string | null; title: string; note: string; dueDate: string | null; status: 'open' | 'doing' | 'done'; outcome: 'ok' | 'changes' | null; reply: string; assigneeId: string | null; assignee: string | null; by: string | null; createdAt: string; doneAt: string | null; doneBy: string | null; mine: boolean; canAct: boolean }
interface Person { id: string; name: string; role: string; department: string | null }
interface Data { cycle: { id: string; name: string; status: string; deadline: string | null }; tasks: Task[]; people: Person[]; canAssign: boolean; mailReady: boolean }
type Dept = { department: string; name: Txt; status: string };

const today = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
const useT = () => { const { lang } = useI18n(); return useCallback((en: string, ar: string) => (lang === 'ar' ? ar : en), [lang]); };
/** Tell the menu that the number of open tasks may have changed. */
const changed = () => window.dispatchEvent(new Event('cf13:tasks'));

const ERR: Record<string, [string, string]> = {
  not_submitted_yet: ['The department has not submitted its budget yet.', 'لم تسلّم الإدارة ميزانيتها بعد.'],
  only_reviewer_signs: ['Only the named reviewer can sign this review.', 'المراجع المحدد وحده يوقّع هذه المراجعة.'],
  comment_required: ['Say what should change.', 'اكتب ما الذي يجب تغييره.'],
  reviewer_required: ['Choose who reviews.', 'اختر من يراجع.'],
  task_exists: ['This person already has that task.', 'لدى هذا الشخص المهمة نفسها.'],
  assignee_other_department: ['A department head can only be given work of their own department, and cannot review.', 'يمكن تكليف مدير الإدارة بعمل إدارته فقط، ولا يمكنه المراجعة.'],
  review_before_submit: ['The review date must come after the submission date.', 'يجب أن يكون موعد المراجعة بعد موعد التسليم.'],
  invalid_assignee: ['Choose a person or a department.', 'اختر شخصًا أو إدارة.'], invalid_department: ['Choose a department.', 'اختر الإدارة.'],
  cycle_closed: ['The budget round is closed.', 'دورة الميزانية مغلقة.']
};
function useFail() { const { lang, err } = useI18n(); return useCallback((e: unknown) => { const c = e instanceof ApiError ? e.code : 'network', x = ERR[c.split(':')[0]]; return x ? x[lang === 'ar' ? 1 : 0] : err(c); }, [lang, err]); }

function title(t: Task, dept: string, T: (en: string, ar: string) => string) {
  if (t.title) return t.title;
  return t.kind === 'prepare' ? T(`Prepare the ${dept} budget`, `إعداد ميزانية ${dept}`) : T(`Review the ${dept} budget`, `مراجعة ميزانية ${dept}`);
}
function Due({ t }: { t: Pick<Task, 'dueDate' | 'status'> }) {
  const { lang } = useI18n(), T = useT();
  if (!t.dueDate) return <span className="sub">{T('no date', 'بلا موعد')}</span>;
  const late = t.status !== 'done' && t.dueDate < today();
  return <span className={late ? 'tk-late' : 'sub'}>{late ? T('overdue, ', 'متأخرة، ') : T('by ', 'بحلول ')}{date(t.dueDate, lang)}</span>;
}
function State({ t }: { t: Task }) {
  const T = useT();
  if (t.status === 'done') return <span className={'pill ' + (t.outcome === 'changes' ? 'bad' : 'ok')}>{t.kind === 'review' ? (t.outcome === 'ok' ? T('Signed off', 'وُقّعت') : t.outcome === 'changes' ? T('Changes asked', 'طُلب تعديل') : T('Closed', 'أُغلقت')) : T('Done', 'منجزة')}</span>;
  return <span className={'pill' + (t.status === 'doing' ? ' wait' : '')}>{t.status === 'doing' ? T('In progress', 'قيد العمل') : T('Not started', 'لم تبدأ')}</span>;
}

/** One task with what its person can do next. */
function TaskCard({ t, dept, cycleId, deptStatus, canAssign, people, onChange }: { t: Task; dept: string; cycleId: string; deptStatus?: string; canAssign: boolean; people: Person[]; onChange: () => void }) {
  const T = useT(), fail = useFail(), { lang } = useI18n();
  const [reply, setReply] = useState(''), [busy, setBusy] = useState(false), [msg, setMsg] = useState(''), [edit, setEdit] = useState(false);
  const act = async (body: object) => { setBusy(true); setMsg(''); try { await api('PATCH', '/api/budget/tasks/' + t.id, body); setReply(''); setEdit(false); changed(); onChange(); } catch (e) { setMsg(fail(e)); } finally { setBusy(false); } };
  const waiting = t.kind === 'review' && deptStatus !== undefined && deptStatus !== 'submitted' && t.status !== 'done';
  const active = t.status !== 'done';
  return (
    <li className={'tk' + (t.status === 'done' ? ' done' : '')}>
      <div className="tk-h"><b>{title(t, dept, T)}</b><State t={t} /></div>
      <p className="sub">{t.assignee || (t.department ? T(`Head of ${dept}`, `مدير ${dept}`) : T('Nobody yet', 'لا أحد بعد'))} · <Due t={t} />{t.by && !t.mine ? ' · ' + T('asked by ', 'بطلب من ') + t.by : ''}{t.doneAt ? ' · ' + (t.doneBy || '') + ' ' + date(String(t.doneAt).slice(0, 10), lang) : ''}</p>
      {t.note && <p className="tk-note">{t.note}</p>}
      {t.reply && <p className="tk-note">{T('Answer: ', 'الرد: ')}{t.reply}</p>}
      {waiting && t.mine && <p className="sub">{T('You can sign once the department submits its budget.', 'يمكنك التوقيع بعد أن تسلّم الإدارة ميزانيتها.')}</p>}
      {active && t.mine && t.kind === 'review' && !waiting && <textarea rows={2} maxLength={1000} value={reply} onChange={(e) => setReply(e.target.value)} placeholder={T('Your comment. Needed when you ask for changes.', 'ملاحظتك. مطلوبة عند طلب التعديل.')} aria-label={T('Your comment', 'ملاحظتك')} />}
      <div className="actions tk-a">
        {t.department && t.kind !== 'task' && <Link className={'btn' + (active && t.mine && t.kind === 'prepare' ? '' : ' ghost')} to={`/budget/${cycleId}/${t.department}`}>{t.kind === 'prepare' ? T('Open the budget', 'فتح الميزانية') : T('Read the budget', 'قراءة الميزانية')}</Link>}
        {active && t.mine && t.kind === 'review' && !waiting && <><button type="button" className="btn" disabled={busy} onClick={() => act({ status: 'done', outcome: 'ok', reply })}>{T('Sign off', 'توقيع بالموافقة')}</button><button type="button" className="btn ghost" disabled={busy} onClick={() => act({ status: 'done', outcome: 'changes', reply })}>{T('Ask for changes', 'طلب تعديل')}</button></>}
        {active && t.mine && t.status === 'open' && t.kind !== 'review' && <button type="button" className="btn ghost" disabled={busy} onClick={() => act({ status: 'doing' })}>{T('Start', 'ابدأ')}</button>}
        {active && t.canAct && t.kind === 'task' && <button type="button" className="btn" disabled={busy} onClick={() => act({ status: 'done' })}>{T('Mark done', 'تمت')}</button>}
        {t.status === 'done' && t.canAct && t.kind === 'task' && <button type="button" className="link" disabled={busy} onClick={() => act({ status: 'open' })}>{T('Reopen', 'إعادة فتح')}</button>}
        {canAssign && active && <button type="button" className="link" onClick={() => setEdit(!edit)}>{edit ? T('Close', 'إغلاق') : T('Edit task', 'تعديل المهمة')}</button>}
        {msg && <span className="msg err">{msg}</span>}
      </div>
      {edit && <EditTask t={t} people={people} busy={busy} onSave={act} />}
    </li>
  );
}
function EditTask({ t, people, busy, onSave }: { t: Task; people: Person[]; busy: boolean; onSave: (b: object) => void }) {
  const T = useT();
  const [who, setWho] = useState(t.assigneeId || ''), [due, setDue] = useState(t.dueDate || ''), [sure, setSure] = useState(false);
  const ok = people.filter((p) => (p.role !== 'contributor' ? true : t.kind !== 'review' && (!t.department || p.department === t.department)));
  return (
    <div className="bgt-form tk-e">
      <label className="field"><span>{T('Person', 'الشخص')}</span><select value={who} onChange={(e) => setWho(e.target.value)}>{t.kind !== 'review' && t.department && <option value="">{T('Whoever heads the department', 'من يرأس الإدارة')}</option>}{ok.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label className="field"><span>{T('Due date', 'الموعد')}</span><input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>
      <div className="actions"><button type="button" className="btn" disabled={busy} onClick={() => onSave({ assigneeId: who || null, dueDate: due || null })}>{T('Save changes', 'حفظ التغييرات')}</button>
        {sure ? <button type="button" className="btn ghost" disabled={busy} onClick={() => onSave({ status: 'cancelled' })}>{T('Yes, remove it', 'نعم، احذفها')}</button> : <button type="button" className="link danger" onClick={() => setSure(true)}>{T('Remove task', 'حذف المهمة')}</button>}</div>
    </div>
  );
}

/** Hand out the whole round: one date to submit, one to review, and who reviews. */
function HandOut({ d, cycleId, left, onDone }: { d: Data; cycleId: string; left: number; onDone: (n: number) => void }) {
  const T = useT(), fail = useFail(), s = useSession();
  const able = d.people.filter((p) => p.role === 'owner' || p.role === 'finance');
  const [prepareBy, setP] = useState(d.cycle.deadline || ''), [reviewBy, setR] = useState(''), [who, setWho] = useState<string[]>(able.some((p) => p.role === 'finance') ? able.filter((p) => p.role === 'finance').map((p) => p.id) : able.map((p) => p.id).slice(0, 1)), [busy, setBusy] = useState(false), [msg, setMsg] = useState('');
  async function go() { setBusy(true); setMsg(''); try { const r = await api<{ made: number }>('POST', '/api/budget/tasks/setup', { cycle: cycleId, prepareBy: prepareBy || null, reviewBy: reviewBy || null, reviewers: who }); changed(); onDone(r.made); } catch (e) { setMsg(fail(e)); } finally { setBusy(false); } }
  return (
    <section className="card tk-out">
      <h2>{T('Hand out the round', 'توزيع مهام الدورة')}</h2>
      <p className="sub">{T(`Gives ${left} ${left === 1 ? 'department' : 'departments'} the task of preparing its budget, and the people you pick the task of reviewing it. Work already handed out stays as it is.`, `يكلّف ${left} من الإدارات بإعداد ميزانيتها، ومن تختارهم بمراجعتها. والمهام الموزعة سابقًا تبقى كما هي.`)}</p>
      <div className="bgt-form">
        <label className="field"><span>{T('Departments submit by', 'تسليم الإدارات بحلول')}</span><input type="date" value={prepareBy} onChange={(e) => setP(e.target.value)} /></label>
        <label className="field"><span>{T('Reviews signed by', 'توقيع المراجعات بحلول')}</span><input type="date" value={reviewBy} min={prepareBy || undefined} onChange={(e) => setR(e.target.value)} /></label>
      </div>
      <fieldset className="tk-who"><legend>{T('Reviewers', 'المراجعون')}</legend>{able.map((p) => <label className="check" key={p.id}><input type="checkbox" checked={who.includes(p.id)} onChange={(e) => setWho(e.target.checked ? [...who, p.id] : who.filter((x) => x !== p.id))} /> {p.name} <span className="sub">{p.role === 'owner' ? T('owner', 'المالك') : T('finance', 'المالية')}</span></label>)}</fieldset>
      {able.length < 2 && <p className="sub">{T('Only people with the finance or owner role can review. ', 'يراجع فقط من له دور المالية أو المالك. ')}{s.me.role === 'owner' && <Link className="link" to="/people">{T('Invite one', 'ادعُ شخصًا')}</Link>}</p>}
      <div className="actions"><button type="button" className="btn" disabled={busy} onClick={go}>{busy ? T('Handing out…', 'جارٍ التوزيع…') : T('Hand out tasks', 'توزيع المهام')}</button>{msg && <span className="msg err">{msg}</span>}</div>
    </section>
  );
}

function NewTask({ d, cycleId, meta, start, onDone, onClose }: { d: Data; cycleId: string; meta: Meta; start: { title: string; department: string; kind?: string }; onDone: () => void; onClose: () => void }) {
  const T = useT(), fail = useFail(), { txt } = useI18n();
  const [f, setF] = useState({ kind: start.kind || 'task', title: start.title, department: start.department, assigneeId: '', dueDate: '', note: '' }), [busy, setBusy] = useState(false), [msg, setMsg] = useState('');
  const who = d.people.filter((p) => (p.role !== 'contributor' ? true : f.kind !== 'review' && (!f.department || p.department === f.department)));
  async function send() { setBusy(true); setMsg(''); try { await api('POST', '/api/budget/tasks', { cycle: cycleId, ...f, department: f.department || null, assigneeId: f.assigneeId || null, dueDate: f.dueDate || null }); changed(); onDone(); } catch (e) { setMsg(fail(e)); } finally { setBusy(false); } }
  return (
    <section className="card tk-new">
      <h2>{T('New task', 'مهمة جديدة')}</h2>
      <div className="seg" role="group" aria-label={T('Kind of task', 'نوع المهمة')}>{([['task', T('Something to do', 'عمل مطلوب')], ['review', T('Review a budget', 'مراجعة ميزانية')], ['prepare', T('Prepare a budget', 'إعداد ميزانية')]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={f.kind === k} onClick={() => setF({ ...f, kind: k, assigneeId: '' })}>{l}</button>)}</div>
      {f.kind === 'task' && <label className="field"><span>{T('What needs doing', 'ما المطلوب')}</span><input value={f.title} maxLength={140} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder={T('For example: get two quotes for the new trucks', 'مثال: إحضار عرضي سعر للشاحنات الجديدة')} /></label>}
      <div className="bgt-form">
        <label className="field"><span>{T('Department', 'الإدارة')}</span><select value={f.department} onChange={(e) => setF({ ...f, department: e.target.value, assigneeId: '' })}><option value="">{f.kind === 'task' ? T('Whole company', 'الشركة كاملة') : T('Choose', 'اختر')}</option>{meta.pack.allDepartments.map((x) => <option key={x.id} value={x.id}>{txt(x.name)}</option>)}</select></label>
        <label className="field"><span>{T('Person', 'الشخص')}</span><select value={f.assigneeId} onChange={(e) => setF({ ...f, assigneeId: e.target.value })}><option value="">{f.kind !== 'review' && f.department ? T('Whoever heads the department', 'من يرأس الإدارة') : T('Choose', 'اختر')}</option>{who.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label className="field"><span>{T('Due date', 'الموعد')}</span><input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></label>
      </div>
      <label className="field"><span>{T('Details (optional)', 'التفاصيل (اختياري)')}</span><textarea rows={3} maxLength={1000} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
      <div className="actions"><button type="button" className="btn" disabled={busy} onClick={send}>{T('Assign task', 'إسناد المهمة')}</button><button type="button" className="btn ghost" onClick={onClose}>{T('Cancel', 'إلغاء')}</button>{msg && <span className="msg err">{msg}</span>}</div>
    </section>
  );
}

export function Tasks() {
  const s = useSession(), T = useT(), fail = useFail(), { txt, lang } = useI18n(), [sp, setSp] = useSearchParams();
  const { meta } = useBudgetMeta();
  const [pick, setPick] = useState(''), [d, setD] = useState<Data | null>(null), [depts, setDepts] = useState<Dept[]>([]), [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null), [show, setShow] = useState<'open' | 'done'>('open');
  const cycleId = pick || meta?.cycles.find((c) => c.status === 'open')?.id || meta?.cycles[0]?.id || '', boss = s.me.role === 'owner' || s.me.role === 'finance';
  const adding = sp.get('new') === '1';
  const load = useCallback(async () => {
    if (!cycleId) return;
    try {
      const [a, b] = await Promise.all([api<Data>('GET', '/api/budget/tasks?cycle=' + cycleId), boss ? api<{ departments: Dept[] }>('GET', `/api/budget/cycles/${cycleId}/status`) : Promise.resolve({ departments: [] as Dept[] })]);
      setD(a); setDepts(b.departments);
    } catch (e) { setMsg({ ok: false, t: fail(e) }); }
  }, [cycleId, boss, fail]);
  useEffect(() => { load(); }, [load]);
  const name = useCallback((id: string | null) => (id ? txt(meta?.pack.allDepartments.find((x) => x.id === id)?.name) || id : ''), [meta, txt]);
  const g = useMemo(() => { const all = d?.tasks || []; return { mine: all.filter((t) => t.mine && t.status !== 'done'), other: all.filter((t) => t.kind === 'task' && !t.mine && t.status !== 'done'), rest: all.filter((t) => !t.mine && t.status !== 'done'), done: all.filter((t) => t.status === 'done') }; }, [d]);
  if (!meta) return <Loading />;
  if (!meta.cycles.length) return <p className="empty">{T('No budget round yet. Tasks belong to a round.', 'لا توجد دورة ميزانية بعد. ترتبط المهام بدورة.')}</p>;
  if (!d) return msg ? <p className="msg err">{msg.t}</p> : <Loading />;
  const st = (id: string | null) => depts.find((x) => x.department === id)?.status;
  const card = (t: Task) => <TaskCard key={t.id} t={t} dept={name(t.department)} cycleId={cycleId} deptStatus={st(t.department)} canAssign={d.canAssign} people={d.people} onChange={load} />;
  const left = depts.filter((x) => x.status !== 'approved' && x.status !== 'submitted' && !d.tasks.some((t) => t.kind === 'prepare' && t.department === x.department)).length;
  const approved = depts.filter((x) => x.status === 'approved').length;
  const cell = (list: Task[]) => (list.length ? <ul className="tk-c">{list.map((t) => <li key={t.id}><span>{t.assignee || T('Head of department', 'مدير الإدارة')}</span><State t={t} />{t.status !== 'done' && <Due t={t} />}</li>)}</ul> : <span className="sub">{T('Not assigned', 'غير مسندة')}</span>);
  const next = (x: Dept) => {
    const rv = d.tasks.filter((t) => t.kind === 'review' && t.department === x.department), signed = rv.filter((t) => t.outcome === 'ok').length;
    if (x.status === 'approved') return <span className="pill ok">{T('Approved', 'معتمدة')}</span>;
    if (x.status !== 'submitted') return <span className="sub">{x.status === 'returned' ? T('Being corrected', 'قيد التصحيح') : T('Waiting for the budget', 'بانتظار الميزانية')}</span>;
    const ready = rv.length > 0 && signed === rv.length;
    return <Link className={'btn' + (ready ? '' : ' ghost')} to={`/budget/${cycleId}/${x.department}`}>{ready && s.me.role === 'owner' ? T('Open to approve', 'افتح للاعتماد') : T(`${signed} of ${rv.length} signed`, `وُقّع ${signed} من ${rv.length}`)}</Link>;
  };
  return (
    <div className="bgt tks">
      <div className="head"><div><h1>{T('Tasks and reviews', 'المهام والمراجعات')}</h1><p className="sub">{d.cycle.name}{boss ? ' · ' + T(`${approved} of ${depts.length} departments approved`, `اعتُمدت ${approved} من ${depts.length} إدارات`) : ''}{d.cycle.deadline ? ' · ' + T('submit by ', 'التسليم بحلول ') + date(d.cycle.deadline, lang) : ''}</p></div>
        <div className="pills">{meta.cycles.length > 1 && <select className="pill" value={cycleId} onChange={(e) => setPick(e.target.value)} aria-label={T('Budget round', 'دورة الميزانية')}>{meta.cycles.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
          {d.canAssign && d.cycle.status === 'open' && !adding && <button type="button" className="btn" onClick={() => setSp({ new: '1' })}>{T('New task', 'مهمة جديدة')}</button>}</div></div>
      {msg && <p className={'msg ' + (msg.ok ? 'ok' : 'err')} role="status">{msg.t}</p>}
      {adding && d.canAssign && <NewTask key={sp.toString()} d={d} cycleId={cycleId} meta={meta} start={{ title: (sp.get('title') || '').slice(0, 140), department: sp.get('dept') || '', kind: sp.get('kind') || undefined }} onClose={() => setSp({})} onDone={() => { setSp({}); setMsg({ ok: true, t: T('Task assigned.', 'أُسندت المهمة.') }); load(); }} />}
      {d.canAssign && d.cycle.status === 'open' && left > 0 && !adding && <HandOut key={cycleId} d={d} cycleId={cycleId} left={left} onDone={(n) => { setMsg({ ok: true, t: T(`${n} tasks handed out.`, `وُزّعت ${n} مهمة.`) + (d.mailReady ? '' : ' ' + T('Email is not connected, so tell people to open Tasks.', 'البريد غير متصل، فأخبر الأشخاص بفتح صفحة المهام.')) }); load(); }} />}

      <section className="tk-sec"><h2>{T('Yours', 'مهامك')}{g.mine.length > 0 && <span className="cnt">{g.mine.length}</span>}</h2>
        {g.mine.length ? <ul className="tk-l">{g.mine.map(card)}</ul> : <p className="empty">{T('Nothing is waiting for you in this round.', 'لا شيء بانتظارك في هذه الدورة.')}</p>}</section>

      {boss && depts.length > 0 && d.tasks.length > 0 && <section className="card tk-board"><h2>{T('Where each department stands', 'وضع كل إدارة')}</h2>
        <div className="khz-scroll"><table className="tbl"><thead><tr><th>{T('Department', 'الإدارة')}</th><th>{T('Prepares', 'الإعداد')}</th><th>{T('Reviews', 'المراجعة')}</th><th>{T('Approval', 'الاعتماد')}</th></tr></thead>
          <tbody>{depts.map((x) => <tr key={x.department}><td><Link className="link" to={`/budget/${cycleId}/${x.department}`}>{txt(x.name)}</Link></td><td>{cell(d.tasks.filter((t) => t.kind === 'prepare' && t.department === x.department))}</td><td>{cell(d.tasks.filter((t) => t.kind === 'review' && t.department === x.department))}</td><td>{next(x)}</td></tr>)}</tbody></table></div></section>}

      {(g.rest.length > 0 || g.done.length > 0) && <section className="tk-sec"><div className="tk-tabs"><h2>{boss ? T('Everyone else', 'مهام الآخرين') : T('About your department', 'بخصوص إدارتك')}</h2><div className="seg" role="group" aria-label={T('Show', 'عرض')}><button type="button" aria-pressed={show === 'open'} onClick={() => setShow('open')}>{T(`Open ${g.rest.length}`, `مفتوحة ${g.rest.length}`)}</button><button type="button" aria-pressed={show === 'done'} onClick={() => setShow('done')}>{T(`Finished ${g.done.length}`, `منجزة ${g.done.length}`)}</button></div></div>
        <ul className="tk-l">{(show === 'open' ? g.rest : g.done).map(card)}</ul></section>}
    </div>
  );
}

/** On a department's own page: who prepares it, who reviews it, and the signature, next to the budget itself. */
export function DeptTasks({ cycleId, dept, deptName, status, onChange }: { cycleId: string; dept: string; deptName: string; status: string; onChange?: () => void }) {
  const T = useT(), [d, setD] = useState<Data | null>(null);
  const load = useCallback(() => { api<Data>('GET', '/api/budget/tasks?cycle=' + cycleId).then(setD).catch(() => setD(null)); }, [cycleId]);
  useEffect(() => { load(); }, [load, status]);
  const mine = (d?.tasks || []).filter((t) => t.department === dept);
  if (!d || (!mine.length && !d.canAssign)) return null;
  return (
    <section className="card tk-dept"><div className="guide-head"><h2>{T('Tasks and reviews', 'المهام والمراجعات')}</h2>{d.canAssign && d.cycle.status === 'open' && <Link className="btn ghost" to={`/tasks?new=1&kind=review&dept=${dept}`}>{T('Assign a reviewer or task', 'إسناد مراجع أو مهمة')}</Link>}</div>
      {mine.length ? <ul className="tk-l">{mine.map((t) => <TaskCard key={t.id} t={t} dept={deptName} cycleId={cycleId} deptStatus={status} canAssign={d.canAssign} people={d.people} onChange={() => { load(); onChange?.(); }} />)}</ul> : <p className="sub">{T('Nobody has been asked to prepare or review this budget yet.', 'لم يُكلَّف أحد بإعداد هذه الميزانية أو مراجعتها بعد.')}</p>}</section>
  );
}
