import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { addr, choices, colName, editable, formatValue, openCalc, openWorkbook, parseAddr, patch, typed, type Calc, type Cell, type Edit, type SheetData, type Workbook } from '@cf13/workbook';
import { api, ApiError } from '../api';
import { useI18n } from '../i18n';

interface Version { id: string; name: string; version: number; sha256: string; size: number; sheets: number; note: string | null; uploadedAt: string; by: string }
type Msg = { ok: boolean; t: string } | null;
type Value = Edit['v'];
/** Changes not saved yet, by version, so that leaving the page for a moment does not lose them. */
const drafts = new Map<string, Edit[]>();
const NUM = 44, HEAD = 22;
const kb = (n: number) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB');

async function bytesOf(id: string, save = false): Promise<Uint8Array> {
  let r: Response;
  try { r = await fetch(`/api/workbooks/${id}/file${save ? '?save=1' : ''}`, { credentials: 'same-origin' }); } catch { throw new ApiError('network', 0); }
  if (!r.ok) { const b = await r.json().catch(() => ({})); if (r.status === 401) window.dispatchEvent(new Event('cf13:signed-out')); throw new ApiError(b.error || 'server_error', r.status); }
  return new Uint8Array(await r.arrayBuffer());
}

/** A value in its cell's own format; a zero that the format draws as a dash is written out. */
const show = (v: Value | null, code: string) => { const t = v === null ? '' : formatValue(v, code).text.trim(); return v === 0 && !/\d/.test(t) ? editable(0, code) : t; };
/** The words that name a cell: the nearest text to its left on the same row. */
function labelOf(d: SheetData, r: number, c: number): string {
  const row = d.cells.get(r); for (let x = c - 1; x >= 0; x--) { const v = row?.get(x)?.v; if (typeof v === 'string' && v.trim().length > 1) return v.trim(); } return addr(r, c);
}
function saveAs(b: Uint8Array, name: string) {
  const u = URL.createObjectURL(new Blob([b as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })), a = document.createElement('a');
  a.href = u; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10000);
}

/** The company's own Excel workbook inside the app: every sheet a screen, its inputs open to change, and the same template back out. */
export function WorkbookScreen() {
  const { n } = useParams(), nav = useNavigate(), { lang, err } = useI18n();
  const T = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const [list, setList] = useState<Version[] | null>(null), [pick, setPick] = useState(''), [wb, setWb] = useState<Workbook | null>(null);
  const [busy, setBusy] = useState(''), [msg, setMsg] = useState<Msg>(null), [find, setFind] = useState(''), [go, setGo] = useState<{ r: number; c: number; k: number } | null>(null);
  const [calc, setCalc] = useState<Calc | null>(null), [, setRev] = useState(0), raw = useRef<Uint8Array | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const cur = list?.find((v) => v.id === pick) || list?.[0] || null;
  const why = (x: unknown) => {
    const c = x instanceof ApiError ? x.code : 'network';
    return c === 'not_xlsx' ? T('This is not an Excel workbook (.xlsx).', 'هذا ليس ملف Excel ‏(.xlsx).') : c === 'has_macros' ? T('The file contains macros. Save it as .xlsx and try again.', 'يحتوي الملف على وحدات ماكرو. احفظه بصيغة .xlsx ثم أعد المحاولة.')
      : c === 'too_large' || c === 'too_big_inside' ? T('The file is too large (8 MB at most).', 'الملف كبير جدًا (8 ميجابايت كحد أقصى).') : c === 'same_file' ? T('This is the same file as the newest version, so nothing changed.', 'هذا هو نفس ملف أحدث نسخة، فلم يتغير شيء.')
      : c === 'newer_version' ? T('Someone saved a newer version while you were working. Your changes are still here: export them, or reload the page to see the new version.', 'حفظ شخص آخر نسخة أحدث أثناء عملك. تغييراتك ما زالت هنا: صدّرها أو أعد تحميل الصفحة لرؤية النسخة الجديدة.') : err(c);
  };
  const load = useCallback(async () => { const r = await api<{ workbooks: Version[] }>('GET', '/api/workbooks'); setList(r.workbooks); }, []);
  useEffect(() => { load().catch((x) => { setList([]); setMsg({ ok: false, t: why(x) }); }); }, [load]);   // eslint-disable-line
  useEffect(() => {
    if (!cur) { setWb(null); return; }
    let off = false; setWb(null); setCalc(null); const id = cur.id;
    bytesOf(id).then((b) => {
      const w = openWorkbook(b); if (off) return; raw.current = b; setWb(w);
      // the sheets show first; the calculation is then proved against Excel's own results before anything may be changed
      setTimeout(() => { if (off) return; const k = openCalc(w), d = drafts.get(id); if (d && !k.wrong.length) k.set(d); setCalc(k); }, 60);
    }).catch((x) => { if (!off) setMsg({ ok: false, t: x instanceof ApiError ? why(x) : T('This workbook could not be read. The file itself is safe and can still be downloaded.', 'تعذّرت قراءة هذا الملف. الملف نفسه محفوظ ويمكن تنزيله.') }); });
    return () => { off = true; };
  }, [cur?.id]);   // eslint-disable-line

  const live = calc && !calc.wrong.length ? calc : null, edits = live ? live.edits() : [], changed = live && edits.length ? live.changed() : [], dirty = edits.length > 0;
  useEffect(() => { if (!dirty) return; const f = (e: BeforeUnloadEvent) => e.preventDefault(); window.addEventListener('beforeunload', f); return () => window.removeEventListener('beforeunload', f); }, [dirty]);
  function change(list: Edit[] | null) {
    if (!live || !cur) return; setMsg(null); if (list) live.set(list); else live.clear();
    const e = live.edits(); if (e.length) drafts.set(cur.id, e.map(({ sheet, at, v }) => ({ sheet, at, v }))); else drafts.delete(cur.id); setRev((x) => x + 1);
  }
  const place = (e: Edit) => { const i = wb!.sheets.findIndex((s) => s.name === e.sheet), p = parseAddr(e.at), d = wb!.sheet(i), q = d.cells.get(p.r)!.get(p.c)!; return { i, ...p, code: wb!.style(q.s).code, label: labelOf(d, p.r, p.c) }; };
  async function save() {
    if (!wb || !cur || !raw.current || !dirty) return; setMsg(null); setBusy('save');
    try {
      const words = edits.map((e) => { const p = place(e); return `${p.label}: ${show(e.was, p.code) || '-'} → ${show(e.v, p.code)}`; }); let note = words.join('; ');
      if (note.length > 560) { let k = words.length; while (k > 1 && words.slice(0, k).join('; ').length > 520) k--; note = words.slice(0, k).join('; ').slice(0, 540) + `; +${words.length - k}`; }
      const b = patch(raw.current, wb, changed), n1 = edits.length, n2 = changed.length - n1;
      const r = await fetch(`/api/workbooks?name=${encodeURIComponent(cur.name)}&after=${list![0].version}&note=${encodeURIComponent(note)}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream', 'x-cf13': '1' }, body: b as BodyInit }).catch(() => { throw new ApiError('network', 0); });
      const a = await r.json().catch(() => ({})); if (!r.ok) throw new ApiError(a.error || 'server_error', r.status);
      drafts.delete(cur.id); setPick(''); await load();
      setMsg({ ok: true, t: T(`Saved as version ${a.workbook.version}: ${n1} ${n1 === 1 ? 'input' : 'inputs'} changed, ${n2.toLocaleString('en-US')} figures recalculated. The version before it is still in the list.`, `حُفظت كنسخة ${a.workbook.version}: عدد المُدخلات المعدلة ${n1}، والأرقام المعاد حسابها ${n2.toLocaleString('en-US')}. النسخة السابقة ما زالت في القائمة.`) });
    } catch (x) { setMsg({ ok: false, t: x instanceof ApiError ? why(x) : T('The new version could not be made. Your changes are still here.', 'تعذّر إنشاء النسخة الجديدة. تغييراتك ما زالت هنا.') }); } finally { setBusy(''); }
  }

  async function upload(f?: File) {
    if (!f) return; setMsg(null); setBusy('up');
    try {
      const r = await fetch('/api/workbooks?name=' + encodeURIComponent(f.name), { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream', 'x-cf13': '1' }, body: f }).catch(() => { throw new ApiError('network', 0); });
      const b = await r.json().catch(() => ({})); if (!r.ok) throw new ApiError(b.error || 'server_error', r.status);
      setPick(''); await load(); setMsg({ ok: true, t: T(`Version ${b.workbook.version} is loaded: ${b.workbook.sheets} sheets.`, `حُمّلت النسخة ${b.workbook.version}: ${b.workbook.sheets} ورقة.`) });
    } catch (x) { setMsg({ ok: false, t: why(x) }); } finally { setBusy(''); if (file.current) file.current.value = ''; }
  }
  /** The stored file, checked against the fingerprint taken when it was uploaded before it is handed over. */
  async function download() {
    if (!cur) return; setMsg(null); setBusy('down');
    try {
      if (dirty && wb && raw.current) {
        saveAs(patch(raw.current, wb, changed), cur.name.replace(/\.xlsx$/i, '') + ' (changed).xlsx');
        setMsg({ ok: true, t: T('Downloaded with your changes: the same template, sheets, formulas and formats, with the new figures. The changes are not saved in the app yet.', 'تم التنزيل مع تغييراتك: نفس القالب والأوراق والمعادلات والتنسيق مع الأرقام الجديدة. لم تُحفظ التغييرات في التطبيق بعد.') }); return;
      }
      const b = await bytesOf(cur.id, true), h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map((x) => x.toString(16).padStart(2, '0')).join('');
      if (h !== cur.sha256) throw new Error('changed');
      saveAs(b, cur.name);
      setMsg({ ok: true, t: cur.note ? T('Downloaded. It is your template with the figures of this version.', 'تم التنزيل. هذا هو قالبك بأرقام هذه النسخة.') : T('Downloaded. Checked: it is identical to the file you uploaded, down to the last byte.', 'تم التنزيل. تم التحقق: الملف مطابق تمامًا للملف الذي رفعته.') });
    } catch (x) { setMsg({ ok: false, t: x instanceof ApiError ? why(x) : T('The file did not match its fingerprint, so it was not saved. Try again.', 'لم يطابق الملف بصمته، فلم يُحفظ. أعد المحاولة.') }); } finally { setBusy(''); }
  }
  const sheets = useMemo(() => (wb ? wb.sheets.filter((s) => !s.hidden) : []), [wb]);
  const at = n ? sheets[Number(n) - 1] : undefined, sheet = useMemo(() => (wb && at ? wb.sheet(at.index) : null), [wb, at]);
  const cards = useMemo(() => (wb ? sheets.map((s) => { const d = wb.sheet(s.index); return { name: s.name, d, title: titleOf(wb, d) }; }) : []), [wb, sheets]);
  // a drop-down on a cell of its own steers the workbook: a scenario, a case, a rate
  const switches = useMemo(() => (wb && live ? sheets.flatMap((s) => wb.sheet(s.index).lists.filter((l) => l.boxes.length === 1 && l.boxes[0].r1 === l.boxes[0].r2 && l.boxes[0].c1 === l.boxes[0].c2).map((l) => { const { r1: r, c1: c } = l.boxes[0], q = wb.sheet(s.index).cells.get(r)?.get(c); return q && q.f === undefined ? { s, r, c, q, label: labelOf(wb.sheet(s.index), r, c), all: choices(wb, s.index, r, c) || [] } : null; }).filter((x): x is NonNullable<typeof x> => !!x && x.all.length > 1)) : []), [wb, live, sheets]);
  const hits = useMemo(() => {
    const q = find.trim().toLowerCase(); if (!wb || q.length < 2) return null;
    const out: Array<{ s: number; name: string; r: number; c: number; t: string }> = []; let total = 0;
    cards.forEach((k, i) => { for (const row of k.d.cells.values()) for (const c of row.values()) if (typeof c.v === 'string' && c.v.toLowerCase().includes(q)) { total++; if (out.length < 40) out.push({ s: i, name: k.name, r: c.r, c: c.c, t: c.v }); } });
    return { out, total };
  }, [find, wb, cards]);
  const jump = (s: number, r: number, c: number) => { setFind(''); nav('/business-plan/' + (s + 1)); setGo({ r, c, k: Date.now() }); };
  const byName = (name: string) => sheets.findIndex((s) => s.name === name);

  return (
    <div className="bgt wbk">
      <div className="head">
        <div><h1>{at ? at.name : T('Business plan', 'خطة العمل')}</h1>
          <p className="sub">{cur ? <><bdi>{cur.name}</bdi>{', '}{T(`version ${cur.version}, loaded ${cur.uploadedAt.slice(0, 10)}${cur.by ? ' by ' + cur.by : ''}, ${kb(cur.size)}`, `النسخة ${cur.version}، حُمّلت ${cur.uploadedAt.slice(0, 10)}${cur.by ? ' بواسطة ' + cur.by : ''}، ${kb(cur.size)}`)}</> : T('Your Excel workbook, with every sheet as a screen.', 'ملف Excel الخاص بك، وكل ورقة فيه شاشة.')}</p></div>
        <div className="actions">
          <input ref={file} type="file" hidden accept=".xlsx" aria-label={T('Excel workbook', 'ملف Excel')} onChange={(e) => upload(e.target.files?.[0])} />
          {cur && <button className="btn" disabled={!!busy} onClick={download}>{busy === 'down' ? T('Preparing', 'جارٍ التجهيز') : T('Export to Excel', 'تصدير إلى Excel')}</button>}
          <button className={cur ? 'btn ghost' : 'btn'} disabled={!!busy} onClick={() => file.current?.click()}>{busy === 'up' ? T('Loading', 'جارٍ التحميل') : cur ? T('Load a new version', 'تحميل نسخة جديدة') : T('Load the Excel workbook', 'تحميل ملف Excel')}</button>
        </div>
      </div>
      {msg && <p className={'msg ' + (msg.ok ? 'ok' : 'bad')} role="status">{msg.t}</p>}
      {list && !list.length && !msg && <section className="card"><h2>{T('No workbook yet', 'لا يوجد ملف بعد')}</h2><p className="sub">{T('Load your business plan (.xlsx, 8 MB at most). Each sheet opens here as its own screen with the same layout, and the export gives you the same file back.', 'حمّل خطة العمل (.xlsx، بحد أقصى 8 ميجابايت). تفتح كل ورقة هنا كشاشة مستقلة بنفس التنسيق، ويعيد التصدير الملف نفسه.')}</p></section>}
      {cur && !wb && !msg && <section className="card" aria-busy="true"><p className="sub">{T('Opening the workbook', 'جارٍ فتح الملف')}</p></section>}
      {wb && cur && <>
        <div className="wb-bar">
          <button className={at ? '' : 'on'} onClick={() => nav('/business-plan')}>{T('All sheets', 'كل الأوراق')}</button>
          <select aria-label={T('Sheet', 'الورقة')} value={at ? n : ''} onChange={(e) => nav('/business-plan' + (e.target.value ? '/' + e.target.value : ''))}><option value="">{T('Choose a sheet', 'اختر ورقة')}</option>{sheets.map((s, i) => <option key={i} value={i + 1}>{s.name}</option>)}</select>
          <div className="wb-find"><input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder={T('Find in all sheets', 'بحث في كل الأوراق')} aria-label={T('Find in all sheets', 'بحث في كل الأوراق')} />
            {hits && <div className="wb-hits" role="listbox">{hits.out.map((h, i) => <button key={i} role="option" aria-selected="false" onClick={() => jump(h.s, h.r, h.c)}><b dir="auto">{h.t.slice(0, 90)}</b><span dir="ltr">{h.name}, {addr(h.r, h.c)}</span></button>)}<p>{hits.total ? T(`${hits.total} found${hits.total > hits.out.length ? `, first ${hits.out.length} shown` : ''}`, `${hits.total} نتيجة${hits.total > hits.out.length ? `، المعروض أول ${hits.out.length}` : ''}`) : T('Nothing found', 'لا توجد نتائج')}</p></div>}</div>
          {list!.length > 1 && <select aria-label={T('Version', 'النسخة')} value={cur.id} onChange={(e) => setPick(e.target.value)}>{list!.map((v) => <option key={v.id} value={v.id}>{T('Version', 'النسخة')} {v.version}, {v.uploadedAt.slice(0, 10)}{v.note ? ', ' + (v.note.length > 60 ? v.note.slice(0, 57) + '...' : v.note) : ''}</option>)}</select>}
        </div>
        {switches.length > 0 && <div className="wb-switch" role="group" aria-label={T('Scenario', 'السيناريو')}>{switches.map((w) => <label key={w.s.index + addr(w.r, w.c)}><span dir="auto">{w.label}</span><Pick wb={wb} q={w.q} all={w.all} label={w.label} onPick={(v) => change([{ sheet: w.s.name, at: addr(w.r, w.c), v }])} /></label>)}</div>}
        {dirty && <section className="wb-draft" aria-live="polite">
          <div><b>{T(`${edits.length} ${edits.length === 1 ? 'input' : 'inputs'} changed, ${(changed.length - edits.length).toLocaleString('en-US')} figures recalculated`, `المُدخلات المعدلة: ${edits.length}، والأرقام المعاد حسابها: ${(changed.length - edits.length).toLocaleString('en-US')}`)}</b><span className="sub">{T('Not saved yet', 'لم تُحفظ بعد')}</span>
            <span className="go"><button className="btn" disabled={!!busy} onClick={save}>{busy === 'save' ? T('Saving', 'جارٍ الحفظ') : T('Save as a new version', 'حفظ كنسخة جديدة')}</button><button className="btn ghost" disabled={!!busy} onClick={() => change(null)}>{T('Undo all', 'تراجع عن الكل')}</button></span></div>
          <ul>{edits.slice(0, 12).map((e) => { const p = place(e), i = sheets.findIndex((s) => s.name === e.sheet); return <li key={e.sheet + e.at}><button onClick={() => i >= 0 && jump(i, p.r, p.c)}><span dir="auto">{p.label}:</span> <bdi>{show(e.was, p.code) || '-'}</bdi> {T('to', 'إلى')} <bdi><b>{show(e.v, p.code)}</b></bdi></button><button className="x" aria-label={T('Undo this change', 'تراجع عن هذا التغيير')} onClick={() => change([{ sheet: e.sheet, at: e.at, v: e.was as Value }])}>×</button></li>; })}{edits.length > 12 && <li>{T(`and ${edits.length - 12} more`, `و${edits.length - 12} أخرى`)}</li>}</ul>
        </section>}
        {sheet && at ? <>
          <Grid key={cur.id + at.index} wb={wb} sheet={sheet} calc={live} index={at.index} onEdit={(r, c, v) => change([{ sheet: at.name, at: addr(r, c), v }])} go={go} T={T} onRef={(name, r, c) => { const i = name ? byName(name) : Number(n) - 1; if (i >= 0) jump(i, r, c); }} read={(name, r, c) => { const i = name ? byName(name) : Number(n) - 1; if (i < 0) return ''; const d = cards[i].d, x = d.cells.get(r)?.get(c); return x ? wb.show(d, x).text.trim() : ''; }} />
          <nav className="wb-tabs" dir="ltr" aria-label={T('Sheets', 'الأوراق')}>{sheets.map((s, i) => <Tab key={i} on={i === Number(n) - 1} onClick={() => nav('/business-plan/' + (i + 1))}>{s.name}</Tab>)}</nav>
        </> : <>
          <div className="wb-cards">{cards.map((k, i) => <button key={i} onClick={() => nav('/business-plan/' + (i + 1))}><b dir="auto">{k.name}</b>{k.title && k.title !== k.name && <span dir="auto">{k.title}</span>}<small>{T(`${k.d.filled.toLocaleString('en-US')} cells, ${k.d.formulas.toLocaleString('en-US')} calculated`, `${k.d.filled.toLocaleString('en-US')} خلية، منها ${k.d.formulas.toLocaleString('en-US')} محسوبة`)}</small></button>)}</div>
          <p className="sub wb-foot">{!calc ? T('Checking the calculation against Excel', 'جارٍ مطابقة الحساب مع Excel') : live ? T(`You can change any typed figure or drop-down: choose the cell and type. ${live.checked.toLocaleString('en-US')} formulas are recalculated here, and all of them gave Excel's own results for this file before editing was opened. Saving makes a new version; your first file and the last 10 versions are kept. The export keeps your template, with only the changed figures written.`, `يمكنك تغيير أي رقم مُدخل أو قائمة منسدلة: اختر الخلية واكتب. يعاد حساب ${live.checked.toLocaleString('en-US')} معادلة هنا، وقد أعطت كلها نتائج Excel نفسها لهذا الملف قبل فتح التعديل. الحفظ ينشئ نسخة جديدة، ويُحتفظ بملفك الأول وآخر 10 نسخ. ويحافظ التصدير على القالب ولا يكتب إلا الأرقام المتغيرة.`)
            : T(`This workbook is open for reading only: ${calc.wrong.length.toLocaleString('en-US')} of its formulas could not be reproduced exactly here (first: ${calc.wrong[0]}). To change an input, change it in Excel and load the file as a new version.`, `هذا الملف للقراءة فقط: تعذّرت إعادة حساب ${calc.wrong.length.toLocaleString('en-US')} من معادلاته بدقة هنا (أولها: ${calc.wrong[0]}). لتغيير مُدخل، غيّره في Excel ثم حمّل الملف كنسخة جديدة.`)}</p>
        </>}
      </>}
    </div>
  );
}

/** A cell's drop-down list. The value in the cell stays in the list even when the list no longer offers it. */
function Pick({ wb, q, all, label, onPick }: { wb: Workbook; q: Cell; all: Value[]; label: string; onPick: (v: Value) => void }) {
  const code = wb.style(q.s).code, i = all.findIndex((v) => v === q.v);
  return <select aria-label={label} value={i} onChange={(e) => Number(e.target.value) >= 0 && onPick(all[Number(e.target.value)])}>{i < 0 && <option value={-1}>{show(q.v, code) || '-'}</option>}{all.map((v, k) => <option key={k} value={k}>{show(v, code)}</option>)}</select>;
}

function Tab({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  const el = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (on && el.current) { const p = el.current.parentElement!; p.scrollLeft = el.current.offsetLeft - p.clientWidth / 2 + el.current.offsetWidth / 2; } }, [on]);
  return <button ref={el} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined} onClick={onClick}>{children}</button>;
}

/** The largest text near the top of a sheet is its title. */
function titleOf(wb: Workbook, d: SheetData): string {
  let best = '', size = 0;
  for (let r = 0; r < Math.min(14, d.rows); r++) for (const c of d.cells.get(r)?.values() || []) if (typeof c.v === 'string' && c.v.trim().length > 6) { const f = wb.style(c.s).font, z = f.size + (f.b ? 0.5 : 0); if (z > size) { size = z; best = c.v; } }
  return best.length > 110 ? best.slice(0, 107) + '...' : best;
}

const REF = /((?:'(?:[^']|'')+'|[A-Za-z_][\w.]*)!)?(\$?[A-Z]{1,3}\$?\d{1,7})(:\$?[A-Z]{1,3}\$?\d{1,7})?(?![\w(])/g;

function Grid({ wb, sheet, calc, index, onEdit, go, onRef, read, T }: { wb: Workbook; sheet: SheetData; calc: Calc | null; index: number; onEdit: (r: number, c: number, v: Value) => void; go: { r: number; c: number; k: number } | null; onRef: (sheet: string, r: number, c: number) => void; read: (sheet: string, r: number, c: number) => string; T: (en: string, ar: string) => string }) {
  const whole = useRef<HTMLElement>(null), box = useRef<HTMLDivElement>(null), [view, setView] = useState({ top: 0, left: 0, h: 700, w: 1000 });
  const [zoom, setZoom] = useState(() => (window.innerWidth < 700 ? 0.7 : 0.85)), [all, setAll] = useState(false), [sel, setSel] = useState<{ r: number; c: number } | null>(null);

  const lay = useMemo(() => {
    const w: number[] = [], h: number[] = [], x: number[] = [NUM], y: number[] = [HEAD]; let hr = 0, hc = 0;
    for (let c = 0; c < sheet.cols; c++) { let k = sheet.width(c); if (!k) { hc++; if (all) k = 64; } w.push(k * zoom); x.push(x[c] + k * zoom); }
    for (let r = 0; r < sheet.rows; r++) { let k = sheet.height(r); if (!k) { if (sheet.cells.has(r)) hr++; if (all && sheet.cells.has(r)) k = 20; } h.push(k * zoom); y.push(y[r] + k * zoom); }
    return { w, h, x, y, hidden: hr + hc };
  }, [sheet, zoom, all]);
  const { w, h, x, y } = lay, fr = Math.min(sheet.freeze.rows, sheet.rows), fc = Math.min(sheet.freeze.cols, sheet.cols);
  // a frozen pane that would fill the screen is let go, so a phone can still scroll
  const FR = y[fr] < view.h * 0.6 ? fr : 0, FC = x[fc] < view.w * 0.62 ? fc : 0;
  const covered = useMemo(() => { const m = new Map<string, { r2: number; c2: number } | null>(); for (const g of sheet.merges) for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= Math.min(g.c2, sheet.cols); c++) m.set(r + ',' + c, r === g.r1 && c === g.c1 ? g : null); return m; }, [sheet]);
  const [urls, setUrls] = useState<Array<SheetData['pictures'][number] & { url: string }>>([]);
  useEffect(() => { const u = sheet.pictures.map((p) => ({ ...p, url: URL.createObjectURL(new Blob([p.data as BlobPart], { type: p.type })) })); setUrls(u); return () => u.forEach((x) => URL.revokeObjectURL(x.url)); }, [sheet]);

  useLayoutEffect(() => {
    const el = box.current!; const f = () => setView({ top: el.scrollTop, left: el.scrollLeft, h: el.clientHeight, w: el.clientWidth });
    f(); el.addEventListener('scroll', f, { passive: true }); const o = new ResizeObserver(f); o.observe(el);
    return () => { el.removeEventListener('scroll', f); o.disconnect(); };
  }, []);
  useEffect(() => {
    if (!go) return; setSel({ r: go.r, c: go.c });
    if (!h[go.r] || !w[go.c]) { if (!all) { setAll(true); return; } }
    const el = box.current!; el.scrollTop = Math.max(0, y[go.r] - y[FR] - el.clientHeight * 0.3); el.scrollLeft = Math.max(0, x[go.c] - x[FC] - el.clientWidth * 0.3);
  }, [go, all]);   // eslint-disable-line

  const from = (arr: number[], v: number) => { let a = 0, b = arr.length - 1; while (a < b) { const m = (a + b) >> 1; if (arr[m + 1] > v) b = m; else a = m + 1; } return a; };
  const r1 = Math.max(FR, from(y, view.top + y[FR]) - 8), r2 = Math.min(sheet.rows - 1, from(y, view.top + view.h) + 8), c2 = Math.min(sheet.cols - 1, from(x, view.left + view.w) + 2);
  const empty = (r: number, c: number) => { const v = sheet.cells.get(r)?.get(c)?.v; return v === null || v === undefined || v === ''; };

  function cell(q: Cell): ReactNode {
    const key = q.r + ',' + q.c, m = covered.get(key); if (m === null) return null;
    let W = w[q.c], H = h[q.r]; if (m) { W = x[Math.min(m.c2 + 1, sheet.cols)] - x[q.c]; H = y[Math.min(m.r2 + 1, sheet.rows)] - y[q.r]; }
    if (!W || !H) return null;
    const end = m && sheet.cells.get(m.r2)?.get(m.c2), far = end ? wb.style(end.s) : null;   // a merged area keeps its far edges on its last cell
    const st = wb.style(q.s), o = wb.show(sheet, q), fill = o.fill || st.fill, has = o.text !== '';
    if (!has && !fill && !st.top && !st.bottom && !st.left && !st.right) return null;
    const num = typeof q.v === 'number', bool = typeof q.v === 'boolean' || q.err, al = st.h === 'centerContinuous' ? 'center' : st.h || (num ? 'right' : bool ? 'center' : 'left');
    // text runs over the empty cells beside it, as Excel lets it
    let run = W; if (has && !num && !st.wrap && !m && al === 'left') for (let c = q.c + 1; c < sheet.cols && empty(q.r, c) && covered.get(q.r + ',' + c) === undefined; c++) run += w[c];
    if (has && !num && !st.wrap && !m && al === 'left' && q.c + 1 >= sheet.cols) run += 600;
    const s: CSSProperties = { left: x[q.c], top: y[q.r], width: W, height: H, background: fill || undefined, borderTop: st.top || undefined, borderBottom: far?.bottom || st.bottom || undefined, borderLeft: st.left || undefined, borderRight: far?.right || st.right || undefined };
    const tx: CSSProperties = { fontFamily: `"${st.font.name}", Calibri, Carlito, "Segoe UI", Arial, sans-serif`, fontSize: (st.font.size * 4 / 3) * zoom, fontWeight: st.font.b || o.bold ? 700 : 400, fontStyle: st.font.i ? 'italic' : undefined, textDecoration: [st.font.u ? 'underline' : '', st.font.strike ? 'line-through' : ''].join(' ').trim() || undefined, color: o.color || st.font.color || '#000', width: al === 'left' ? run : '100%', justifyContent: al === 'right' ? 'flex-end' : al === 'center' ? 'center' : 'flex-start', alignItems: st.v === 'center' ? 'center' : st.v === 'top' ? 'flex-start' : 'flex-end', whiteSpace: st.wrap ? 'pre-wrap' : 'pre', textAlign: al === 'right' ? 'right' : al === 'center' ? 'center' : 'left', [al === 'right' ? 'paddingRight' : 'paddingLeft']: 3 + st.indent * 9 * zoom };
    const was = calc?.before(index, q.r, q.c);
    return <div key={key} className={'wb-c' + (was === undefined ? '' : q.f === undefined ? ' ed' : ' mv') + (sheet.notes.has(addr(q.r, q.c)) ? ' note' : '') + (st.wrap || (al === 'left' && !num) ? ' clip' : '')} style={s}>{has && <div className="t" style={tx}><span>{q.runs ? q.runs.map((u, i) => <span key={i} style={u.font ? { fontWeight: u.font.b ? 700 : 400, fontStyle: u.font.i ? 'italic' : 'normal', textDecoration: u.font.u ? 'underline' : undefined, color: u.font.color || undefined, fontSize: (u.font.size * 4 / 3) * zoom } : undefined}>{u.t}</span>) : o.text}</span></div>}</div>;
  }
  function pane(ra: number, rb: number, ca: number, cb: number): ReactNode[] {
    const out: ReactNode[] = [];
    for (let r = ra; r <= rb; r++) { const row = sheet.cells.get(r); if (!row || !h[r]) continue; for (const q of row.values()) if (q.c >= ca && q.c <= cb) out.push(cell(q)); }
    for (const g of sheet.merges) if (g.r1 < ra && g.r2 >= ra && g.r1 >= (ra >= FR ? FR : 0) && g.c1 >= ca && g.c1 <= cb) { const q = sheet.cells.get(g.r1)?.get(g.c1); if (q) out.push(cell(q)); }
    if (sel && sel.r >= ra && sel.r <= rb && sel.c >= ca && sel.c <= cb) { const m = covered.get(sel.r + ',' + sel.c); out.push(<i key="sel" className="wb-sel" style={{ left: x[sel.c], top: y[sel.r], width: (m ? x[Math.min(m.c2 + 1, sheet.cols)] - x[sel.c] : w[sel.c]), height: (m ? y[Math.min(m.r2 + 1, sheet.rows)] - y[sel.r] : h[sel.r]) }} />); }
    return out;
  }
  const colHeads = (a: number, b: number) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i).filter((c) => w[c]).map((c) => <span key={'h' + c} className={'wb-h' + (sel?.c === c ? ' on' : '')} style={{ left: x[c], top: 0, width: w[c], height: HEAD }}>{colName(c)}</span>);
  const rowHeads = (a: number, b: number) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i).filter((r) => h[r]).map((r) => <span key={'r' + r} className={'wb-h' + (sel?.r === r ? ' on' : '')} style={{ left: 0, top: y[r], width: NUM, height: h[r] }}>{r + 1}</span>);

  function click(e: React.MouseEvent) {
    const b = box.current!.getBoundingClientRect(), px = e.clientX - b.left, py = e.clientY - b.top; if (px > view.w || py > view.h) return;
    const X = px < x[FC] ? px : px + view.left, Y = py < y[FR] ? py : py + view.top; if (X < NUM || Y < HEAD || X >= x[sheet.cols] || Y >= y[sheet.rows]) return;
    let r = from(y, Y), c = from(x, X); const g = sheet.merges.find((m) => r >= m.r1 && r <= m.r2 && c >= m.c1 && c <= m.c2); if (g) { r = g.r1; c = g.c1; } setSel({ r, c });
  }
  function key(e: React.KeyboardEvent) {
    if (sel && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'Enter' || e.key === 'F2' || /^[-\d.(]$/.test(e.key))) { const el = whole.current?.querySelector<HTMLInputElement | HTMLSelectElement>('.wb-edit input, .wb-edit select'); if (el) { if (el instanceof HTMLInputElement) el.select(); el.focus(); if (e.key === 'Enter' || e.key === 'F2') e.preventDefault(); } return; }
    const d = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key]; if (!d || !sel) return; e.preventDefault();
    let r = sel.r + d[0], c = sel.c + d[1]; while (h[r] === 0) r += d[0]; while (w[c] === 0) c += d[1];
    if (r < 0 || c < 0 || r >= sheet.rows || c >= sheet.cols) return; setSel({ r, c });
    const el = box.current!; if (r >= FR) { if (y[r + 1] > el.scrollTop + view.h) el.scrollTop = y[r + 1] - view.h; else if (y[r] < el.scrollTop + y[FR]) el.scrollTop = y[r] - y[FR]; }
    if (c >= FC) { if (x[c + 1] > el.scrollLeft + view.w) el.scrollLeft = x[c + 1] - view.w; else if (x[c] < el.scrollLeft + x[FC]) el.scrollLeft = x[c] - x[FC]; }
  }
  const pics = urls.map((p, i) => <img key={i} className="wb-pic" alt="" src={p.url} style={{ left: (x[p.c] ?? 0) + p.dx * zoom, top: (y[p.r] ?? 0) + p.dy * zoom, width: p.w * zoom, height: p.h * zoom }} />);
  return (
    <section className="wb-sheet" ref={whole}>
      <Detail wb={wb} sheet={sheet} sel={sel} calc={calc} index={index} onEdit={onEdit} back={() => box.current?.focus({ preventScroll: true })} onRef={onRef} read={read} T={T} />
      <div className="wb-tools"><span>{calc ? T('Click a cell to see where its figure comes from, or to change a typed one.', 'انقر على خلية لمعرفة مصدر رقمها أو لتغيير رقم مُدخل.') : T('Click a cell to see where its figure comes from.', 'انقر على خلية لمعرفة مصدر رقمها.')}</span>
        {lay.hidden > 0 && <label><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> {T(`Show hidden rows and columns (${lay.hidden.toLocaleString('en-US')})`, `إظهار الصفوف والأعمدة المخفية (${lay.hidden.toLocaleString('en-US')})`)}</label>}
        <span className="wb-zoom" dir="ltr"><button aria-label={T('Zoom out', 'تصغير')} onClick={() => setZoom((z) => Math.max(0.4, Math.round((z - 0.1) * 100) / 100))}>-</button>{Math.round(zoom * 100)}%<button aria-label={T('Zoom in', 'تكبير')} onClick={() => setZoom((z) => Math.min(1.6, Math.round((z + 0.1) * 100) / 100))}>+</button></span>
        {!!document.fullscreenEnabled && <button className="wb-full" onClick={() => (document.fullscreenElement ? document.exitFullscreen() : whole.current?.requestFullscreen())}>{T('Full screen', 'ملء الشاشة')}</button>}</div>
      <div ref={box} className={'wb-grid' + (sheet.gridLines ? ' lines' : '')} dir="ltr" tabIndex={0} role="region" aria-label={sheet.name} onClick={click} onDoubleClick={() => { const el = whole.current?.querySelector<HTMLElement>('.wb-edit input, .wb-edit select'); el?.focus(); }} onKeyDown={key}>
        <div className="wb-canvas" style={{ width: x[sheet.cols] + 40, height: y[sheet.rows] + 40 }}>
          <div className="wb-corner"><div className="bg" style={{ width: x[FC], height: y[FR] }}>{colHeads(0, FC - 1)}{rowHeads(0, FR - 1)}<span className="wb-h" style={{ left: 0, top: 0, width: NUM, height: HEAD }} />{pane(0, FR - 1, 0, FC - 1)}</div></div>
          <div className="wb-top"><div className="bg" style={{ width: x[sheet.cols], height: y[FR] }}>{colHeads(FC, sheet.cols - 1)}{pane(0, FR - 1, FC, sheet.cols - 1)}</div></div>
          <div className="wb-left" style={{ height: y[sheet.rows] }}><div className="bg" style={{ width: x[FC], height: y[sheet.rows] }}>{rowHeads(r1, r2)}{pane(r1, r2, 0, FC - 1)}</div></div>
          <div className="wb-body">{pane(r1, r2, FC, c2)}{pics}</div>
        </div>
      </div>
    </section>
  );
}

/** One typed figure, open to change. Enter keeps it, Escape leaves it as it was. */
function Box({ v, code, onSet, back, T }: { v: number; code: string; onSet: (v: number) => void; back: () => void; T: (en: string, ar: string) => string }) {
  const now = editable(v, code), [t, setT] = useState(now), [bad, setBad] = useState(false);
  const go = () => { const n = t.trim() === now ? v : typed(t, code); if (n === null) { setBad(true); return; } if (n === v) back(); else onSet(n); };
  return <span className="wb-edit"><input dir="ltr" value={t} aria-label={T('New value', 'القيمة الجديدة')} aria-invalid={bad} onChange={(e) => { setT(e.target.value); setBad(false); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } else if (e.key === 'Escape') { setT(now); setBad(false); back(); } }} />
    {t !== now && <button className="btn" onClick={go}>{T('Apply', 'تطبيق')}</button>}{bad && <span className="bad" role="alert">{/^\d{4}-/.test(now) ? T('Write a date like 2027-01-31.', 'اكتب التاريخ مثل 2027-01-31.') : T('Write a number.', 'اكتب رقمًا.')}</span>}</span>;
}

/** What is in the chosen cell: its value, the formula with every source one click away, its note, and its row as a chart. */
function Detail({ wb, sheet, sel, calc, index, onEdit, back, onRef, read, T }: { wb: Workbook; sheet: SheetData; sel: { r: number; c: number } | null; calc: Calc | null; index: number; onEdit: (r: number, c: number, v: Value) => void; back: () => void; onRef: (sheet: string, r: number, c: number) => void; read: (sheet: string, r: number, c: number) => string; T: (en: string, ar: string) => string }) {
  const q = sel && sheet.cells.get(sel.r)?.get(sel.c);
  const parts = useMemo(() => {
    if (!q?.f) return null; const out: ReactNode[] = ['=']; let at = 0;
    for (const m of q.f.matchAll(REF)) {
      const inText = (q.f.slice(0, m.index).match(/"/g) || []).length % 2; if (inText) continue;
      const name = m[1] ? m[1].slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'") : '', p = parseAddr(m[2]);
      out.push(q.f.slice(at, m.index), <button key={m.index} title={m[3] ? undefined : read(name, p.r, p.c) || T('Empty', 'فارغة')} onClick={() => onRef(name, p.r, p.c)}>{m[0]}</button>); at = m.index! + m[0].length;
    }
    out.push(q.f.slice(at)); return out;
  }, [q, q?.v]);   // eslint-disable-line
  if (!sel) return <div className="wb-det"><span className="a">-</span><span className="f sub">{T('Choose a cell', 'اختر خلية')}</span></div>;
  const text = q ? wb.show(sheet, q).text.trim() : '', note = sheet.notes.get(addr(sel.r, sel.c));
  // the row's own figures, named by the nearest heading above each
  const row = [...(sheet.cells.get(sel.r)?.values() || [])].filter((c) => typeof c.v === 'number' && !sheet.colHidden(c.c)), code = q && typeof q.v === 'number' ? wb.style(q.s).code : '';
  const bars = code ? row.filter((c) => wb.style(c.s).code === code).slice(0, 24) : [], top = Math.max(...bars.map((b) => Math.abs(b.v as number)), 0);
  const head = (c: number) => { for (const r of [...Array(sheet.freeze.rows).keys()].reverse()) { const v = sheet.cells.get(r)?.get(c); if (v && v.v !== null && v.v !== '') return wb.show(sheet, v).text.trim(); } return colName(c); };
  const open = calc && q && q.f === undefined ? q : null, all = open ? choices(wb, index, open.r, open.c) : null, was = q && calc?.before(index, q.r, q.c);
  const label = [...(sheet.cells.get(sel.r)?.values() || [])].find((c) => typeof c.v === 'string' && c.v.trim().length > 1 && c.c < sel.c)?.v as string | undefined;
  return (
    <div className="wb-det">
      <span className="a" dir="ltr">{addr(sel.r, sel.c)}</span>
      <div className="f">{label && <span className="l" dir="auto">{label}</span>}<div className="v"><b dir="auto">{text || T('Empty', 'فارغة')}</b>{was !== undefined && q && <span className="was">{T('In the file:', 'في الملف:')} <bdi>{show(was ?? null, wb.style(q.s).code) || '-'}</bdi></span>}
        {open && all && all.length > 0 ? <span className="wb-edit"><Pick wb={wb} q={open} all={all} label={T('New value', 'القيمة الجديدة')} onPick={(v) => onEdit(open.r, open.c, v)} /></span> : open && typeof open.v === 'number' ? <Box key={index + addr(open.r, open.c) + open.v} v={open.v} code={wb.style(open.s).code} onSet={(v) => { onEdit(open.r, open.c, v); back(); }} back={back} T={T} /> : q && !q.f && typeof q.v === 'number' && <span className="sub">{T('Typed in, not calculated', 'مُدخلة يدويًا وليست محسوبة')}</span>}</div>{parts && <code dir="ltr">{parts}</code>}{note && <p className="n" dir="auto">{note}</p>}</div>
      {bars.length > 2 && top > 0 && <div className="wb-bars" dir="ltr" aria-hidden="true">{bars.map((b) => <button tabIndex={-1} key={b.c} className={(b.c === sel.c ? 'on ' : '') + ((b.v as number) < 0 ? 'neg' : '')} title={head(b.c) + ': ' + wb.show(sheet, b).text.trim()} onClick={() => onRef('', b.r, b.c)}><i style={{ height: Math.max(2, (Math.abs(b.v as number) / top) * 40) }} /></button>)}</div>}
    </div>
  );
}
