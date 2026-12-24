// A small Excel (.xlsx) writer: styled cells, live formulas with their values, native charts, data bars, drop-down
// lists, links, a logo and print setup. It knows nothing about budgets; budgetExport.ts lays the workbook out.
import { strToU8, zipSync } from 'fflate';

export interface Style {
  b?: boolean; i?: boolean; u?: boolean; sz?: number; color?: string; fill?: string; num?: string;
  h?: 'left' | 'center' | 'right'; v?: 'top' | 'center' | 'bottom'; wrap?: boolean; indent?: number; rtl?: boolean;
  top?: string; bottom?: string; left?: string; right?: string; dbl?: boolean; unlocked?: boolean;
}
type Cell = { v: string | number | null; f?: string; s: number };
export interface Series { name: string; ref: string; values: Array<number | null>; color: string; line?: boolean; points?: string[] }
export interface Chart { kind: 'column' | 'stacked' | 'bar' | 'line' | 'doughnut'; title: string; cats: { ref: string; values: string[] }; series: Series[]; at: [number, number, number, number]; num?: string; legend?: boolean; labels?: boolean }

const esc = (s: string) => s.replace(/[^\x09\x0A\x0D\x20-퟿-�\u{10000}-\u{10FFFF}]/gu, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const hex = (c: string) => c.replace('#', '').toUpperCase();
export const col = (c: number): string => { let s = ''; for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
/** A cell address from zero-based row and column. */
export const A = (r: number, c: number, abs = false) => (abs ? '$' + col(c) + '$' + (r + 1) : col(c) + (r + 1));
export const range = (r1: number, c1: number, r2: number, c2: number) => A(r1, c1, true) + ':' + A(r2, c2, true);

export class Sheet {
  cells = new Map<number, Map<number, Cell>>();
  widths = new Map<number, number>(); heights = new Map<number, number>();
  merges: string[] = []; charts: Chart[] = []; cf: string[] = []; dv: string[] = []; links: string[] = [];
  freeze: [number, number] | null = null; filter: string | null = null; tab: string | null = null; logoAt: [number, number, number] | null = null;
  landscape = true; onePage = false; titleRows: [number, number] | null = null; zoom = 90;
  outline = new Map<number, number>(); hiddenCols = new Set<number>();
  private prio = 1;
  constructor(public book: Book, public name: string) {}
  set(r: number, c: number, v: string | number | null, s: Style = {}, f?: string) {
    let row = this.cells.get(r); if (!row) this.cells.set(r, (row = new Map()));
    row.set(c, { v, f, s: this.book.style(s) });
    return this;
  }
  get(r: number, c: number): string | number | null { return this.cells.get(r)?.get(c)?.v ?? null; }
  fill(r1: number, c1: number, r2: number, c2: number, s: Style) { for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) if (!this.cells.get(r)?.has(c)) this.set(r, c, null, s); }
  merge(r1: number, c1: number, r2: number, c2: number, s?: Style) { if (s) this.fill(r1, c1, r2, c2, s); if (r1 !== r2 || c1 !== c2) this.merges.push(A(r1, c1) + ':' + A(r2, c2)); }
  w(c: number, width: number) { this.widths.set(c, width); }
  ht(r: number, h: number) { this.heights.set(r, h); }
  /** Data bars behind the figures of a range. */
  bars(ref: string, color: string) { this.cf.push(`<conditionalFormatting sqref="${ref.replace(/\$/g, '')}"><cfRule type="dataBar" priority="${this.prio++}"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF${hex(color)}"/></dataBar></cfRule></conditionalFormatting>`); }
  heat(ref: string, from: string, to: string) { this.cf.push(`<conditionalFormatting sqref="${ref.replace(/\$/g, '')}"><cfRule type="colorScale" priority="${this.prio++}"><colorScale><cfvo type="min"/><cfvo type="max"/><color rgb="FF${hex(from)}"/><color rgb="FF${hex(to)}"/></colorScale></cfRule></conditionalFormatting>`); }
  list(ref: string, formula: string) { this.dv.push(`<dataValidation type="list" allowBlank="0" showErrorMessage="1" sqref="${ref}"><formula1>${esc(formula)}</formula1></dataValidation>`); }
  link(r: number, c: number, sheet: string) { this.links.push(`<hyperlink ref="${A(r, c)}" location="${esc(q(sheet))}!A1" display="${esc(sheet)}"/>`); }
}
/** A sheet name as a formula writes it. */
export const q = (name: string) => "'" + name.replace(/'/g, "''") + "'";

export class Book {
  sheets: Sheet[] = [];
  private styles: string[] = []; private fonts: string[] = []; private fills: string[] = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  private borders: string[] = ['<border><left/><right/><top/><bottom/><diagonal/></border>']; private nums: string[] = []; private seen = new Map<string, number>();
  names: Array<{ name: string; ref: string }> = [];
  constructor(public o: { rtl: boolean; title: string; creator: string; logo?: { data: Uint8Array; ext: 'png' | 'jpeg'; w: number; h: number } | null; font?: string }) { this.style({}); }
  add(name: string): Sheet { const s = new Sheet(this, name); this.sheets.push(s); return s; }
  private put(list: string[], x: string) { const i = list.indexOf(x); if (i >= 0) return i; list.push(x); return list.length - 1; }
  style(s: Style): number {
    const key = JSON.stringify(Object.entries(s).sort()); const hit = this.seen.get(key); if (hit !== undefined) return hit;
    const font = this.put(this.fonts, `<font>${s.b ? '<b/>' : ''}${s.i ? '<i/>' : ''}${s.u ? '<u/>' : ''}<sz val="${s.sz || 10}"/><color rgb="FF${hex(s.color || '1F2720')}"/><name val="${this.o.font || 'Calibri'}"/><family val="2"/></font>`);
    const fill = s.fill ? this.put(this.fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${hex(s.fill)}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const side = (n: string, c?: string, st = 'thin') => (c ? `<${n} style="${st}"><color rgb="FF${hex(c)}"/></${n}>` : `<${n}/>`);
    const border = this.put(this.borders, `<border>${side('left', s.left)}${side('right', s.right)}${side('top', s.top)}${side('bottom', s.bottom, s.dbl ? 'double' : 'thin')}<diagonal/></border>`);
    const num = s.num ? 164 + this.put(this.nums, s.num) : 0;
    const al = `<alignment${s.h ? ` horizontal="${s.h}"` : ''} vertical="${s.v || 'center'}"${s.wrap ? ' wrapText="1"' : ''}${s.indent ? ` indent="${s.indent}"` : ''}${s.rtl ? ' readingOrder="2"' : ''}/>`;
    this.styles.push(`<xf numFmtId="${num}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1" applyAlignment="1">${al}</xf>`);
    this.seen.set(key, this.styles.length - 1);
    return this.styles.length - 1;
  }

  build(): Uint8Array {
    const f: Record<string, Uint8Array> = {}; const put = (p: string, x: string) => { f[p] = strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + x); };
    const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', RN = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PR = 'http://schemas.openxmlformats.org/package/2006/relationships';
    const types: string[] = []; let chartNo = 0, drawNo = 0;
    this.sheets.forEach((s, i) => {
      const n = i + 1, rowsX: string[] = [], rowIdx = [...new Set([...s.cells.keys(), ...s.heights.keys()])].sort((a, b) => a - b);
      for (const r of rowIdx) {
        const row = s.cells.get(r), cs: string[] = [];
        if (row) for (const c of [...row.keys()].sort((a, b) => a - b)) {
          const x = row.get(c)!, ref = A(r, c), ft = x.f ? `<f>${esc(x.f)}</f>` : '';
          if (typeof x.v === 'number') { if (!Number.isFinite(x.v)) throw new Error('not a number at ' + s.name + ' ' + ref); cs.push(`<c r="${ref}" s="${x.s}">${ft}<v>${x.v}</v></c>`); }
          else if (x.v === null) cs.push(`<c r="${ref}" s="${x.s}"/>`);
          else if (x.f) cs.push(`<c r="${ref}" s="${x.s}" t="str">${ft}<v>${esc(x.v)}</v></c>`);
          else cs.push(`<c r="${ref}" s="${x.s}" t="inlineStr"><is><t xml:space="preserve">${esc(x.v.slice(0, 32000))}</t></is></c>`);
        }
        const h = s.heights.get(r), o = s.outline.get(r);
        rowsX.push(`<row r="${r + 1}"${h ? ` ht="${h}" customHeight="1"` : ''}${o ? ` outlineLevel="${o}"` : ''}>${cs.join('')}</row>`);
      }
      const pane = s.freeze ? (() => { const [r, c] = s.freeze!; return `<pane${c ? ` xSplit="${c}"` : ''}${r ? ` ySplit="${r}"` : ''} topLeftCell="${A(r, c)}" activePane="${r && c ? 'bottomRight' : r ? 'bottomLeft' : 'topRight'}" state="frozen"/>`; })() : '';
      const cols = [...s.widths.entries()].sort((a, b) => a[0] - b[0]).map(([c, w]) => `<col min="${c + 1}" max="${c + 1}" width="${w}" customWidth="1"${s.hiddenCols.has(c) ? ' hidden="1"' : ''}/>`).join('');
      const hasDraw = s.charts.length > 0 || (s.logoAt && this.o.logo);
      if (hasDraw) {
        const d = ++drawNo, an: string[] = [], rel: string[] = [];
        let rid = 0;
        if (s.logoAt && this.o.logo) {
          const [r, c, px] = s.logoAt, k = this.o.logo; rid++;
          const h = px, w = Math.round((px * k.w) / k.h), lim = Math.min(1, 220 / w);
          an.push(`<xdr:oneCellAnchor><xdr:from><xdr:col>${c}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="${Math.round(w * lim) * 9525}" cy="${Math.round(h * lim) * 9525}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${rid}" name="Logo" descr="${esc(this.o.creator)}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${rid}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`);
          rel.push(`<Relationship Id="rId${rid}" Type="${RN}/image" Target="../media/logo.${k.ext}"/>`);
        }
        for (const ch of s.charts) {
          const k = ++chartNo, [r1, c1, r2, c2] = ch.at; rid++;
          put(`xl/charts/chart${k}.xml`, chartXml(ch, this.o.rtl, k));
          types.push(`<Override PartName="/xl/charts/chart${k}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
          rel.push(`<Relationship Id="rId${rid}" Type="${RN}/chart" Target="../charts/chart${k}.xml"/>`);
          an.push(`<xdr:twoCellAnchor><xdr:from><xdr:col>${c1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${c2}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r2}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${rid}" name="Chart ${k}" descr="${esc(ch.title)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId${rid}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`);
        }
        put(`xl/drawings/drawing${d}.xml`, `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${RN}">${an.join('')}</xdr:wsDr>`);
        put(`xl/drawings/_rels/drawing${d}.xml.rels`, `<Relationships xmlns="${PR}">${rel.join('')}</Relationships>`);
        put(`xl/worksheets/_rels/sheet${n}.xml.rels`, `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${RN}/drawing" Target="../drawings/drawing${d}.xml"/></Relationships>`);
        types.push(`<Override PartName="/xl/drawings/drawing${d}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
      }
      put(`xl/worksheets/sheet${n}.xml`, `<worksheet xmlns="${NS}" xmlns:r="${RN}"><sheetPr>${s.tab ? `<tabColor rgb="FF${hex(s.tab)}"/>` : ''}<outlinePr summaryBelow="0"/><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showGridLines="0"${this.o.rtl ? ' rightToLeft="1"' : ''}${i === 0 ? ' tabSelected="1"' : ''} zoomScale="${s.zoom}" zoomScaleNormal="${s.zoom}" workbookViewId="0">${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="18" customHeight="1"${s.outline.size ? ' outlineLevelRow="2"' : ''}/>${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${rowsX.join('')}</sheetData>${s.filter ? `<autoFilter ref="${s.filter}"/>` : ''}${s.merges.length ? `<mergeCells count="${s.merges.length}">${s.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''}${s.cf.join('')}${s.dv.length ? `<dataValidations count="${s.dv.length}">${s.dv.join('')}</dataValidations>` : ''}${s.links.length ? `<hyperlinks>${s.links.join('')}</hyperlinks>` : ''}<printOptions horizontalCentered="1"/><pageMargins left="0.4" right="0.4" top="0.5" bottom="0.6" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="${s.landscape ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="${s.onePage ? 1 : 0}"/><headerFooter><oddFooter>&amp;L${esc(esc(this.o.title).replace(/&amp;/g, '&&'))}&amp;C&amp;A&amp;R&amp;P / &amp;N</oddFooter></headerFooter>${hasDraw ? '<drawing r:id="rId1"/>' : ''}</worksheet>`);
      types.push(`<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    });
    const defined = [...this.names.map((x) => `<definedName name="${x.name}">${esc(x.ref)}</definedName>`),
      ...this.sheets.flatMap((s, i) => [...(s.filter ? [`<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(q(s.name) + '!' + s.filter.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2'))}</definedName>`] : []), ...(s.titleRows ? [`<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${esc(q(s.name) + '!$' + s.titleRows[0] + ':$' + s.titleRows[1])}</definedName>`] : [])])].join('');
    put('xl/workbook.xml', `<workbook xmlns="${NS}" xmlns:r="${RN}"><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="15000" tabRatio="850"/></bookViews><sheets>${this.sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${defined ? `<definedNames>${defined}</definedNames>` : ''}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`);
    put('xl/_rels/workbook.xml.rels', `<Relationships xmlns="${PR}">${this.sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${RN}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${this.sheets.length + 1}" Type="${RN}/styles" Target="styles.xml"/></Relationships>`);
    put('xl/styles.xml', `<styleSheet xmlns="${NS}">${this.nums.length ? `<numFmts count="${this.nums.length}">${this.nums.map((x, i) => `<numFmt numFmtId="${164 + i}" formatCode="${esc(x)}"/>`).join('')}</numFmts>` : ''}<fonts count="${this.fonts.length}">${this.fonts.join('')}</fonts><fills count="${this.fills.length}">${this.fills.join('')}</fills><borders count="${this.borders.length}">${this.borders.join('')}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${this.styles.length}">${this.styles.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
    put('_rels/.rels', `<Relationships xmlns="${PR}"><Relationship Id="rId1" Type="${RN}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
    put('docProps/core.xml', `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(this.o.title)}</dc:title><dc:creator>${esc(this.o.creator)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`);
    if (this.o.logo) f[`xl/media/logo.${this.o.logo.ext}`] = this.o.logo.data;
    put('[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${types.join('')}</Types>`);
    return zipSync(f, { level: 6 });
  }
}

const solid = (c: string) => `<a:solidFill><a:srgbClr val="${hex(c)}"/></a:solidFill>`;
const tx = (sz: number, c: string, b = false) => `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz}" b="${b ? 1 : 0}">${solid(c)}</a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;
function chartXml(ch: Chart, rtl: boolean, k: number): string {
  const num = ch.num || '#,##0.0,,"M"', cats = `<c:cat><c:strRef><c:f>${esc(ch.cats.ref)}</c:f><c:strCache><c:ptCount val="${ch.cats.values.length}"/>${ch.cats.values.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join('')}</c:strCache></c:strRef></c:cat>`;
  const val = (s: Series) => `<c:val><c:numRef><c:f>${esc(s.ref)}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${s.values.length}"/>${s.values.map((v, i) => (v === null ? '' : `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`)).join('')}</c:numCache></c:numRef></c:val>`;
  const labels = ch.labels ? `<c:dLbls><c:numFmt formatCode="${esc(ch.kind === 'doughnut' ? '0%' : num)}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${tx(ch.kind === 'doughnut' ? 900 : 800, ch.kind === 'doughnut' ? 'FFFFFF' : '5A635B', ch.kind === 'doughnut')}<c:showLegendKey val="0"/><c:showVal val="${ch.kind === 'doughnut' ? 0 : 1}"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="${ch.kind === 'doughnut' ? 1 : 0}"/><c:showBubbleSize val="0"/></c:dLbls>` : '';
  const ser = (s: Series, i: number) => {
    const sp = s.line ? `<c:spPr><a:ln w="28575" cap="rnd">${solid(s.color)}<a:round/></a:ln></c:spPr><c:marker><c:symbol val="${s.values.length > 30 ? 'none' : 'circle'}"/>${s.values.length > 30 ? '' : `<c:size val="6"/><c:spPr>${solid('FFFFFF')}<a:ln w="19050">${solid(s.color)}</a:ln></c:spPr>`}</c:marker>` : `<c:spPr>${solid(s.color)}</c:spPr>`;
    const pts = (s.points || []).map((p, j) => `<c:dPt><c:idx val="${j}"/>${ch.kind === 'doughnut' ? '' : '<c:invertIfNegative val="0"/>'}<c:bubble3D val="0"/><c:spPr>${solid(p)}${ch.kind === 'doughnut' ? `<a:ln w="19050">${solid('FFFFFF')}</a:ln>` : ''}</c:spPr></c:dPt>`).join('');
    return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:v>${esc(s.name)}</c:v></c:tx>${sp}${s.line || ch.kind === 'doughnut' ? '' : '<c:invertIfNegative val="0"/>'}${pts}${s.line ? '' : labels}${cats}${val(s)}${s.line ? '<c:smooth val="0"/>' : ''}</c:ser>`;
  };
  const a1 = 1000 + k * 10, a2 = a1 + 1, bars = ch.series.filter((s) => !s.line), lines = ch.series.filter((s) => s.line);
  let plot = '';
  if (ch.kind === 'doughnut') plot = `<c:doughnutChart><c:varyColors val="1"/>${bars.map(ser).join('')}<c:firstSliceAng val="0"/><c:holeSize val="58"/></c:doughnutChart>`;
  else {
    const h = ch.kind === 'bar';
    if (bars.length) plot += `<c:barChart><c:barDir val="${h ? 'bar' : 'col'}"/><c:grouping val="${ch.kind === 'stacked' ? 'stacked' : 'clustered'}"/><c:varyColors val="0"/>${bars.map(ser).join('')}<c:gapWidth val="${h ? 45 : 60}"/>${ch.kind === 'stacked' ? '<c:overlap val="100"/>' : '<c:overlap val="-5"/>'}<c:axId val="${a1}"/><c:axId val="${a2}"/></c:barChart>`;
    if (lines.length) plot += `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${lines.map((s, i) => ser(s, bars.length + i)).join('')}<c:marker val="1"/><c:axId val="${a1}"/><c:axId val="${a2}"/></c:lineChart>`;
    const rev = h !== rtl && (h || rtl), flip = rtl && !h;
    plot += `<c:catAx><c:axId val="${a1}"/><c:scaling><c:orientation val="${h || flip ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/><c:axPos val="${h ? 'l' : 'b'}"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/><c:spPr><a:ln w="9525">${solid('D9D4C7')}</a:ln></c:spPr>${tx(800, '5A635B')}<c:crossAx val="${a2}"/><c:crosses val="autoZero"/><c:auto val="0"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="1"/></c:catAx>`
      + `<c:valAx><c:axId val="${a2}"/><c:scaling><c:orientation val="${h && rtl ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="${h && ch.labels ? 1 : 0}"/><c:axPos val="${h ? 'b' : 'l'}"/>${h && ch.labels ? '' : `<c:majorGridlines><c:spPr><a:ln w="6350">${solid('E8E4DA')}</a:ln></c:spPr></c:majorGridlines>`}<c:numFmt formatCode="${esc(num)}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${tx(800, '5A635B')}<c:crossAx val="${a1}"/><c:crosses val="${rev && h ? 'autoZero' : 'autoZero'}"/><c:crossBetween val="between"/></c:valAx>`;
  }
  const legend = ch.legend === false ? '' : `<c:legend><c:legendPos val="${ch.kind === 'doughnut' ? 'r' : 't'}"/><c:overlay val="0"/>${tx(850, '3A423B')}</c:legend>`;
  return `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:roundedCorners val="1"/><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr${rtl ? ' rtl="1"' : ''}><a:defRPr sz="1200" b="1">${solid('1F2720')}</a:defRPr></a:pPr><a:r><a:rPr lang="${rtl ? 'ar-SA' : 'en-US'}" sz="1200" b="1">${solid('1F2720')}</a:rPr><a:t>${esc(ch.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>${plot}<c:spPr><a:noFill/></c:spPr></c:plotArea>${legend}<c:plotVisOnly val="0"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr>${solid('FFFFFF')}<a:ln w="9525">${solid('D9D4C7')}</a:ln></c:spPr><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr><a:latin typeface="Calibri"/></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr></c:chartSpace>`;
}

/** Width and height of a PNG or JPEG, or null for anything else (Excel shows only these two). */
export function imageInfo(d: Uint8Array): { ext: 'png' | 'jpeg'; w: number; h: number } | null {
  const u16 = (i: number) => (d[i] << 8) | d[i + 1];
  if (d.length > 24 && d[0] === 0x89 && d[1] === 0x50) return { ext: 'png', w: u16(18), h: u16(22) };
  if (d[0] === 0xff && d[1] === 0xd8) for (let i = 2; i + 9 < d.length;) {
    if (d[i] !== 0xff) { i++; continue; }
    const m = d[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { ext: 'jpeg', h: u16(i + 5), w: u16(i + 7) };
    i += 2 + u16(i + 2);
  }
  return null;
}
