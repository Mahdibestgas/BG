import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { addr, type Workbook } from './read';
import type { Changed } from './calc';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/**
 * The same file with other figures in it. Only the values of the cells named are written; every formula, style, width,
 * picture, note and drop-down stays exactly as it was. Excel is asked to recalculate once when it opens the file.
 */
export function patch(data: Uint8Array, wb: Workbook, cells: Changed[]): Uint8Array {
  const zip = unzipSync(data);
  for (const s of new Set(cells.map((c) => c.sheet))) {
    const d = wb.sheet(s), path = wb.sheets[s].path, todo = new Map(cells.filter((c) => c.sheet === s).map((c) => [addr(c.r, c.c), d.cells.get(c.r)!.get(c.c)!])), xml = strFromU8(zip[path]);
    const out = xml.replace(/<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g, (whole, a: string | undefined, kids: string | undefined) => {
      const at = /\sr="([A-Z]+\d+)"/.exec(a || '')?.[1], q = at && todo.get(at); if (!q) return whole; todo.delete(at);
      const f = /<f(?:\s[^>]*?)?(?:\/>|>[\s\S]*?<\/f>)/.exec(kids || '')?.[0] || '', v = q.v, t = q.err ? 'e' : typeof v === 'boolean' ? 'b' : typeof v === 'string' ? (f ? 'str' : 'inlineStr') : '';
      const body = v === null ? '' : t === 'inlineStr' ? `<is><t xml:space="preserve">${esc(String(v))}</t></is>` : `<v>${t === 'b' ? (v ? 1 : 0) : typeof v === 'string' ? esc(v) : v}</v>`;
      return `<c${(a || '').replace(/\st="[^"]*"/, '').trimEnd()}${t ? ` t="${t}"` : ''}>${f}${body}</c>`;
    });
    if (todo.size) throw new Error('cell_missing');
    zip[path] = strToU8(out);
  }
  const main = strFromU8(zip['xl/workbook.xml']);
  zip['xl/workbook.xml'] = strToU8(/fullCalcOnLoad="1"/.test(main) ? main : /<calcPr/.test(main) ? main.replace(/<calcPr/, '<calcPr fullCalcOnLoad="1"') : main.replace(/<\/workbook>/, '<calcPr fullCalcOnLoad="1"/></workbook>'));
  return zipSync(zip, { level: 6 });
}
