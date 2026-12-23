// Reads an Excel workbook (.xlsx) so the app can show it as Excel does. An untouched workbook leaves the
// app as the very bytes that came in; a changed one as the same file with only the changed values written. It runs in the browser and in Node, and knows nothing about any company's file.
export { inspect, type Inspection } from './inspect';
export { formatValue, type Shown } from './format';
export { openWorkbook, colName, addr, parseAddr, type Workbook, type SheetInfo, type SheetData, type Cell, type CellStyle, type Run, type Picture } from './read';
export { openCalc, choices, typed, editable, type Calc, type Edit, type Changed } from './calc';
export { patch } from './patch';
