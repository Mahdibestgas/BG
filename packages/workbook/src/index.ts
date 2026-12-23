// Reads an Excel workbook (.xlsx) so the app can show it as Excel does. It never writes one: a workbook leaves the app
// as the very bytes that came in. It runs in the browser and in Node, and knows nothing about any company's file.
export { inspect, type Inspection } from './inspect';
export { formatValue, type Shown } from './format';
export { openWorkbook, colName, addr, parseAddr, type Workbook, type SheetInfo, type SheetData, type Cell, type CellStyle, type Run, type Picture } from './read';
