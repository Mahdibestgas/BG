import { unzipSync, strFromU8 } from 'fflate';
import { formatValue, type Shown } from './format';

export interface CellStyle {
  font: { b: boolean; i: boolean; u: boolean; strike: boolean; size: number; name: string; color: string | null };
  fill: string | null; h: string | null; v: string | null; wrap: boolean; indent: number; code: string;
  top: string | null; bottom: string | null; left: string | null; right: string | null;
}
/** `v` is the value Excel last calculated; `f` the formula behind it, without the equals sign. */
export interface Cell { r: number; c: number; v: string | number | boolean | null; s: number; f?: string; err?: boolean; runs?: Run[]; arr?: boolean }
/** A piece of a text that carries its own look inside one cell. */
export interface Run { t: string; font: CellStyle['font'] | null }
export interface Picture { r: number; c: number; dx: number; dy: number; w: number; h: number; type: string; data: Uint8Array }
export interface SheetInfo { name: string; index: number; hidden: boolean; tab: string | null; path: string }
export interface SheetData {
  name: string; cells: Map<number, Map<number, Cell>>; rows: number; cols: number; formulas: number; filled: number;
  width: (c: number) => number; height: (r: number) => number; colHidden: (c: number) => boolean; rowHidden: (r: number) => boolean;
  merges: Array<{ r1: number; c1: number; r2: number; c2: number }>; freeze: { rows: number; cols: number };
  pictures: Picture[]; notes: Map<string, string>; lists: Array<{ boxes: ReturnType<typeof box>[]; from: string }>; rtl: boolean; gridLines: boolean;
}
export interface Workbook {
  sheets: SheetInfo[]; sheet: (i: number) => SheetData; style: (s: number) => CellStyle;
  show: (sheet: SheetData, cell: Cell) => Shown & { fill?: string; bold?: boolean };
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const text = (s: string) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e: string) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e] ?? m)).replace(/_x([\dA-F]{4})_/g, (_m, h) => String.fromCharCode(parseInt(h, 16))).replace(/\r\n?/g, '\n');
const attrs = (tag: string) => { const o: Record<string, string> = {}; for (const m of tag.matchAll(/([\w:]+)="([^"]*)"/g)) o[m[1]] = text(m[2]); return o; };
/** Every element of a name: its attributes and what is inside. Not for elements that hold themselves. */
function* els(xml: string, name: string): Generator<{ a: Record<string, string>; x: string }> {
  const re = new RegExp(`<${name}(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</${name}>)`, 'g');
  for (const m of xml.matchAll(re)) yield { a: attrs(m[1] || ''), x: m[2] || '' };
}
const one = (xml: string, name: string) => els(xml, name).next().value || null;
const inner = (xml: string) => [...els(xml.replace(/<rPh[\s\S]*?<\/rPh>/g, ''), 't')].map((t) => text(t.x)).join('');

export const colName = (c: number): string => { let s = ''; for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
export const addr = (r: number, c: number) => colName(c) + (r + 1);
export function parseAddr(a: string): { r: number; c: number } {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)$/.exec(a); if (!m) return { r: -1, c: -1 };
  return { r: Number(m[2]) - 1, c: [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 };
}
function box(ref: string) { const [a, b = a] = ref.split(':'), p = parseAddr(a), q = parseAddr(b); return { r1: p.r, c1: p.c, r2: q.r, c2: q.c }; }

/** A formula filled down or across: the same text with every free reference moved. */
export function shift(f: string, dr: number, dc: number): string {
  return f.split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/).map((part, i) => (i % 2 ? part : part.replace(/(?<![A-Za-z0-9_.])(\$?)([A-Z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(])/g, (_m, ca, c, ra, r) => {
    const p = parseAddr(c + r); return ca + (ca ? c : colName(Math.max(0, p.c + dc))) + ra + (ra ? r : Math.max(1, p.r + 1 + dr));
  }))).join('');
}

function tinted(hex: string, tint: number): string {
  if (!tint) return hex;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  let h = 0, s = 0, l = (mx + mn) / 2; const d = mx - mn;
  if (d) { s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn); h = (mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4) / 6; }
  l = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const ch = (t: number) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
  return '#' + [ch(h + 1 / 3), ch(h), ch(h - 1 / 3)].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}
const INDEXED = '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF 000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333'.split(' ');
const BUILTIN: Record<number, string> = { 0: 'General', 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 14: 'm/d/yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'm/d/yyyy h:mm', 37: '#,##0_);(#,##0)', 38: '#,##0_);[Red](#,##0)', 39: '#,##0.00_);(#,##0.00)', 40: '#,##0.00_);[Red](#,##0.00)', 41: '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)', 42: '_($* #,##0_);_($* (#,##0);_($* "-"_);_(@_)', 43: '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)', 44: '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mmss.0', 48: '##0.0E+0', 49: '@' };
const EMU = 9525;

interface Rule { boxes: ReturnType<typeof box>[]; type: string; op: string; text: string; formula: string; priority: number; dxf: number }

export function openWorkbook(data: Uint8Array): Workbook {
  const zip = unzipSync(data, { filter: (f) => /\.(xml|rels|png|jpe?g|gif)$/i.test(f.name) && !/calcChain|customXml|docProps/.test(f.name) });
  const part = (p: string) => (zip[p] ? strFromU8(zip[p]) : '');
  const rels = (p: string) => {
    const dir = p.slice(0, p.lastIndexOf('/') + 1), out: Record<string, { target: string; type: string }> = {};
    for (const r of els(part(dir + '_rels/' + p.slice(dir.length) + '.rels'), 'Relationship')) {
      const segs: string[] = []; for (const s of (r.a.Target.startsWith('/') ? r.a.Target.slice(1) : dir + r.a.Target).split('/')) { if (s === '..') segs.pop(); else if (s !== '.') segs.push(s); }
      out[r.a.Id] = { target: segs.join('/'), type: r.a.Type.slice(r.a.Type.lastIndexOf('/') + 1) };
    }
    return out;
  };
  const wbXml = part('xl/workbook.xml'); if (!wbXml) throw new Error('not_xlsx');
  const wbRels = rels('xl/workbook.xml'), date1904 = /<workbookPr[^>]*date1904="(1|true)"/.test(wbXml);

  // ---- styles
  const themeXml = part('xl/theme/theme1.xml'), scheme = one(themeXml, 'a:clrScheme')?.x || '';
  const theme = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'].map((n) => { const x = one(scheme, 'a:' + n)?.x || ''; return '#' + (/lastClr="([\dA-F]{6})"/i.exec(x)?.[1] || /srgbClr val="([\dA-F]{6})"/i.exec(x)?.[1] || (n === 'lt1' ? 'FFFFFF' : '000000')).toUpperCase(); });
  const styles = part('xl/styles.xml');
  const color = (a?: Record<string, string> | null): string | null => {
    if (!a) return null;
    const base = a.rgb ? '#' + a.rgb.slice(-6).toUpperCase() : a.theme !== undefined ? theme[Number(a.theme)] : a.indexed !== undefined && INDEXED[Number(a.indexed)] ? '#' + INDEXED[Number(a.indexed)] : null;
    return base && tinted(base, Number(a.tint || 0));
  };
  const on = (x: string, n: string) => { const e = one(x, n); return !!e && e.a.val !== '0' && e.a.val !== 'false' && e.a.val !== 'none'; };
  const fontOf = (x: string) => ({ b: on(x, 'b'), i: on(x, 'i'), u: on(x, 'u'), strike: on(x, 'strike'), size: Number(one(x, 'sz')?.a.val || 11), name: one(x, 'name')?.a.val || 'Calibri', color: color(one(x, 'color')?.a) });
  const strings = [...els(part('xl/sharedStrings.xml'), 'si')].map((s) => ({ t: inner(s.x), runs: /<r>/.test(s.x) ? [...els(s.x, 'r')].map((r): Run => { const p = one(r.x, 'rPr'); return { t: inner(r.x), font: p ? { ...fontOf(p.x), name: one(p.x, 'rFont')?.a.val || 'Calibri' } : null }; }) : undefined }));
  const fonts = [...els(one(styles, 'fonts')?.x || '', 'font')].map((f) => fontOf(f.x));
  const fills = [...els(one(styles, 'fills')?.x || '', 'fill')].map((f) => { const p = one(f.x, 'patternFill'); return p && p.a.patternType && p.a.patternType !== 'none' ? color(one(p.x, 'fgColor')?.a) : null; });
  const side = (x: string, n: string) => { const e = one(x, n); if (!e?.a.style) return null; const k = e.a.style, w = k === 'thick' ? 3 : /^medium|double/.test(k) ? 2 : 1; return `${k === 'double' ? 3 : w}px ${k === 'double' ? 'double' : /dot|hair/.test(k) ? 'dotted' : /dash/i.test(k) ? 'dashed' : 'solid'} ${color(one(e.x, 'color')?.a) || '#000000'}`; };
  const borders = [...els(one(styles, 'borders')?.x || '', 'border')].map((b) => ({ top: side(b.x, 'top'), bottom: side(b.x, 'bottom'), left: side(b.x, 'left'), right: side(b.x, 'right') }));
  const codes: Record<number, string> = { ...BUILTIN }; for (const n of els(one(styles, 'numFmts')?.x || '', 'numFmt')) codes[Number(n.a.numFmtId)] = n.a.formatCode;
  const cellXfs: CellStyle[] = [...els(one(styles, 'cellXfs')?.x || '', 'xf')].map((x) => {
    const al = one(x.x, 'alignment')?.a || {};
    return { font: fonts[Number(x.a.fontId || 0)] || fontOf(''), fill: fills[Number(x.a.fillId || 0)] || null, ...(borders[Number(x.a.borderId || 0)] || { top: null, bottom: null, left: null, right: null }), code: codes[Number(x.a.numFmtId || 0)] || 'General', h: al.horizontal && al.horizontal !== 'general' ? al.horizontal : null, v: al.vertical || null, wrap: al.wrapText === '1' || al.wrapText === 'true', indent: Number(al.indent || 0) };
  });
  const dxfs = [...els(one(styles, 'dxfs')?.x || '', 'dxf')].map((d) => { const f = one(d.x, 'font'), p = one(d.x, 'patternFill'); return { color: f ? color(one(f.x, 'color')?.a) : null, bold: f ? on(f.x, 'b') : false, fill: p ? color(one(p.x, 'bgColor')?.a) || color(one(p.x, 'fgColor')?.a) : null }; });
  const plain: CellStyle = cellXfs[0] || { font: fontOf(''), fill: null, top: null, bottom: null, left: null, right: null, code: 'General', h: null, v: null, wrap: false, indent: 0 };
  const style = (s: number) => cellXfs[s] || plain;

  const sheets = [...els(wbXml, 'sheet')].map((s, index) => ({ name: s.a.name, index, hidden: !!s.a.state && s.a.state !== 'visible', path: wbRels[s.a['r:id']]?.target || '' })).filter((s) => zip[s.path]);
  const cache = new Map<number, SheetData>(), rules = new Map<SheetData, Rule[]>();

  function read(i: number): SheetData {
    const hit = cache.get(i); if (hit) return hit;
    const info = sheets[i], xml = part(info.path), at = xml.indexOf('<sheetData'), stop = xml.indexOf('</sheetData>'), head = xml.slice(0, at), body = stop < 0 ? '' : xml.slice(at, stop), tail = xml.slice(stop < 0 ? at : stop);
    const cells = new Map<number, Map<number, Cell>>(), hidden = new Set<number>(), heights = new Map<number, number>(), shared = new Map<string, { f: string; r: number; c: number }>();
    let rows = 0, cols = 0, formulas = 0, filled = 0, nextRow = 0;
    for (const m of body.matchAll(/<row(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const a = attrs(m[1] || ''), r = a.r ? Number(a.r) - 1 : nextRow; nextRow = r + 1;
      if (a.hidden === '1' || a.hidden === 'true') hidden.add(r); if (a.ht) heights.set(r, Number(a.ht)); 
      const row = new Map<number, Cell>(); let nextCol = 0;
      for (const x of (m[2] || '').matchAll(/<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ca = attrs(x[1] || ''), c = ca.r ? parseAddr(ca.r).c : nextCol, kids = x[2] || ''; nextCol = c + 1;
        const cell: Cell = { r, c, v: null, s: Number(ca.s || 0) };
        if (kids) {
          const raw = /<v[^>]*>([\s\S]*?)<\/v>/.exec(kids)?.[1];
          if (ca.t === 'inlineStr') cell.v = inner(kids);
          else if (raw !== undefined) cell.v = ca.t === 's' ? strings[Number(raw)]?.t ?? '' : ca.t === 'str' ? text(raw) : ca.t === 'e' ? text(raw) : ca.t === 'b' ? raw === '1' : Number(raw);
          if (ca.t === 'e') cell.err = true;
          if (ca.t === 's' && strings[Number(raw)]?.runs) cell.runs = strings[Number(raw)].runs;
          const fm = /<f(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/f>)/.exec(kids);
          if (fm) {
            const fa = attrs(fm[1] || ''), f = text(fm[2] || '');
            if (fa.t === 'shared' && f) shared.set(fa.si, { f, r, c });
            const base = fa.t === 'shared' && !f ? shared.get(fa.si) : null;
            cell.f = (base ? shift(base.f, r - base.r, c - base.c) : f).replace(/_xlfn\.(_xlws\.)?/g, ''); if (fa.t === 'array') cell.arr = true; formulas++;
          }
        }
        if (cell.v !== null && cell.v !== '') { filled++; if (r >= rows) rows = r + 1; if (c >= cols) cols = c + 1; }
        row.set(c, cell);
      }
      if (row.size) cells.set(r, row);
    }
    const fmt = one(head, 'sheetFormatPr')?.a || {}, defW = fmt.defaultColWidth !== undefined ? Number(fmt.defaultColWidth) : 9.14, defH = Number(fmt.defaultRowHeight || 15), zero = fmt.zeroHeight === '1';
    const spans = [...els(one(head, 'cols')?.x || '', 'col')].map((c) => ({ from: Number(c.a.min) - 1, to: Number(c.a.max) - 1, w: c.a.width !== undefined ? Number(c.a.width) : defW, hidden: c.a.hidden === '1' || c.a.hidden === 'true' }));
    const span = (c: number) => spans.find((s) => c >= s.from && c <= s.to), view = one(head, 'sheetView'), pane = /<pane(\s[^>]*)\/>/.exec(view?.x || ''), pa = attrs(pane?.[1] || '');
    const merges = [...els(tail, 'mergeCell')].map((m) => box(m.a.ref));
    for (const m of merges) if (cells.get(m.r1)?.get(m.c1)?.v != null) { rows = Math.max(rows, m.r2 + 1); if (m.c2 < cols + 30) cols = Math.max(cols, m.c2 + 1); }
    const list: Rule[] = [];
    for (const cf of els(tail, 'conditionalFormatting')) for (const r of els(cf.x, 'cfRule')) list.push({ boxes: (cf.a.sqref || '').split(' ').map(box), type: r.a.type, op: r.a.operator || '', text: r.a.text || '', formula: text(one(r.x, 'formula')?.x || ''), priority: Number(r.a.priority || 0), dxf: Number(r.a.dxfId ?? -1) });

    const lists = [...els(tail, 'dataValidation')].filter((d) => d.a.type === 'list').map((d) => ({ boxes: (d.a.sqref || '').split(' ').map(box), from: text(one(d.x, 'formula1')?.x || '') }));

    // ---- pictures and notes
    const sr = rels(info.path), pictures: Picture[] = [], notes = new Map<string, string>();
    const px = (c: number) => { const s = span(c), w = s?.hidden ? 0 : s ? s.w : defW; return w ? Math.trunc(w * 7 + 5) : 0; }, ph = (r: number) => (hidden.has(r) ? 0 : ((heights.get(r) ?? (zero && !cells.has(r) ? 0 : defH)) * 4) / 3);
    for (const rel of Object.values(sr)) {
      if (rel.type === 'drawing') {
        const dx = part(rel.target), dr = rels(rel.target);
        for (const m of dx.matchAll(/<xdr:(oneCellAnchor|twoCellAnchor)[^>]*>([\s\S]*?)<\/xdr:\1>/g)) {
          const pt = (n: string) => { const x = one(m[2], 'xdr:' + n)?.x; if (!x) return null; const g = (k: string) => Number(one(x, 'xdr:' + k)?.x || 0); return { c: g('col'), r: g('row'), dx: g('colOff') / EMU, dy: g('rowOff') / EMU }; };
          const from = pt('from'), to = pt('to'), ext = one(m[2], 'xdr:ext')?.a, img = dr[/r:embed="([^"]+)"/.exec(m[2])?.[1] || '']?.target;
          if (!from || !img || !zip[img]) continue;
          let w = ext ? Number(ext.cx) / EMU : 0, h = ext ? Number(ext.cy) / EMU : 0;
          if (to) { w = to.dx - from.dx; for (let c = from.c; c < to.c; c++) w += px(c); h = to.dy - from.dy; for (let r = from.r; r < to.r; r++) h += ph(r); }
          const e = img.split('.').pop()!.toLowerCase();
          pictures.push({ ...from, w, h, type: 'image/' + (e === 'jpg' ? 'jpeg' : e), data: zip[img] });
        }
      } else if (rel.type === 'comments') {
        for (const c of els(part(rel.target), 'comment')) if (!notes.has(c.a.ref)) notes.set(c.a.ref, inner(c.x).replace(/^\[Threaded comment\][\s\S]*?Comment:\s*/, '').trim());
      } else if (rel.type === 'threadedComment') {
        const by = new Map<string, string[]>(); for (const c of els(part(rel.target), 'threadedComment')) by.set(c.a.ref, [...(by.get(c.a.ref) || []), text(one(c.x, 'text')?.x || '')]);
        for (const [k, t] of by) notes.set(k, t.join('\n'));
      }
    }
    const out: SheetData = {
      name: info.name, cells, rows, cols, formulas, filled, merges, pictures, notes, lists, width: px, height: ph,
      colHidden: (c) => px(c) === 0, rowHidden: (r) => ph(r) === 0,
      freeze: pa.state === 'frozen' || pa.state === 'frozenSplit' ? { rows: Number(pa.ySplit || 0), cols: Number(pa.xSplit || 0) } : { rows: 0, cols: 0 },
      rtl: view?.a.rightToLeft === '1', gridLines: view?.a.showGridLines !== '0'
    };
    cache.set(i, out); rules.set(out, list.sort((a, b) => a.priority - b.priority)); return out;
  }

  const lit = (f: string): string | number | null => (/^"[\s\S]*"$/.test(f) ? f.slice(1, -1).replace(/""/g, '"') : f.trim() !== '' && Number.isFinite(Number(f)) ? Number(f) : null);
  /** Excel's conditional formats of the common kinds; anything else keeps the cell's own look. */
  function match(r: Rule, sh: SheetData, cell: Cell): boolean {
    const v = cell.v;
    if (r.type === 'cellIs') {
      const b = lit(r.formula); if (b === null) return false;
      if (typeof b === 'string') { const eq = typeof v === 'string' && v.toLowerCase() === b.toLowerCase(); return r.op === 'equal' ? eq : r.op === 'notEqual' ? !eq : false; }
      // Excel ranks any text above any number, and an empty cell as 0
      if (typeof v === 'string') return v !== '' && (r.op === 'greaterThan' || r.op === 'greaterThanOrEqual' || r.op === 'notEqual');
      const a = Number(v ?? 0); return r.op === 'lessThan' ? a < b : r.op === 'greaterThan' ? a > b : r.op === 'equal' ? a === b : r.op === 'notEqual' ? a !== b : r.op === 'lessThanOrEqual' ? a <= b : r.op === 'greaterThanOrEqual' ? a >= b : false;
    }
    if (r.type === 'containsText') {
      // Excel goes by the rule's formula, which may look at another cell than the one it colours
      const m = /SEARCH\("[^"]*",\s*(\$?[A-Z]{1,3}\$?\d+)\)/.exec(r.formula), o = r.boxes[0], p = m && parseAddr(shift(m[1], cell.r - o.r1, cell.c - o.c1)), x = p ? sh.cells.get(p.r)?.get(p.c)?.v : v;
      return x !== null && x !== undefined && String(x).toLowerCase().includes(r.text.toLowerCase());
    }
    if (r.type === 'expression') {
      const m = /^(\$?[A-Z]{1,3}\$?\d+)\s*(=|<>|<=|>=|<|>)\s*(.+)$/.exec(r.formula), b = m && lit(m[3]); if (!m || b === null) return false;
      const o = r.boxes[0], p = parseAddr(shift(m[1], cell.r - o.r1, cell.c - o.c1)), a = sh.cells.get(p.r)?.get(p.c)?.v ?? 0;
      return m[2] === '=' ? a === b : m[2] === '<>' ? a !== b : typeof a === 'number' && typeof b === 'number' && (m[2] === '<' ? a < b : m[2] === '>' ? a > b : m[2] === '<=' ? a <= b : a >= b);
    }
    return false;
  }
  return {
    sheets: sheets.map((s, index) => ({ name: s.name, index, hidden: s.hidden, tab: null, path: s.path })), sheet: read, style,
    show(sh, cell) {
      const out: Shown & { fill?: string; bold?: boolean } = cell.err ? { text: String(cell.v) } : formatValue(cell.v, style(cell.s).code, date1904);
      for (const r of rules.get(sh) || []) {
        if (!dxfs[r.dxf] || !r.boxes.some((b) => cell.r >= b.r1 && cell.r <= b.r2 && cell.c >= b.c1 && cell.c <= b.c2) || !match(r, sh, cell)) continue;
        const d = dxfs[r.dxf]; if (d.color && !out.color) out.color = d.color; if (d.fill && !out.fill) out.fill = d.fill; if (d.bold) out.bold = true;
      }
      return out;
    }
  };
}
