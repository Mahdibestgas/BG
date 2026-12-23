// Recalculates a workbook in the browser the way Excel does, so an input can be changed here and every figure follows.
// It trusts itself only after proof: `openCalc` first recalculates the untouched file and compares each result with the
// one Excel stored. A function or a shape it does not know is reported, never guessed.
import { formatValue, serialDate } from './format';
import { addr, parseAddr, type Cell, type SheetData, type Workbook } from './read';

export class XlError { constructor(readonly code: string) {} toString() { return this.code; } }
type Scalar = number | string | boolean | null | XlError;
class Arr { constructor(readonly rows: number, readonly cols: number, readonly get: (r: number, c: number) => Scalar) {} }
class Ref extends Arr { constructor(readonly s: number, readonly r: number, readonly c: number, rows: number, cols: number, get: (r: number, c: number) => Scalar) { super(rows, cols, get); } }
type Val = Scalar | Arr;
interface At { s: number; r: number; c: number }
type Fn = (at: At, arr: boolean) => Val;

const NA = new XlError('#N/A'), VALUE = new XlError('#VALUE!'), DIV0 = new XlError('#DIV/0!'), NUM = new XlError('#NUM!'), REF = new XlError('#REF!'), NAME = new XlError('#NAME?');
const isErr = (v: Val): v is XlError => v instanceof XlError;
const digits15 = (x: number) => Number(x.toPrecision(15));
const plain = (x: number) => { const t = String(digits15(x)); return /e/.test(t) ? t.replace(/e([+-])(\d)$/, 'E$10$2').replace('e', 'E') : t; };
const str = (v: Scalar): string => (v === null ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : typeof v === 'number' ? plain(v) : String(v));
function num(v: Scalar): number | XlError {
  if (typeof v === 'number') return v; if (v === null) return 0; if (typeof v === 'boolean') return v ? 1 : 0; if (v instanceof XlError) return v;
  const m = /^\s*([-+]?)\s*([\d,]*\.?\d+(?:e[-+]?\d+)?|\d[\d,]*\.)\s*(%?)\s*$/i.exec(v); return m ? (m[1] === '-' ? -1 : 1) * Number(m[2].replace(/,/g, '')) / (m[3] ? 100 : 1) : VALUE;
}
const bool = (v: Scalar): boolean | XlError => (typeof v === 'boolean' ? v : v === null ? false : typeof v === 'number' ? v !== 0 : v instanceof XlError ? v : /^true$/i.test(v) ? true : /^false$/i.test(v) ? false : VALUE);
const rank = (v: Scalar) => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);
function order(a: Scalar, b: Scalar): number {
  if (a === null) a = typeof b === 'string' ? '' : typeof b === 'boolean' ? false : 0; if (b === null) b = typeof a === 'string' ? '' : typeof a === 'boolean' ? false : 0;
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === 'string') { const x = a.toLowerCase(), y = (b as string).toLowerCase(); return x === y ? 0 : x < y ? -1 : 1; }
  if (typeof a === 'number') { const x = digits15(a), y = digits15(b as number); return x === y ? 0 : x < y ? -1 : 1; }
  return Number(a) - Number(b);
}
function op2(op: string, a: Scalar, b: Scalar): Scalar {
  if (a instanceof XlError) return a; if (b instanceof XlError) return b;
  if (op === '&') return str(a) + str(b);
  if (op === '=') return order(a, b) === 0; if (op === '<>') return order(a, b) !== 0; if (op === '<') return order(a, b) < 0; if (op === '>') return order(a, b) > 0; if (op === '<=') return order(a, b) <= 0; if (op === '>=') return order(a, b) >= 0;
  const x = num(a), y = num(b); if (typeof x !== 'number') return x; if (typeof y !== 'number') return y;
  let z: number;
  if (op === '+' || op === '-') { z = op === '+' ? x + y : x - y; if (z !== 0 && Math.abs(z) < Math.max(Math.abs(x), Math.abs(y)) * 2 ** -49) z = 0; }   // Excel calls the dust of a subtraction zero
  else if (op === '*') z = x * y; else if (op === '/') { if (y === 0) return DIV0; z = x / y; } else { if (x === 0 && y === 0) return NUM; if (x === 0 && y < 0) return DIV0; z = x ** y; }
  return Number.isFinite(z) ? z : NUM;
}
/** One result per position when either side is a block of cells. */
function spread(a: Val, b: Val, f: (x: Scalar, y: Scalar) => Scalar): Val {
  if (!(a instanceof Arr) && !(b instanceof Arr)) return f(a, b);
  const A = a instanceof Arr ? a : new Arr(1, 1, () => a), B = b instanceof Arr ? b : new Arr(1, 1, () => b), rows = Math.max(A.rows, B.rows), cols = Math.max(A.cols, B.cols);
  const pick = (m: Arr, r: number, c: number): Scalar => ((m.rows > 1 && r >= m.rows) || (m.cols > 1 && c >= m.cols) ? NA : m.get(m.rows > 1 ? r : 0, m.cols > 1 ? c : 0));
  const out: Scalar[][] = []; for (let r = 0; r < rows; r++) { const l: Scalar[] = []; for (let c = 0; c < cols; c++) l.push(f(pick(A, r, c), pick(B, r, c))); out.push(l); }
  return new Arr(rows, cols, (r, c) => out[r][c]);
}
/** A block where one value is wanted: the cell in the formula's own row or column. */
function single(v: Val, at: At): Scalar {
  if (!(v instanceof Arr)) return v; if (v.rows === 1 && v.cols === 1) return v.get(0, 0);
  if (v instanceof Ref) { if (v.cols === 1 && at.r >= v.r && at.r < v.r + v.rows) return v.get(at.r - v.r, 0); if (v.rows === 1 && at.c >= v.c && at.c < v.c + v.cols) return v.get(0, at.c - v.c); return VALUE; }
  return v.get(0, 0);
}
function* each(m: Arr): Generator<Scalar> { for (let r = 0; r < m.rows; r++) for (let c = 0; c < m.cols; c++) yield m.get(r, c); }

function criterion(k: Scalar): (v: Scalar) => boolean {
  if (typeof k !== 'string') return k instanceof XlError ? () => false : (v) => v !== null && !(v instanceof XlError) && rank(v) === rank(k ?? 0) && order(v, k ?? 0) === 0;
  const m = /^(<=|>=|<>|<|>|=)?([\s\S]*)$/.exec(k)!, op = m[1] || '=', n = m[2] === '' ? VALUE : num(m[2]);
  if (typeof n === 'number') return (v) => { const x = typeof v === 'string' && op.length < 3 && (op === '=' || op === '<>') ? num(v) : v; if (typeof x !== 'number') return op === '<>'; const d = order(x, n); return op === '=' ? d === 0 : op === '<>' ? d !== 0 : op === '<' ? d < 0 : op === '>' ? d > 0 : op === '<=' ? d <= 0 : d >= 0; };
  if (op === '=' || op === '<>') {
    if (m[2] === '') return (v) => (v === null || (v === '' && !m[1])) === (op === '=');
    const re = new RegExp('^' + m[2].replace(/~([*?~])|([*?])|([.+^${}()|[\]\\/])/g, (_x, lit, wild, sp) => (lit ? '\\' + lit : wild === '*' ? '[\\s\\S]*' : wild ? '[\\s\\S]' : '\\' + sp)) + '$', 'i');
    return (v) => (typeof v === 'string' && re.test(v)) === (op === '=');
  }
  return (v) => { if (typeof v !== 'string') return false; const d = order(v, m[2]); return op === '<' ? d < 0 : op === '>' ? d > 0 : op === '<=' ? d <= 0 : d >= 0; };
}
function round(x: number, d: number, how: 'near' | 'down' | 'up'): number {
  const p = 10 ** Math.abs(d), a = digits15(d < 0 ? Math.abs(x) / p : Math.abs(x) * p), n = how === 'near' ? Math.floor(a + 0.5) : how === 'down' ? Math.floor(a) : Math.ceil(a);
  return Math.sign(x) * (d < 0 ? n * p : n / p) || 0;
}
function irr(v: number[], guess: number): number | XlError {
  if (!v.some((x) => x > 0) || !v.some((x) => x < 0)) return NUM;
  let r = guess;
  for (let k = 0; k < 60; k++) { let f = 0, g = 0; v.forEach((x, i) => { f += x / (1 + r) ** i; g -= (i * x) / (1 + r) ** (i + 1); }); const n = r - f / g; if (!Number.isFinite(n) || n <= -1) break; if (Math.abs(n - r) < 1e-13) return n; r = n; }
  // Newton lost its way: walk to a change of sign and halve it
  const f = (q: number) => v.reduce((s, x, i) => s + x / (1 + q) ** i, 0);
  for (let a = -0.99, b = a; b < 10; a = b) { b = a + 0.05; if (f(a) * f(b) <= 0) { for (let k = 0; k < 200; k++) { const m = (a + b) / 2; if (f(a) * f(m) <= 0) b = m; else a = m; } return (a + b) / 2; } }
  return NUM;
}
const day = (y: number, m: number, d: number) => { const n = Math.floor(Date.UTC(y < 1900 ? y + 1900 : y, m - 1, d) / 86400000) + 25569; return n < 61 ? n - 1 : n; };

type Args = Fn[];
interface Call { a: Args; at: At; arr: boolean }
const val = (q: Call, i: number): Scalar => single(q.a[i](q.at, q.arr), q.at);
const nval = (q: Call, i: number, d?: number): number | XlError => (i < q.a.length ? num(val(q, i)) : d === undefined ? VALUE : d);
const block = (q: Call, i: number, arr = q.arr): Arr => { const v = q.a[i](q.at, arr); return v instanceof Arr ? v : new Arr(1, 1, () => v); };
/** The numbers of a list of arguments: text and yes/no inside cells are skipped, typed ones count. */
function numbers(q: Call): number[] | XlError {
  const out: number[] = [];
  for (const f of q.a) { const v = f(q.at, q.arr); if (v instanceof Arr) { for (const x of each(v)) { if (x instanceof XlError) return x; if (typeof x === 'number') out.push(x); } } else { const n = num(v); if (typeof n !== 'number') return n; out.push(n); } }
  return out;
}
const over = (f: (n: number[]) => Scalar) => (q: Call): Scalar => { const n = numbers(q); return n instanceof XlError ? n : f(n); };
const math = (f: (...n: number[]) => Scalar, d: Array<number | undefined> = [undefined]) => (q: Call): Scalar => { const n: number[] = []; for (let i = 0; i < d.length; i++) { const x = nval(q, i, d[i]); if (typeof x !== 'number') return x; n.push(x); } const z = f(...n); return typeof z === 'number' && !Number.isFinite(z) ? NUM : z; };
const word = (f: (s: string, n: number, m: number) => Scalar, d: Array<number | undefined> = []) => (q: Call): Scalar => { const s = val(q, 0); if (s instanceof XlError) return s; const n: number[] = []; for (let i = 0; i < d.length; i++) { const x = nval(q, i + 1, d[i]); if (typeof x !== 'number') return x; n.push(Math.trunc(x)); } return f(str(s), n[0], n[1]); };
const sum = (n: number[]) => n.reduce((a, b) => a + b, 0);
/** Positions of the first range where every condition holds. */
function where(q: Call, from: number): Array<[number, number]> | XlError {
  const tests: Array<{ m: Arr; ok: (v: Scalar) => boolean }> = []; for (let i = from; i + 1 < q.a.length; i += 2) tests.push({ m: block(q, i), ok: criterion(val(q, i + 1)) });
  const { rows, cols } = tests[0].m; if (tests.some((t) => t.m.rows !== rows || t.m.cols !== cols)) return VALUE;
  const out: Array<[number, number]> = []; for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (tests.every((t) => t.ok(t.m.get(r, c)))) out.push([r, c]); return out;
}
function picked(m: Arr, at: Array<[number, number]>): number[] | XlError { const out: number[] = []; for (const [r, c] of at) { const v = m.get(r, c); if (v instanceof XlError) return v; if (typeof v === 'number') out.push(v); } return out; }
/** SUMIF may name a smaller block to add up: it takes the shape of the block it tests. */
const same = (m: Arr, as: Arr, env: Env) => (m instanceof Ref && (m.rows !== as.rows || m.cols !== as.cols) ? env.range(m.s, m.r, m.c, m.r + as.rows - 1, m.c + as.cols - 1) : m);
const mean = (n: number[] | XlError): Scalar => (n instanceof XlError ? n : n.length ? sum(n) / n.length : DIV0);
const add = (n: number[] | XlError): Scalar => (n instanceof XlError ? n : sum(n));
function lookup(q: Call, down: boolean): Scalar {
  const k = val(q, 0), m = block(q, 1), i = nval(q, 2), near = q.a.length > 3 ? bool(val(q, 3)) : true; if (isErr(k)) return k; if (typeof i !== 'number') return i; if (typeof near !== 'boolean') return near;
  const n = down ? m.rows : m.cols, g = (x: number, y: number) => (down ? m.get(x, y) : m.get(y, x)); if (i < 1 || i > (down ? m.cols : m.rows)) return REF;
  let hit = -1; for (let x = 0; x < n; x++) { const v = g(x, 0); if (v === null || v instanceof XlError || rank(v) !== rank(k ?? 0)) continue; const d = order(v, k); if (near ? d <= 0 : d === 0) { hit = x; if (!near) break; } }
  return hit < 0 ? NA : g(hit, Math.trunc(i) - 1);
}

const FN: Record<string, (q: Call, env: Env) => Val> = {
  SUM: over(sum), MAX: over((n) => (n.length ? n.reduce((a, b) => Math.max(a, b)) : 0)), MIN: over((n) => (n.length ? n.reduce((a, b) => Math.min(a, b)) : 0)), AVERAGE: over((n) => mean(n)),
  COUNT: (q) => { let k = 0; for (const f of q.a) { const v = f(q.at, q.arr); if (v instanceof Arr) { for (const x of each(v)) if (typeof x === 'number') k++; } else if (typeof num(v) === 'number') k++; } return k; },
  COUNTA: (q) => { let k = 0; for (const f of q.a) { const v = f(q.at, q.arr); if (v instanceof Arr) { for (const x of each(v)) if (x !== null) k++; } else k++; } return k; },
  IF: (q) => {
    const t = q.a[0](q.at, q.arr);
    if (q.arr && t instanceof Arr && t.rows * t.cols > 1) { const y = q.a[1](q.at, true), n = q.a[2] ? q.a[2](q.at, true) : false, whole = (v: Val) => (v instanceof Arr && v.rows * v.cols > 1 ? v : new Arr(t.rows, t.cols, () => (v instanceof Arr ? v.get(0, 0) : v))), Y = whole(y), N = whole(n); return new Arr(t.rows, t.cols, (r, c) => { const b = bool(t.get(r, c)); return isErr(b) ? b : (b ? Y : N).get(r, c); }); }
    const b = bool(single(t, q.at)); return isErr(b) ? b : b ? (q.a[1] ? q.a[1](q.at, q.arr) : true) : q.a[2] ? q.a[2](q.at, q.arr) : false;
  },
  IFERROR: (q) => { const v = q.a[0](q.at, q.arr), s = v instanceof Arr && q.arr && v.rows * v.cols > 1 ? null : single(v, q.at); return s instanceof XlError ? q.a[1](q.at, q.arr) : v; },
  CHOOSE: (q) => { const i = nval(q, 0); return typeof i !== 'number' ? i : i < 1 || i >= q.a.length ? VALUE : q.a[Math.trunc(i)](q.at, q.arr); },
  AND: (q) => { let ok = true; for (const f of q.a) { const v = f(q.at, q.arr); for (const x of v instanceof Arr ? each(v) : [v]) { if (v instanceof Arr && (x === null || typeof x === 'string')) continue; const b = bool(x); if (isErr(b)) return b; if (!b) ok = false; } } return ok; },
  OR: (q) => { let ok = false; for (const f of q.a) { const v = f(q.at, q.arr); for (const x of v instanceof Arr ? each(v) : [v]) { if (v instanceof Arr && (x === null || typeof x === 'string')) continue; const b = bool(x); if (isErr(b)) return b; if (b) ok = true; } } return ok; },
  NOT: (q) => { const b = bool(val(q, 0)); return isErr(b) ? b : !b; },
  SUMPRODUCT: (q) => { const m = q.a.map((_f, i) => block(q, i, true)); if (m.some((x) => x.rows !== m[0].rows || x.cols !== m[0].cols)) return VALUE; let t = 0; for (let r = 0; r < m[0].rows; r++) for (let c = 0; c < m[0].cols; c++) { let p = 1; for (const x of m) { const v = x.get(r, c); if (v instanceof XlError) return v; p *= typeof v === 'number' ? v : 0; } t += p; } return t; },
  INDEX: (q, env) => {
    const m = block(q, 0, true), a = nval(q, 1, 0), b = nval(q, 2, 0); if (typeof a !== 'number') return a; if (typeof b !== 'number') return b;
    let r = Math.trunc(a), c = Math.trunc(b); if (q.a.length < 3 && m.rows === 1 && m.cols > 1) { c = r; r = 1; } if (r < 0 || c < 0) return VALUE; if (r > m.rows || c > m.cols) return REF;
    const r1 = r ? r - 1 : 0, c1 = c ? c - 1 : 0, rows = r ? 1 : m.rows, cols = c ? 1 : m.cols; return m instanceof Ref ? env.range(m.s, m.r + r1, m.c + c1, m.r + r1 + rows - 1, m.c + c1 + cols - 1) : rows === 1 && cols === 1 ? m.get(r1, c1) : new Arr(rows, cols, (y, x) => m.get(y + r1, x + c1));
  },
  MATCH: (q) => {
    const k = val(q, 0), m = block(q, 1), t = nval(q, 2, 1); if (k instanceof XlError) return k; if (typeof t !== 'number') return t; const all = [...each(m)];
    if (t === 0) { const ok = typeof k === 'string' && /[*?~]/.test(k) ? criterion(k) : (v: Scalar) => v !== null && !(v instanceof XlError) && rank(v) === rank(k ?? 0) && order(v, k) === 0; const i = all.findIndex(ok); return i < 0 ? NA : i + 1; }
    let hit = -1; for (let i = 0; i < all.length; i++) { const v = all[i]; if (v === null || v instanceof XlError || rank(v) !== rank(k ?? 0)) continue; const d = order(v, k); if (t > 0 ? d <= 0 : d >= 0) hit = i; else break; } return hit < 0 ? NA : hit + 1;
  },
  VLOOKUP: (q) => lookup(q, true), HLOOKUP: (q) => lookup(q, false),
  SUMIF: (q, env) => { const w = where({ ...q, a: q.a.slice(0, 2) }, 0); return w instanceof XlError ? w : add(picked(q.a[2] ? same(block(q, 2), block(q, 0), env) : block(q, 0), w)); },
  AVERAGEIF: (q, env) => { const w = where({ ...q, a: q.a.slice(0, 2) }, 0); return w instanceof XlError ? w : mean(picked(q.a[2] ? same(block(q, 2), block(q, 0), env) : block(q, 0), w)); },
  COUNTIF: (q) => { const w = where(q, 0); return w instanceof XlError ? w : w.length; }, COUNTIFS: (q) => { const w = where(q, 0); return w instanceof XlError ? w : w.length; },
  SUMIFS: (q) => { const w = where(q, 1); return w instanceof XlError ? w : add(picked(block(q, 0), w)); }, AVERAGEIFS: (q) => { const w = where(q, 1); return w instanceof XlError ? w : mean(picked(block(q, 0), w)); },
  ROUND: math((x, d) => round(x, Math.trunc(d), 'near'), [undefined, undefined]), ROUNDDOWN: math((x, d) => round(x, Math.trunc(d), 'down'), [undefined, 0]), ROUNDUP: math((x, d) => round(x, Math.trunc(d), 'up'), [undefined, 0]),
  ABS: math((x) => Math.abs(x)), INT: math((x) => Math.floor(digits15(x))), SQRT: math((x) => (x < 0 ? NUM : Math.sqrt(x))), MOD: math((x, d) => (d === 0 ? DIV0 : x - d * Math.floor(x / d)), [undefined, undefined]),
  DATE: math((y, m, d) => day(Math.trunc(y), Math.trunc(m), Math.trunc(d)), [undefined, undefined, undefined]),
  YEAR: math((n) => serialDate(n).getUTCFullYear()), MONTH: math((n) => serialDate(n).getUTCMonth() + 1), DAY: math((n) => serialDate(n).getUTCDate()),
  EDATE: math((n, m) => { const d = serialDate(Math.trunc(n)), y = d.getUTCFullYear(), k = d.getUTCMonth() + Math.trunc(m), last = new Date(Date.UTC(y, k + 1, 0)).getUTCDate(); return day(y, k + 1, Math.min(d.getUTCDate(), last)); }, [undefined, undefined]),
  EOMONTH: math((n, m) => { const d = serialDate(Math.trunc(n)); return day(d.getUTCFullYear(), d.getUTCMonth() + Math.trunc(m) + 2, 0); }, [undefined, undefined]),
  IRR: (q) => { const m = block(q, 0), g = nval(q, 1, 0.1), v: number[] = []; if (typeof g !== 'number') return g; for (const x of each(m)) { if (x instanceof XlError) return x; if (typeof x === 'number') v.push(x); } return irr(v, g); },
  NPV: (q) => { const r = nval(q, 0), n = numbers({ ...q, a: q.a.slice(1) }); return typeof r !== 'number' ? r : n instanceof XlError ? n : n.reduce((s, x, i) => s + x / (1 + r) ** (i + 1), 0); },
  TEXT: (q) => { const v = val(q, 0), f = val(q, 1); return v instanceof XlError ? v : f instanceof XlError ? f : formatValue(v ?? 0, str(f)).text; },
  LEFT: word((s, n) => (n < 0 ? VALUE : s.slice(0, n)), [1]), RIGHT: word((s, n) => (n < 0 ? VALUE : n ? s.slice(-n) : ''), [1]), MID: word((s, a, n) => (a < 1 || n < 0 ? VALUE : s.slice(a - 1, a - 1 + n)), [undefined, undefined]), LEN: word((s) => s.length), TRIM: word((s) => s.trim().replace(/ +/g, ' ')), UPPER: word((s) => s.toUpperCase()), LOWER: word((s) => s.toLowerCase()),
  FIND: (q) => { const a = val(q, 0), b = val(q, 1), n = nval(q, 2, 1); if (a instanceof XlError) return a; if (b instanceof XlError) return b; if (typeof n !== 'number') return n; const i = str(b).indexOf(str(a), n - 1); return i < 0 ? VALUE : i + 1; },
  N: (q) => { const v = val(q, 0); return typeof v === 'number' || v instanceof XlError ? v : v === true ? 1 : 0; },
  VALUE: (q) => { const v = val(q, 0); return v === '' ? VALUE : num(v); },
  _LONGTEXT: (q) => { let s = ''; for (let i = 0; i < q.a.length; i++) { const v = val(q, i); if (v instanceof XlError) return v; s += str(v); } return s; },
  COLUMNS: (q) => block(q, 0).cols, ROWS: (q) => block(q, 0).rows,
  ROW: (q) => { if (!q.a.length) return q.at.r + 1; const m = block(q, 0); return m instanceof Ref ? m.r + 1 : VALUE; }, COLUMN: (q) => { if (!q.a.length) return q.at.c + 1; const m = block(q, 0); return m instanceof Ref ? m.c + 1 : VALUE; },
  ISNUMBER: (q) => typeof val(q, 0) === 'number', ISTEXT: (q) => typeof val(q, 0) === 'string', ISBLANK: (q) => val(q, 0) === null, ISERROR: (q) => isErr(val(q, 0)), NA: () => NA, TRUE: () => true, FALSE: () => false
};
FN.CONCAT = FN.CONCATENATE = FN._LONGTEXT;

interface Env { sheet: (name: string) => number; range: (s: number, r1: number, c1: number, r2: number, c2: number) => Ref }
const TOKEN = /\s*(?:("(?:[^"]|"")*")|((?:\d+\.?\d*|\.\d+)(?:E[+-]?\d+)?)(?![\w!])|(#(?:N\/A|VALUE!|DIV\/0!|REF!|NUM!|NAME\?|NULL!))|((?:'(?:[^']|'')+'|[A-Za-z_\u00C0-\uFFFF][\w.\u00C0-\uFFFF]*)!)?(\$?[A-Z]{1,3}\$?\d{1,7})(?::(\$?[A-Z]{1,3}\$?\d{1,7}))?(?![\w.(!:])|([A-Za-z_][\w.]*)(\()|(TRUE|FALSE)\b|(<=|>=|<>|[-+*/^&=<>%(),]))/iy;
interface Tok { k: 'str' | 'num' | 'err' | 'ref' | 'fn' | 'bool' | 'op'; t: string; sheet?: string; to?: string }
export class Unsupported extends Error {}
function lex(f: string): Tok[] {
  const out: Tok[] = []; TOKEN.lastIndex = 0; const end = f.trimEnd().length;
  while (TOKEN.lastIndex < end) {
    const m = TOKEN.exec(f); if (!m) throw new Unsupported('syntax');
    if (m[1]) out.push({ k: 'str', t: m[1].slice(1, -1).replace(/""/g, '"') }); else if (m[2]) out.push({ k: 'num', t: m[2] }); else if (m[3]) out.push({ k: 'err', t: m[3] });
    else if (m[5]) out.push({ k: 'ref', t: m[5].toUpperCase(), to: m[6]?.toUpperCase(), sheet: m[4]?.slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'") }); else if (m[7]) out.push({ k: 'fn', t: m[7].toUpperCase() }); else if (m[9]) out.push({ k: 'bool', t: m[9].toUpperCase() }); else out.push({ k: 'op', t: m[10] });
  }
  return out;
}
const POWER: Record<string, number> = { '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4, '^': 5 };
function compile(f: string, own: number, env: Env): Fn {
  const t = lex(f); let i = 0; const is = (x: string) => t[i]?.k === 'op' && t[i].t === x, want = (x: string) => { if (!is(x)) throw new Unsupported('syntax'); i++; };
  function atom(): Fn {
    const q = t[i++]; if (!q) throw new Unsupported('syntax');
    let v: Fn;
    if (q.k === 'str') v = () => q.t; else if (q.k === 'num') { const n = Number(q.t); v = () => n; } else if (q.k === 'bool') { const b = q.t === 'TRUE'; v = () => b; } else if (q.k === 'err') { const e = new XlError(q.t); v = () => e; }
    else if (q.k === 'ref') { const s = q.sheet === undefined ? own : env.sheet(q.sheet), a = parseAddr(q.t), b = q.to ? parseAddr(q.to) : a; if (s < 0) throw new Unsupported('sheet'); const ref = env.range(s, Math.min(a.r, b.r), Math.min(a.c, b.c), Math.max(a.r, b.r), Math.max(a.c, b.c)); v = () => ref; }
    else if (q.k === 'fn') {
      const fn = Object.prototype.hasOwnProperty.call(FN, q.t) ? FN[q.t] : null; if (!fn) throw new Unsupported(q.t); const a: Args = [];
      if (!is(')')) for (;;) { a.push(is(',') || is(')') ? () => null : expr(0)); if (is(',')) { i++; continue; } break; } want(')'); v = (at, arr) => fn({ a, at, arr }, env);
    }
    else if (q.t === '(') { v = expr(0); want(')'); }
    else if (q.t === '-' || q.t === '+') { const x = expr(5, true); v = q.t === '+' ? x : (at, arr) => { const y = x(at, arr); return spread(arr ? y : single(y, at), null, (z) => { const n = num(z); return typeof n === 'number' ? -n : n; }); }; }
    else throw new Unsupported('syntax');
    while (is('%')) { i++; const x = v; v = (at, arr) => { const y = x(at, arr); return spread(arr ? y : single(y, at), null, (z) => { const n = num(z); return typeof n === 'number' ? n / 100 : n; }); }; }
    return v;
  }
  function expr(min: number, sign = false): Fn {
    let l = atom(); if (sign) return l;   // the minus in front binds tighter than anything, ^ included
    while (t[i]?.k === 'op' && POWER[t[i].t] > min) { const op = t[i++].t, a = l, b = expr(POWER[op]); l = (at, arr) => { const x = a(at, arr), y = b(at, arr); return arr ? spread(x, y, (p, q) => op2(op, p, q)) : op2(op, single(x, at), single(y, at)); }; }
    return l;
  }
  const out = expr(0); if (i < t.length) throw new Unsupported('syntax'); return out;
}

export interface Edit { sheet: string; at: string; v: number | string | boolean }
export interface Changed { sheet: number; r: number; c: number }
export interface Calc {
  /** Formulas checked against the values Excel stored; `wrong` names the cells that did not come out the same. */
  checked: number; wrong: string[];
  edits: () => Array<Edit & { was: Cell['v'] }>; set: (e: Edit[]) => void; clear: () => void;
  /** Cells whose value is not the file's: the edited inputs and every figure that moved with them. */
  changed: () => Changed[]; before: (s: number, r: number, c: number) => Cell['v'] | undefined;
}
const K = (r: number, c: number) => r * 16384 + c;

export function openCalc(wb: Workbook): Calc {
  const sheets: SheetData[] = wb.sheets.map((_s, i) => wb.sheet(i)), byName = new Map(wb.sheets.map((s, i) => [s.name.toLowerCase(), i]));
  const memo = sheets.map(() => new Map<number, Scalar>()), busy = new Set<string>(), jobs: Array<{ s: number; q: Cell; f: Fn; arr: boolean }> = [], jobAt = sheets.map(() => new Map<number, number>());
  const read = (s: number, r: number, c: number): Scalar => {
    const j = jobAt[s].get(K(r, c)); if (j === undefined) { const q = sheets[s].cells.get(r)?.get(c); return !q ? null : q.err ? new XlError(String(q.v)) : q.v; }
    const k = K(r, c), hit = memo[s].get(k); if (hit !== undefined) return hit;
    const id = s + ':' + k; if (busy.has(id)) throw new Unsupported('circular'); busy.add(id);
    const v = single(jobs[j].f({ s, r, c }, jobs[j].arr), { s, r, c }) ?? 0; busy.delete(id); memo[s].set(k, v); return v;
  };
  const env: Env = { sheet: (n) => byName.get(n.toLowerCase()) ?? -1, range: (s, r1, c1, r2, c2) => new Ref(s, r1, c1, r2 - r1 + 1, c2 - c1 + 1, (r, c) => read(s, r1 + r, c1 + c)) };
  const wrong: string[] = [], name = (s: number, q: { r: number; c: number }) => `${sheets[s].name}!${addr(q.r, q.c)}`;
  sheets.forEach((d, s) => { for (const row of d.cells.values()) for (const q of row.values()) if (q.f !== undefined) { try { jobs.push({ s, q, f: compile(q.f, s, env), arr: !!q.arr }); jobAt[s].set(K(q.r, q.c), jobs.length - 1); } catch (e) { wrong.push(`${name(s, q)} (${e instanceof Error ? e.message : 'syntax'})`); } } });
  const run = (): Scalar[] => { memo.forEach((m) => m.clear()); return jobs.map((j) => { try { return read(j.s, j.q.r, j.q.c); } catch (e) { busy.clear(); return new XlError(e instanceof Unsupported ? '#' + e.message : '#STACK'); } }); };
  const file = jobs.map((j) => ({ v: j.q.v, err: j.q.err })), base = run();
  const near = (a: Scalar, v: Cell['v'], err?: boolean) => (a instanceof XlError ? !!err && a.code === v : typeof a === 'number' ? typeof v === 'number' && Math.abs(a - v) <= 1e-9 * Math.max(1, Math.abs(v)) : a === (v ?? ''));
  jobs.forEach((j, i) => { if (!near(base[i], file[i].v, file[i].err)) wrong.push(name(j.s, j.q)); });
  const inputs = new Map<string, { s: number; q: Cell; was: Cell['v']; runs: Cell['runs'] }>(), moved = new Set<number>();
  function recalc() {
    const now = run(); moved.clear();
    jobs.forEach((j, i) => { const v = now[i], b = base[i], eq = v instanceof XlError ? b instanceof XlError && b.code === v.code : v === b; if (eq) { j.q.v = file[i].v; j.q.err = file[i].err; } else { j.q.v = v instanceof XlError ? v.code : v; j.q.err = v instanceof XlError || undefined; moved.add(i); } });
  }
  return {
    checked: jobs.length, wrong,
    edits: () => [...inputs.values()].map((x) => ({ sheet: sheets[x.s].name, at: addr(x.q.r, x.q.c), v: x.q.v as Edit['v'], was: x.was })),
    set(list) {
      for (const e of list) {
        const s = env.sheet(e.sheet), p = parseAddr(e.at), q = sheets[s]?.cells.get(p.r)?.get(p.c); if (!q || q.f !== undefined) continue;
        const id = s + '!' + e.at, old = inputs.get(id) || { s, q, was: q.v, runs: q.runs }; q.v = e.v; q.runs = undefined;
        if (e.v === old.was) { q.runs = old.runs; inputs.delete(id); } else inputs.set(id, old);
      }
      recalc();
    },
    clear() { for (const x of inputs.values()) { x.q.v = x.was; x.q.runs = x.runs; } inputs.clear(); recalc(); },
    changed: () => [...[...inputs.values()].map((x) => ({ sheet: x.s, r: x.q.r, c: x.q.c })), ...[...moved].map((i) => ({ sheet: jobs[i].s, r: jobs[i].q.r, c: jobs[i].q.c }))],
    before(s, r, c) { const x = inputs.get(s + '!' + addr(r, c)); if (x) return x.was; const i = jobAt[s].get(K(r, c)); return i !== undefined && moved.has(i) ? file[i].v : undefined; }
  };
}

/** The values a cell's drop-down list offers, or null when it has none. */
export function choices(wb: Workbook, s: number, r: number, c: number): Array<number | string | boolean> | null {
  const d = wb.sheet(s), l = d.lists.find((x) => x.boxes.some((b) => r >= b.r1 && r <= b.r2 && c >= b.c1 && c <= b.c2)); if (!l) return null;
  if (l.from.startsWith('"')) { const code = wb.style(d.cells.get(r)?.get(c)?.s ?? 0).code; return l.from.slice(1, -1).replace(/""/g, '"').split(',').map((x) => typed(x, code) ?? x.trim()); }
  const m = /^=?(?:('(?:[^']|'')+'|[^!':]+)!)?(\$?[A-Z]{1,3}\$?\d+)(?::(\$?[A-Z]{1,3}\$?\d+))?$/.exec(l.from); if (!m) return null;
  const at = m[1] ? wb.sheets.findIndex((x) => x.name === m[1].replace(/^'|'$/g, '').replace(/''/g, "'")) : s, a = parseAddr(m[2]), b = m[3] ? parseAddr(m[3]) : a; if (at < 0) return null;
  const out: Array<number | string | boolean> = []; for (let y = a.r; y <= b.r; y++) for (let x = a.c; x <= b.c; x++) { const v = wb.sheet(at).cells.get(y)?.get(x)?.v; if (v !== null && v !== undefined && v !== '') out.push(v); } return out;
}

/** What a person types into a cell, read the way Excel would for that cell's format. */
export function typed(t: string, code: string, date1904 = false): number | null {
  const s = t.trim(), pct = /%/.test(code.replace(/"[^"]*"|\\./g, '')), dated = /[ymd]/i.test(code.replace(/"[^"]*"|\\.|\[[^\]]*\]|general/gi, ''));
  if (dated) { const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s); if (!m) return null; const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))); return d.getUTCMonth() !== Number(m[2]) - 1 ? null : day(Number(m[1]), Number(m[2]), Number(m[3])) - (date1904 ? 1462 : 0); }
  const neg = /^\(.*\)$/.test(s), n = num(neg ? s.slice(1, -1) : s); if (s === '' || typeof n !== 'number' || !Number.isFinite(n)) return null;
  return digits15((neg ? -n : n) / (pct && !/%/.test(s) ? 100 : 1));
}
/** The same the other way: what stands in the box when a cell is opened for a change. */
export function editable(v: number, code: string): string {
  const x = code.replace(/"[^"]*"|\\./g, ''); if (/[ymd]/i.test(x.replace(/\[[^\]]*\]|general/gi, ''))) return serialDate(v).toISOString().slice(0, 10);
  return /%/.test(x) ? String(digits15(v * 100)) + '%' : String(digits15(v));
}
