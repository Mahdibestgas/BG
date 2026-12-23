import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { addr, colName, openWorkbook, parseAddr, type Cell, type SheetData, type Workbook } from '@cf13/workbook';
import { api, ApiError } from '../api';
import { useI18n } from '../i18n';

interface Version { id: string; name: string; version: number; sha256: string; size: number; sheets: number; uploadedAt: string; by: string }
type Msg = { ok: boolean; t: string } | null;
const NUM = 44, HEAD = 22;
const kb = (n: number) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB');

async function bytesOf(id: string, save = false): Promise<Uint8Array> {
  let r: Response;
  try { r = await fetch(`/api/workbooks/${id}/file${save ? '?save=1' : ''}`, { credentials: 'same-origin' }); } catch { throw new ApiError('network', 0); }
  if (!r.ok) { const b = await r.json().catch(() => ({})); if (r.status === 401) window.dispatchEvent(new Event('cf13:signed-out')); throw new ApiError(b.error || 'server_error', r.status); }
  return new Uint8Array(await r.arrayBuffer());
}

/** The company's own Excel workbook inside the app: every sheet a screen, and the same file back out. */
export function WorkbookScreen() {
  const { n } = useParams(), nav = useNavigate(), { lang, err } = useI18n();
  const T = (en: string, ar: string) => (lang === 'ar' ? ar : en);
  const [list, setList] = useState<Version[] | null>(null), [pick, setPick] = useState(''), [wb, setWb] = useState<Workbook | null>(null);
  const [busy, setBusy] = useState(''), [msg, setMsg] = useState<Msg>(null), [find, setFind] = useState(''), [go, setGo] = useState<{ r: number; c: number; k: number } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const cur = list?.find((v) => v.id === pick) || list?.[0] || null;
  const why = (x: unknown) => {
    const c = x instanceof ApiError ? x.code : 'network';
    return c === 'not_xlsx' ? T('This is not an Excel workbook (.xlsx).', 'هذا ليس ملف Excel ‏(.xlsx).') : c === 'has_macros' ? T('The file contains macros. Save it as .xlsx and try again.', 'يحتوي الملف على وحدات ماكرو. احفظه بصيغة .xlsx ثم أعد المحاولة.')
      : c === 'too_large' || c === 'too_big_inside' ? T('The file is too large (8 MB at most).', 'الملف كبير جدًا (8 ميجابايت كحد أقصى).') : c === 'same_file' ? T('This is the same file as the newest version, so nothing changed.', 'هذا هو نفس ملف أحدث نسخة، فلم يتغير شيء.') : err(c);
  };
  const load = useCallback(async () => { const r = await api<{ workbooks: Version[] }>('GET', '/api/workbooks'); setList(r.workbooks); }, []);
  useEffect(() => { load().catch((x) => { setList([]); setMsg({ ok: false, t: why(x) }); }); }, [load]);   // eslint-disable-line
  useEffect(() => {
    if (!cur) { setWb(null); return; }
    let off = false; setWb(null);
    bytesOf(cur.id).then((b) => { const w = openWorkbook(b); if (!off) setWb(w); }).catch((x) => { if (!off) setMsg({ ok: false, t: x instanceof ApiError ? why(x) : T('This workbook could not be read. The file itself is safe and can still be downloaded.', 'تعذّرت قراءة هذا الملف. الملف نفسه محفوظ ويمكن تنزيله.') }); });
    return () => { off = true; };
  }, [cur?.id]);   // eslint-disable-line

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
      const b = await bytesOf(cur.id, true), h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map((x) => x.toString(16).padStart(2, '0')).join('');
      if (h !== cur.sha256) throw new Error('changed');
      const u = URL.createObjectURL(new Blob([b], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })), a = document.createElement('a');
      a.href = u; a.download = cur.name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10000);
      setMsg({ ok: true, t: T('Downloaded. Checked: it is identical to the file you uploaded, down to the last byte.', 'تم التنزيل. تم التحقق: الملف مطابق تمامًا للملف الذي رفعته.') });
    } catch (x) { setMsg({ ok: false, t: x instanceof ApiError ? why(x) : T('The file did not match its fingerprint, so it was not saved. Try again.', 'لم يطابق الملف بصمته، فلم يُحفظ. أعد المحاولة.') }); } finally { setBusy(''); }
  }
  const sheets = useMemo(() => (wb ? wb.sheets.filter((s) => !s.hidden) : []), [wb]);
  const at = n ? sheets[Number(n) - 1] : undefined, sheet = useMemo(() => (wb && at ? wb.sheet(at.index) : null), [wb, at]);
  const cards = useMemo(() => (wb ? sheets.map((s) => { const d = wb.sheet(s.index); return { name: s.name, d, title: titleOf(wb, d) }; }) : []), [wb, sheets]);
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
          {list!.length > 1 && <select aria-label={T('Version', 'النسخة')} value={cur.id} onChange={(e) => setPick(e.target.value)}>{list!.map((v) => <option key={v.id} value={v.id}>{T('Version', 'النسخة')} {v.version}, {v.uploadedAt.slice(0, 10)}</option>)}</select>}
        </div>
        {sheet && at ? <>
          <Grid key={cur.id + at.index} wb={wb} sheet={sheet} go={go} T={T} onRef={(name, r, c) => { const i = name ? byName(name) : Number(n) - 1; if (i >= 0) jump(i, r, c); }} read={(name, r, c) => { const i = name ? byName(name) : Number(n) - 1; if (i < 0) return ''; const d = cards[i].d, x = d.cells.get(r)?.get(c); return x ? wb.show(d, x).text.trim() : ''; }} />
          <nav className="wb-tabs" dir="ltr" aria-label={T('Sheets', 'الأوراق')}>{sheets.map((s, i) => <Tab key={i} on={i === Number(n) - 1} onClick={() => nav('/business-plan/' + (i + 1))}>{s.name}</Tab>)}</nav>
        </> : <>
          <div className="wb-cards">{cards.map((k, i) => <button key={i} onClick={() => nav('/business-plan/' + (i + 1))}><b dir="auto">{k.name}</b>{k.title && k.title !== k.name && <span dir="auto">{k.title}</span>}<small>{T(`${k.d.filled.toLocaleString('en-US')} cells, ${k.d.formulas.toLocaleString('en-US')} calculated`, `${k.d.filled.toLocaleString('en-US')} خلية، منها ${k.d.formulas.toLocaleString('en-US')} محسوبة`)}</small></button>)}</div>
          <p className="sub wb-foot">{T('Figures are shown as Excel last calculated them. To change an input or a scenario, change it in Excel and load the file as a new version; the last 10 versions are kept. The export is always the exact file you loaded.', 'تظهر الأرقام كما حسبها Excel آخر مرة. لتغيير مُدخل أو سيناريو، غيّره في Excel ثم حمّل الملف كنسخة جديدة؛ وتُحفظ آخر 10 نسخ. ويعطي التصدير دائمًا الملف نفسه الذي حمّلته.')}</p>
        </>}
      </>}
    </div>
  );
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

function Grid({ wb, sheet, go, onRef, read, T }: { wb: Workbook; sheet: SheetData; go: { r: number; c: number; k: number } | null; onRef: (sheet: string, r: number, c: number) => void; read: (sheet: string, r: number, c: number) => string; T: (en: string, ar: string) => string }) {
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
    return <div key={key} className={'wb-c' + (sheet.notes.has(addr(q.r, q.c)) ? ' note' : '') + (st.wrap || (al === 'left' && !num) ? ' clip' : '')} style={s}>{has && <div className="t" style={tx}><span>{q.runs ? q.runs.map((u, i) => <span key={i} style={u.font ? { fontWeight: u.font.b ? 700 : 400, fontStyle: u.font.i ? 'italic' : 'normal', textDecoration: u.font.u ? 'underline' : undefined, color: u.font.color || undefined, fontSize: (u.font.size * 4 / 3) * zoom } : undefined}>{u.t}</span>) : o.text}</span></div>}</div>;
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
    const d = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key]; if (!d || !sel) return; e.preventDefault();
    let r = sel.r + d[0], c = sel.c + d[1]; while (h[r] === 0) r += d[0]; while (w[c] === 0) c += d[1];
    if (r < 0 || c < 0 || r >= sheet.rows || c >= sheet.cols) return; setSel({ r, c });
    const el = box.current!; if (r >= FR) { if (y[r + 1] > el.scrollTop + view.h) el.scrollTop = y[r + 1] - view.h; else if (y[r] < el.scrollTop + y[FR]) el.scrollTop = y[r] - y[FR]; }
    if (c >= FC) { if (x[c + 1] > el.scrollLeft + view.w) el.scrollLeft = x[c + 1] - view.w; else if (x[c] < el.scrollLeft + x[FC]) el.scrollLeft = x[c] - x[FC]; }
  }
  const pics = urls.map((p, i) => <img key={i} className="wb-pic" alt="" src={p.url} style={{ left: (x[p.c] ?? 0) + p.dx * zoom, top: (y[p.r] ?? 0) + p.dy * zoom, width: p.w * zoom, height: p.h * zoom }} />);
  return (
    <section className="wb-sheet" ref={whole}>
      <Detail wb={wb} sheet={sheet} sel={sel} onRef={onRef} read={read} T={T} />
      <div className="wb-tools"><span>{T('Click a cell to see where its figure comes from.', 'انقر على خلية لمعرفة مصدر رقمها.')}</span>
        {lay.hidden > 0 && <label><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> {T(`Show hidden rows and columns (${lay.hidden.toLocaleString('en-US')})`, `إظهار الصفوف والأعمدة المخفية (${lay.hidden.toLocaleString('en-US')})`)}</label>}
        <span className="wb-zoom" dir="ltr"><button aria-label={T('Zoom out', 'تصغير')} onClick={() => setZoom((z) => Math.max(0.4, Math.round((z - 0.1) * 100) / 100))}>-</button>{Math.round(zoom * 100)}%<button aria-label={T('Zoom in', 'تكبير')} onClick={() => setZoom((z) => Math.min(1.6, Math.round((z + 0.1) * 100) / 100))}>+</button></span>
        {!!document.fullscreenEnabled && <button className="wb-full" onClick={() => (document.fullscreenElement ? document.exitFullscreen() : whole.current?.requestFullscreen())}>{T('Full screen', 'ملء الشاشة')}</button>}</div>
      <div ref={box} className={'wb-grid' + (sheet.gridLines ? ' lines' : '')} dir="ltr" tabIndex={0} role="region" aria-label={sheet.name} onClick={click} onKeyDown={key}>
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

/** What is in the chosen cell: its value, the formula with every source one click away, its note, and its row as a chart. */
function Detail({ wb, sheet, sel, onRef, read, T }: { wb: Workbook; sheet: SheetData; sel: { r: number; c: number } | null; onRef: (sheet: string, r: number, c: number) => void; read: (sheet: string, r: number, c: number) => string; T: (en: string, ar: string) => string }) {
  const q = sel && sheet.cells.get(sel.r)?.get(sel.c);
  const parts = useMemo(() => {
    if (!q?.f) return null; const out: ReactNode[] = ['=']; let at = 0;
    for (const m of q.f.matchAll(REF)) {
      const inText = (q.f.slice(0, m.index).match(/"/g) || []).length % 2; if (inText) continue;
      const name = m[1] ? m[1].slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'") : '', p = parseAddr(m[2]);
      out.push(q.f.slice(at, m.index), <button key={m.index} title={m[3] ? undefined : read(name, p.r, p.c) || T('Empty', 'فارغة')} onClick={() => onRef(name, p.r, p.c)}>{m[0]}</button>); at = m.index! + m[0].length;
    }
    out.push(q.f.slice(at)); return out;
  }, [q]);   // eslint-disable-line
  if (!sel) return <div className="wb-det"><span className="a">-</span><span className="f sub">{T('Choose a cell', 'اختر خلية')}</span></div>;
  const text = q ? wb.show(sheet, q).text.trim() : '', note = sheet.notes.get(addr(sel.r, sel.c));
  // the row's own figures, named by the nearest heading above each
  const row = [...(sheet.cells.get(sel.r)?.values() || [])].filter((c) => typeof c.v === 'number' && !sheet.colHidden(c.c)), code = q && typeof q.v === 'number' ? wb.style(q.s).code : '';
  const bars = code ? row.filter((c) => wb.style(c.s).code === code).slice(0, 24) : [], top = Math.max(...bars.map((b) => Math.abs(b.v as number)), 0);
  const head = (c: number) => { for (const r of [...Array(sheet.freeze.rows).keys()].reverse()) { const v = sheet.cells.get(r)?.get(c); if (v && v.v !== null && v.v !== '') return wb.show(sheet, v).text.trim(); } return colName(c); };
  const label = [...(sheet.cells.get(sel.r)?.values() || [])].find((c) => typeof c.v === 'string' && c.v.trim().length > 1 && c.c < sel.c)?.v as string | undefined;
  return (
    <div className="wb-det">
      <span className="a" dir="ltr">{addr(sel.r, sel.c)}</span>
      <div className="f">{label && <span className="l" dir="auto">{label}</span>}<b dir="auto">{text || T('Empty', 'فارغة')}</b>{parts && <code dir="ltr">{parts}</code>}{q && !q.f && typeof q.v === 'number' && <span className="sub">{T('Typed in, not calculated', 'مُدخلة يدويًا وليست محسوبة')}</span>}{note && <p className="n" dir="auto">{note}</p>}</div>
      {bars.length > 2 && top > 0 && <div className="wb-bars" dir="ltr" aria-hidden="true">{bars.map((b) => <button tabIndex={-1} key={b.c} className={(b.c === sel.c ? 'on ' : '') + ((b.v as number) < 0 ? 'neg' : '')} title={head(b.c) + ': ' + wb.show(sheet, b).text.trim()} onClick={() => onRef('', b.r, b.c)}><i style={{ height: Math.max(2, (Math.abs(b.v as number) / top) * 40) }} /></button>)}</div>}
    </div>
  );
}
