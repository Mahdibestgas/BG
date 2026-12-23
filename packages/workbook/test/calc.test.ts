// The calculation against results Excel gives, and the changed file against the one it came from. All figures are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { choices, editable, openCalc, openWorkbook, patch, typed } from '../src/index';

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
type V = number | string | boolean; type C = V | [f: string, v: V, array?: true];
const cell = (at: string, x: C) => { const [f, v, arr] = Array.isArray(x) ? x : [null, x], err = typeof v === 'string' && v[0] === '#', t = err ? 'e' : typeof v === 'string' ? 'str' : typeof v === 'boolean' ? 'b' : ''; return `<c r="${at}" s="1"${t ? ` t="${t}"` : ''}>${f === null ? '' : `<f${arr ? ` t="array" ref="${at}"` : ''}>${esc(f)}</f>`}<v>${typeof v === 'boolean' ? Number(v) : typeof v === 'string' ? esc(v) : v}</v></c>`; };
const sheet = (cells: Record<string, C>, tail = '') => { const rows = new Map<number, string[]>(); for (const [k, v] of Object.entries(cells)) { const r = Number(/\d+/.exec(k)![0]); rows.set(r, [...(rows.get(r) || []), cell(k, v)]); } return `<worksheet><sheetData>${[...rows].sort((a, b) => a[0] - b[0]).map(([r, c]) => `<row r="${r}">${c.join('')}</row>`).join('')}</sheetData>${tail}</worksheet>`; };
const book = (one: string, two = sheet({ A1: 1 })) => zipSync(Object.fromEntries(Object.entries({
  '[Content_Types].xml': '<Types/>', 'xl/workbook.xml': '<workbook><sheets><sheet name="Main" sheetId="1" r:id="rId1"/><sheet name="In put" sheetId="2" r:id="rId2"/></sheets><calcPr calcId="1"/></workbook>',
  'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
  'xl/styles.xml': '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="0"/></cellXfs></styleSheet>', 'xl/worksheets/sheet1.xml': one, 'xl/worksheets/sheet2.xml': two
}).map(([k, v]) => [k, strToU8(v)])));

test('formulas give what Excel gives', () => {
  const data: Record<string, C> = { A1: 10, A2: -4, A3: 'Riyadh', A4: 0.5, B1: 'Riyadh', B2: 'Jeddah', B3: 'riyadh', C1: 100, C2: 200, C3: 300, D1: -1000, E1: 400, F1: 500, G1: 600, H1: 46000 };
  const f: Array<[string, V, true?]> = [
    ['-2^2', 4], ['2+3*4%', 2.12], ['"a"&1/3', 'a0.333333333333333'], ['1/0', '#DIV/0!'], ['IFERROR(1/0,"n/a")', 'n/a'], ['0.1+0.2-0.3', 0], ['(0.1+0.2)=0.3', true], ['"ABC"="abc"', true], ['A3>99', true],
    ['SUM(A1:A4)', 6.5], ['SUM(A1:A3,"3",TRUE)', 10], ['A3+1', '#VALUE!'], ['AVERAGE(C1:C3)', 200], ['MAX(A1:A4)-MIN(A1:A4)', 14], ['ROUND(2.675,2)', 2.68], ['ROUND(-1250,-2)', -1300], ['ROUNDDOWN(-2.79,1)', -2.7], ['ROUND(1.005,2)', 1.01],
    ['SUMIF(B1:B3,"riyadh",C1)', 400], ['SUMIFS(C1:C3,B1:B3,"R*",C1:C3,">100")', 300], ['COUNTIF(C1:C3,"<>200")', 2], ['AVERAGEIF(B1:B3,"Riyadh",C1:C3)', 200], ['AVERAGEIF(B1:B3,"x",C1:C3)', '#DIV/0!'],
    ['INDEX(C1:C3,MATCH("jeddah",B1:B3,0))', 200], ['MATCH(250,C1:C3)', 2], ['MATCH("x",B1:B3,0)', '#N/A'], ['SUM(INDEX(A1:C3,0,3))', 600], ['CHOOSE(2,1/0,"b")', 'b'], ['SUMPRODUCT(--(C1:C3>150),C1:C3)', 500], ['SUMPRODUCT((B1:B3="Riyadh")*C1:C3)', 400],
    ['MATCH(TRUE,INDEX(C1:C3>=200,0),0)', 2], ['SUM(IF(C1:C3>150,C1:C3,0))', 500, true], ['IRR(D1:G1)', 0.21648389], ['TEXT(0.256,"0%")&" "&TEXT(1234.5,"#,##0.0")', '26% 1,234.5'], ['YEAR(H1)*100+MONTH(H1)', 202512], ['DATE(2027,14,1)', 46784], ['EOMONTH(DATE(2028,1,31),1)', 46812],
    ['LEFT("Gas (KSA)",FIND(" (","Gas (KSA)")-1)', 'Gas'], ['MID("abcdef",2,3)', 'bcd'], ['VALUE("12.5%")', 0.125], ['Z99', 0], ['Z99=""', true], ["'In put'!A1+1", 2], ['N("x")+N(TRUE)', 1], ['AND(A1>0,A2<0)', true], ['COLUMNS(A1:D1)', 4]
  ];
  f.forEach(([x, v, arr], i) => { data['J' + (i + 1)] = [x, v, arr] as C; });
  const w = openWorkbook(book(sheet(data))), irr = f.findIndex((x) => x[0].startsWith('IRR')) + 1, bad = openCalc(w).wrong.filter((x) => x !== 'Main!J' + irr);
  assert.deepEqual(bad.map((b) => b + ': ' + f[Number(/J(\d+)/.exec(b)![1]) - 1][0]), []);
  const flows = [-1000, 400, 500, 600], c = openWorkbook(book(sheet({ ...data, ['K1']: [`ROUND(IRR(D1:G1),8)=${Number(0).toFixed(1)}`, false] }))); assert.ok(openCalc(c).wrong.every((x) => x === 'Main!J' + irr));
  const solve = (() => { let a = 0, b = 1; for (let k = 0; k < 200; k++) { const m = (a + b) / 2; if (flows.reduce((s, x, i) => s + x / (1 + m) ** i, 0) > 0) a = m; else b = m; } return a; })();
  assert.deepEqual(openCalc(openWorkbook(book(sheet({ D1: -1000, E1: 400, F1: 500, G1: 600, H1: ['IRR(D1:G1)', solve] })))).wrong, []);
});

test('a function it does not know, a circle, or a result that differs keeps the workbook closed to changes', () => {
  const w = openCalc(openWorkbook(book(sheet({ A1: ['MADEUP(1)', 1], A2: ['A3+1', 1], A3: ['A2', 1], A4: ['1+1', 3], A5: ['1+1', 2] })))).wrong;
  assert.equal(w.length, 4); assert.match(w[0], /A1 \(MADEUP\)/); assert.ok(!w.some((x) => x.includes('A5')));
});

const lists = '<dataValidations count="2"><dataValidation type="list" sqref="A1"><formula1>$D$1:$D$2</formula1></dataValidation><dataValidation type="list" sqref="A2"><formula1>"0%,10%"</formula1></dataValidation></dataValidations>';
const plan = () => book(sheet({ A1: 'Low & slow', A2: 0, B1: ['IF(A1="High",2,1)', 1], B2: ['B1*100*(1+A2)', 100], B3: ['"Case "&B1', 'Case 1'], B4: ['1/(B1-2)', -1], C1: 7, D1: 'Low & slow', D2: 'High' }, lists));

test('a change moves what depends on it, can be undone, and drop-downs offer their own values', () => {
  const w = openWorkbook(plan()), c = openCalc(w), v = (r: number, k: number) => w.sheet(0).cells.get(r)!.get(k)!; assert.deepEqual(c.wrong, []);
  assert.deepEqual(choices(w, 0, 0, 0), ['Low & slow', 'High']); assert.deepEqual(choices(w, 0, 1, 0), [0, 0.1]); assert.equal(choices(w, 0, 0, 2), null);
  c.set([{ sheet: 'Main', at: 'A1', v: 'High' }, { sheet: 'Main', at: 'A2', v: 0.1 }, { sheet: 'Main', at: 'B1', v: 99 }]);
  assert.equal(v(0, 1).v, 2, 'a formula cannot be typed over'); assert.ok(Math.abs((v(1, 1).v as number) - 220) < 1e-9); assert.equal(v(2, 1).v, 'Case 2'); assert.equal(v(3, 1).v, '#DIV/0!'); assert.equal(v(3, 1).err, true);
  assert.equal(c.changed().length, 6); assert.equal(c.before(0, 1, 1), 100); assert.equal(c.before(0, 0, 2), undefined); assert.deepEqual(c.edits().map((e) => [e.at, e.was, e.v]), [['A1', 'Low & slow', 'High'], ['A2', 0, 0.1]]);
  c.set([{ sheet: 'Main', at: 'A1', v: 'Low & slow' }]); assert.equal(c.edits().length, 1); assert.equal(v(3, 1).err, undefined); c.clear(); assert.equal(c.changed().length, 0); assert.equal(v(1, 1).v, 100);
});

test('the changed file is the same file with other values, and reads back as changed', () => {
  const src = plan(), w = openWorkbook(src), c = openCalc(w); c.set([{ sheet: 'Main', at: 'A1', v: 'High' }]); const out = patch(src, w, c.changed()), a = unzipSync(src), b = unzipSync(out);
  assert.deepEqual(Object.keys(b), Object.keys(a)); for (const k of Object.keys(a)) if (!/sheet1|workbook\.xml$/.test(k)) assert.deepEqual(b[k], a[k], k);
  const bare = (x: string) => x.replace(/<v>[^<]*<\/v>|<is>.*?<\/is>/g, '').replace(/ t="\w+"/g, ''); assert.equal(bare(strFromU8(b['xl/worksheets/sheet1.xml'])), bare(strFromU8(a['xl/worksheets/sheet1.xml'])));
  assert.match(strFromU8(b['xl/workbook.xml']), /<calcPr fullCalcOnLoad="1" calcId="1"\/>/);
  const again = openWorkbook(out), k = openCalc(again); assert.deepEqual(k.wrong, []); assert.equal(again.sheet(0).cells.get(0)!.get(0)!.v, 'High'); assert.equal(again.sheet(0).cells.get(2)!.get(1)!.v, 'Case 2');
  k.set([{ sheet: 'Main', at: 'A1', v: 'Low & slow' }]); const back = openWorkbook(patch(out, again, k.changed())); assert.deepEqual(openCalc(back).wrong, []); assert.equal(back.sheet(0).cells.get(0)!.get(0)!.v, 'Low & slow');
});

test('what a person types is read for the format of the cell', () => {
  assert.equal(typed('12.5', '0.0%'), 0.125); assert.equal(typed('12.5%', '0.0'), 0.125); assert.equal(typed('1,250.5', '#,##0'), 1250.5); assert.equal(typed('(30)', '#,##0'), -30); assert.equal(typed('abc', '0'), null); assert.equal(typed('', '0'), null);
  assert.equal(typed('2027-01-31', 'mmm-yy'), 46418); assert.equal(typed('2027-02-31', 'mmm-yy'), null); assert.equal(typed('46418', 'mmm-yy'), null); assert.equal(editable(46418, 'mmm-yy'), '2027-01-31'); assert.equal(editable(0.07, '0%'), '7%'); assert.equal(editable(5, '"FY "0'), '5');
});
