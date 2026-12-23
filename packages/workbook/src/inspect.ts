/** What the server checks before it keeps an uploaded file: it reads only the zip's directory and unpacks nothing. */
export interface Inspection { ok: boolean; error?: 'not_xlsx' | 'has_macros' | 'too_big_inside'; parts: number; unpacked: number; sheets: number }

const MAX_PARTS = 3000, MAX_UNPACKED = 250 * 1024 * 1024;

export function inspect(data: Uint8Array): Inspection {
  const bad = (error: Inspection['error'], parts = 0, unpacked = 0): Inspection => ({ ok: false, error, parts, unpacked, sheets: 0 });
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 100 || v.getUint32(0, true) !== 0x04034b50) return bad('not_xlsx');
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 22 - 65535); i--) if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) return bad('not_xlsx');
  const parts = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true), unpacked = 0;
  if (parts > MAX_PARTS) return bad('too_big_inside', parts);
  const names = new Set<string>(), dec = new TextDecoder();
  for (let i = 0; i < parts; i++) {
    if (at + 46 > data.length || v.getUint32(at, true) !== 0x02014b50) return bad('not_xlsx', parts);
    unpacked += v.getUint32(at + 24, true);
    const n = v.getUint16(at + 28, true);
    names.add(dec.decode(data.subarray(at + 46, at + 46 + n)));
    at += 46 + n + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  if (unpacked > MAX_UNPACKED) return bad('too_big_inside', parts, unpacked);
  if (!names.has('[Content_Types].xml') || !names.has('xl/workbook.xml')) return bad('not_xlsx', parts, unpacked);
  if ([...names].some((x) => /vbaProject\.bin$/i.test(x))) return bad('has_macros', parts, unpacked);
  return { ok: true, parts, unpacked, sheets: [...names].filter((x) => /^xl\/worksheets\/[^/]+\.xml$/.test(x)).length };
}
