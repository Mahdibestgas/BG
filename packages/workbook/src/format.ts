/** Excel number formats: a stored value and its format code in, the text Excel shows out. */
export interface Shown { text: string; color?: string }

type Tok = { k: 'lit' | 'num' | 'date' | 'at' | 'pct' | 'gen'; t: string };
interface Section { toks: Tok[]; color?: string; cond?: [string, number]; date: boolean }
const NAMED: Record<string, string> = { red: '#FF0000', blue: '#0000FF', green: '#00FF00', black: '#000000', white: '#FFFFFF', yellow: '#FFFF00', magenta: '#FF00FF', cyan: '#00FFFF' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const seen = new Map<string, Section[]>();

function parse(code: string): Section[] {
  const hit = seen.get(code); if (hit) return hit;
  const out: Section[] = []; let s: Section = { toks: [], date: false };
  const lit = (t: string) => { const l = s.toks[s.toks.length - 1]; if (l?.k === 'lit') l.t += t; else s.toks.push({ k: 'lit', t }); };
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c === ';') { out.push(s); s = { toks: [], date: false }; }
    else if (c === '"') { const e = code.indexOf('"', i + 1); lit(code.slice(i + 1, e < 0 ? undefined : e)); i = e < 0 ? code.length : e; }
    else if (c === '\\') lit(code[++i] ?? '');
    else if (c === '_') { i++; lit(' '); }
    else if (c === '*') i++;
    else if (c === '[') {
      const e = code.indexOf(']', i), x = code.slice(i + 1, e); i = e;
      const cond = /^(<=|>=|<>|<|>|=)(-?[\d.]+)$/.exec(x), cur = /^\$([^-]*)/.exec(x);
      if (cond) s.cond = [cond[1], Number(cond[2])]; else if (cur) lit(cur[1]); else if (NAMED[x.toLowerCase()]) s.color = NAMED[x.toLowerCase()];
      else if (/^[hms]+$/i.test(x)) { s.toks.push({ k: 'date', t: '[' + x.toLowerCase() + ']' }); s.date = true; }
    }
    else if (/^general/i.test(code.slice(i))) { s.toks.push({ k: 'gen', t: '' }); i += 6; }
    else if (c === '@') s.toks.push({ k: 'at', t: '@' });
    else if (c === '%') s.toks.push({ k: 'pct', t: '%' });
    else if (/[0#?]/.test(c) || (c === '.' && /[0#?]/.test(code[i + 1] || ''))) { const m = /^[0#?.,]+(E[+-][0#]+)?/i.exec(code.slice(i))!; s.toks.push({ k: 'num', t: m[0] }); i += m[0].length - 1; }
    else if (/^(am\/pm|a\/p)/i.test(code.slice(i))) { const m = /^(am\/pm|a\/p)/i.exec(code.slice(i))!; s.toks.push({ k: 'date', t: 'am/pm' }); s.date = true; i += m[0].length - 1; }
    else if (/[ymdhs]/i.test(c)) { const m = new RegExp('^' + c + '+', 'i').exec(code.slice(i))!; s.toks.push({ k: 'date', t: m[0].toLowerCase() }); s.date = true; i += m[0].length - 1; }
    else lit(c);
  }
  out.push(s); seen.set(code, out); return out;
}

/** Rounds half away from zero on the 15 digits Excel keeps, as decimal text. */
function fixed(x: number, d: number): string {
  const p = x.toPrecision(15);
  if (/e/i.test(p)) return x.toFixed(d);
  const [a, b = ''] = p.split('.');
  if (b.length <= d) return d ? a + '.' + b.padEnd(d, '0') : a;
  let n = BigInt(a + b.slice(0, d)); if (b[d] >= '5') n += 1n;
  const s = n.toString().padStart(d + 1, '0');
  return d ? s.slice(0, -d) + '.' + s.slice(-d) : s;
}
export function general(x: number): string {
  if (x === 0) return '0';
  const a = Math.abs(x), sign = x < 0 ? '-' : '';
  if (a >= 1e11 || a < 1e-9) { const [m, e] = a.toExponential(5).split('e'); return sign + m.replace(/\.?0+$/, '') + 'E' + (Number(e) < 0 ? '-' : '+') + String(Math.abs(Number(e))).padStart(2, '0'); }
  const whole = String(Math.trunc(a)).length, t = fixed(a, Math.max(0, Math.min(9, 10 - whole)));
  return sign + (t.includes('.') ? t.replace(/\.?0+$/, '') : t);
}
function number(a: number, pat: string): string {
  const exp = /E([+-])([0#]+)$/i.exec(pat);
  if (exp) { const body = pat.slice(0, exp.index), d = (body.split('.')[1] || '').length, [m, e] = a.toExponential(d).split('e'); return m + 'E' + (Number(e) < 0 ? '-' : exp[1] === '+' ? '+' : '') + String(Math.abs(Number(e))).padStart(exp[2].length, '0'); }
  const tail = /,+$/.exec(pat)?.[0].length || 0; let p = tail ? pat.slice(0, -tail) : pat;
  const dot = p.indexOf('.'), ip = dot < 0 ? p : p.slice(0, dot), fp = dot < 0 ? '' : p.slice(dot + 1);
  const scale = tail + (/,+$/.exec(ip)?.[0].length || 0), group = /[0#?],+[0#?]/.test(ip);
  const [i, f = ''] = fixed(a / 1000 ** scale, fp.length).split('.');
  const min = (ip.match(/0/g) || []).length; let w = i.replace(/^0+/, '').padStart(min, '0');
  if (group) w = w.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  let fr = f; for (let k = fp.length - 1; k >= 0 && fp[k] !== '0' && fr[k] === '0'; k--) fr = fr.slice(0, k);
  return w + (dot >= 0 ? '.' + fr : '');
}
/** Excel's day number as a UTC date (1900 calendar, with its 29 February 1900). */
export function serialDate(n: number, date1904 = false): Date { return new Date(Math.round((n + (date1904 ? 1462 : n < 60 ? 1 : 0) - 25569) * 86400) * 1000); }
function dateText(n: number, toks: Tok[], date1904: boolean): string {
  const d = serialDate(n, date1904), pm = toks.some((t) => t.t === 'am/pm'), dates = toks.filter((t) => t.k === 'date');
  const pad = (x: number, l: number) => String(x).padStart(l, '0');
  return toks.map((t) => {
    if (t.k !== 'date') return t.k === 'lit' ? t.t : t.k === 'num' && t.t.startsWith('.') ? '.' + '0'.repeat(t.t.length - 1) : '';
    const x = t.t, at = dates.indexOf(t), min = x[0] === 'm' && x.length < 3 && (/h/.test(dates[at - 1]?.t || '') || /^s/.test(dates[at + 1]?.t || ''));
    if (min) return pad(d.getUTCMinutes(), x.length);
    if (x === 'am/pm') return d.getUTCHours() < 12 ? 'AM' : 'PM';
    if (x[0] === '[') return x[1] === 'h' ? String(Math.floor(n * 24 + 1e-9)) : x[1] === 'm' ? String(Math.floor(n * 1440 + 1e-9)) : String(Math.round(n * 86400));
    if (x[0] === 'y') return x.length > 2 ? String(d.getUTCFullYear()) : pad(d.getUTCFullYear() % 100, 2);
    if (x[0] === 'm') return x.length > 4 ? MONTHS[d.getUTCMonth()][0] : x.length === 4 ? MONTHS[d.getUTCMonth()] : x.length === 3 ? MONTHS[d.getUTCMonth()].slice(0, 3) : pad(d.getUTCMonth() + 1, x.length);
    if (x[0] === 'd') return x.length > 3 ? DAYS[d.getUTCDay()] : x.length === 3 ? DAYS[d.getUTCDay()].slice(0, 3) : pad(d.getUTCDate(), x.length);
    if (x[0] === 'h') return pad(pm ? d.getUTCHours() % 12 || 12 : d.getUTCHours(), Math.min(2, x.length));
    return pad(d.getUTCSeconds(), Math.min(2, x.length));
  }).join('');
}

export function formatValue(v: string | number | boolean | null, code = 'General', date1904 = false): Shown {
  if (v === null || v === '') return { text: '' };
  if (typeof v === 'boolean') return { text: v ? 'TRUE' : 'FALSE' };
  const secs = parse(code), last = secs[secs.length - 1];
  // the last section belongs to text when it holds an @ (or is the fourth)
  const textSec = secs.length === 4 || (last.toks.some((t) => t.k === 'at')) ? last : null;
  if (typeof v === 'string') return textSec ? { text: textSec.toks.map((t) => (t.k === 'at' ? v : t.k === 'lit' ? t.t : '')).join(''), color: textSec.color } : { text: v };
  const nums = textSec && secs.length > 1 ? secs.slice(0, -1) : secs;
  let s = nums[0], a = v;
  const holds = (c: [string, number]) => ({ '<': v < c[1], '>': v > c[1], '=': v === c[1], '<=': v <= c[1], '>=': v >= c[1], '<>': v !== c[1] })[c[0]];
  let sign = v < 0;
  if (nums.some((x) => x.cond)) { s = nums.find((x) => !x.cond || holds(x.cond)) || nums[nums.length - 1]; a = Math.abs(v); }
  else if (v < 0 && nums.length > 1) { s = nums[1]; a = -v; sign = false; }
  else if (v === 0 && nums.length > 2) s = nums[2];
  if (s.date) return v < 0 ? { text: '########' } : { text: dateText(v, s.toks, date1904), color: s.color };
  a = Math.abs(a);
  if (s.toks.some((t) => t.k === 'pct')) a *= 100 ** s.toks.filter((t) => t.k === 'pct').length;
  if (!s.toks.length) return { text: '', color: s.color };
  const text = s.toks.map((t) => (t.k === 'num' ? number(a, t.t) : t.k === 'gen' || t.k === 'at' ? general(a) : t.t)).join('');
  return { text: (sign && s.toks.some((t) => t.k === 'num' || t.k === 'gen' || t.k === 'at') ? '-' : '') + text, color: s.color };
}
