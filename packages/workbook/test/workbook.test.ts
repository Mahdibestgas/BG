// The reader against a small made-up workbook, and its number formats against what Excel shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'fflate';
import { formatValue, inspect, openWorkbook } from '../src/index';
import { shift } from '../src/read';

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const files: Record<string, string> = {
  '[Content_Types].xml': '<Types/>',
  'xl/workbook.xml': `<workbook><sheets><sheet name="Plan &amp; cash" sheetId="1" r:id="rId1"/><sheet name="Old" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/worksheet" Target="/xl/worksheets/sheet2.xml"/></Relationships>`,
  'xl/theme/theme1.xml': '<a:theme><a:clrScheme name="x"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:accent1><a:srgbClr val="4472C4"/></a:accent1></a:clrScheme></a:theme>',
  'xl/styles.xml': `<styleSheet><numFmts count="1"><numFmt numFmtId="170" formatCode="#,##0.00,,_);\\(#,##0.00,,\\);&quot;–&quot;_)"/></numFmts><fonts><font><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="12"/><color rgb="FF008000"/><name val="Arial"/></font></fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid"><fgColor theme="4" tint="0.5"/></patternFill></fill></fills><borders><border><left/><right/><top/><bottom/></border><border><bottom style="medium"><color rgb="FF112233"/></bottom></border></borders><cellXfs><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="170" fontId="1" fillId="1" borderId="1"><alignment horizontal="center" wrapText="1"/></xf></cellXfs><dxfs><dxf><font><color rgb="FFC00000"/></font></dxf></dxfs></styleSheet>`,
  'xl/sharedStrings.xml': '<sst><si><t>Sales &amp; gas</t></si><si><r><t xml:space="preserve">Note </t></r><r><rPr><b/><color rgb="FF0000FF"/><sz val="10"/><rFont val="Calibri"/></rPr><t>1</t></r></si></sst>',
  'xl/worksheets/sheet1.xml': `<worksheet><sheetViews><sheetView showGridLines="0"><pane xSplit="1" ySplit="2" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="1" width="20"/><col min="3" max="3" width="9" hidden="1"/></cols><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2" hidden="1"><c r="B2" s="1"><v>1234567.891</v></c></row><row r="3"><c r="B3" s="1"><f t="shared" ref="B3:C3" si="0">B$2*$A5+SUM(B1:B2)</f><v>-2500000</v></c><c r="C3" s="1"><f t="shared" si="0"/><v>0</v></c><c r="D3" t="e"><f>1/0</f><v>#DIV/0!</v></c></row></sheetData><mergeCells><mergeCell ref="A5:B6"/></mergeCells><conditionalFormatting sqref="B1:C3"><cfRule type="cellIs" dxfId="0" priority="1" operator="lessThan"><formula>0</formula></cfRule></conditionalFormatting></worksheet>`,
  'xl/worksheets/sheet2.xml': '<worksheet><sheetData/></worksheet>'
};
const book = (more: Record<string, string> = {}) => zipSync(Object.fromEntries(Object.entries({ ...files, ...more }).map(([k, v]) => [k, strToU8(v)])));

test('cells, formulas, looks and layout are read as Excel keeps them', () => {
  const w = openWorkbook(book()), s = w.sheet(0), at = (r: number, c: number) => s.cells.get(r)!.get(c)!;
  assert.deepEqual(w.sheets.map((x) => [x.name, x.hidden]), [['Plan & cash', false], ['Old', true]]);
  assert.equal(at(0, 0).v, 'Sales & gas'); assert.equal(at(0, 1).v, 'Note 1'); assert.equal(at(0, 1).runs![1].font!.color, '#0000FF');
  assert.deepEqual(w.show(s, at(1, 1)), { text: '1.23 ', color: undefined });
  assert.deepEqual(w.show(s, at(2, 1)), { text: '(2.50)', color: '#C00000' }, 'the conditional colour applies below zero');
  assert.equal(w.show(s, at(2, 2)).text, '– '); assert.equal(w.show(s, at(2, 3)).text, '#DIV/0!');
  assert.equal(at(2, 2).f, 'C$2*$A5+SUM(C1:C2)', 'a filled formula shows its own references');
  const st = w.style(1); assert.equal(st.font.color, '#008000'); assert.equal(st.fill, '#A2B8E2'); assert.equal(st.bottom, '2px solid #112233'); assert.equal(st.h, 'center'); assert.equal(st.wrap, true);
  assert.equal(s.width(0), 145); assert.equal(s.colHidden(2), true); assert.equal(s.rowHidden(1), true); assert.equal(s.height(0), 20);
  assert.deepEqual(s.freeze, { rows: 2, cols: 1 }); assert.equal(s.gridLines, false); assert.equal(s.formulas, 3); assert.deepEqual(s.merges, [{ r1: 4, c1: 0, r2: 5, c2: 1 }]);
});

test('number formats give the text Excel gives', () => {
  const is = (v: number | string, code: string, t: string) => assert.equal(formatValue(v, code).text, t, `${v} as ${code}`);
  is(1234.5, '#,##0_);\\(#,##0\\);"–"_)', '1,235 '); is(-1234.5, '#,##0_);\\(#,##0\\);"–"_)', '(1,235)'); is(0, '#,##0_);\\(#,##0\\);"–"_)', '– ');
  is(0.1234, '0.0%;\\(0.0%\\);"–"', '12.3%'); is(1.005, '0.00', '1.01'); is(2027, '"FY "0"P"', 'FY 2027P'); is(3.2, '0.0\\x', '3.2x'); is(1e6, '#,##0.00,,', '1.00');
  is(45931, 'mmm-yy', 'Oct-25'); is(45931, 'dd\\-mmm\\-yy', '01-Oct-25'); is(45931.75, 'h:mm AM/PM', '6:00 PM'); is(0.5, '[h]:mm', '12:00');
  is(1, '"Yes";;"–"', 'Yes'); is(-1, '"Yes";;"–"', ''); is('n/a', '#,##0;\\(#,##0\\);\\–@', '–n/a'); is('x', '0.0', 'x');
  is(0.1 + 0.2, 'General', '0.3'); is(1234567.891, 'General', '1234567.891'); is(1 / 3, 'General', '0.333333333'); is(123456789012, 'General', '1.23457E+11'); is(-0.05, '\\+0%;[Red]\\-0%;0%', '-5%');
  assert.equal(formatValue(-0.05, '\\+0%;[Red]\\-0%;0%').color, '#FF0000');
});

test('filled formulas move only what is free to move', () => {
  assert.equal(shift(`IF(A1="A1",'Sheet A1'!B$2,LOG10(C3))`, 1, 2), `IF(C2="A1",'Sheet A1'!D$2,LOG10(E4))`);
});

test('the server refuses what is not a plain workbook, without unpacking it', () => {
  const good = inspect(book()); assert.equal(good.ok, true); assert.equal(good.sheets, 2);
  assert.equal(inspect(strToU8('x'.repeat(500))).error, 'not_xlsx');
  assert.equal(inspect(zipSync({ 'a.txt': strToU8('hello '.repeat(40)) })).error, 'not_xlsx');
  assert.equal(inspect(book({ 'xl/vbaProject.bin': 'x' })).error, 'has_macros');
  const cut = book(); assert.equal(inspect(cut.subarray(0, cut.length - 30)).error, 'not_xlsx');
  const big = book(), v = new DataView(big.buffer, big.byteOffset, big.length), at = v.getUint32(big.length - 22 + 16, true); v.setUint32(at + 24, 0xf0000000, true);
  assert.equal(inspect(big).error, 'too_big_inside');
});
