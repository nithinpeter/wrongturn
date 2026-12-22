import Papa from 'papaparse';

/** Stricter than the library's own pattern, which lets a cell with a line break through. */
const FORMULA = /^[=+\-@\t\r]/;

/** Cells a spreadsheet would run as a formula are prefixed with an apostrophe: the text is user-written. */
export function toCsv(rows: readonly (readonly string[])[]): string {
  return `${Papa.unparse(rows as string[][], { escapeFormulae: FORMULA, newline: '\n' })}\n`;
}

/** Rows as objects keyed by the header row. Reads commas, semicolons or tabs, whichever the spreadsheet saved. */
export function parseCsv(text: string): Record<string, string>[] {
  return Papa.parse<Record<string, string>>(text, {
    header: true,
    skipEmptyLines: 'greedy',
    delimitersToGuess: [',', ';', '\t'],
  }).data;
}

/** The cell as it was before `toCsv` made it safe. */
export function withoutPrefix(cell: string): string {
  return cell.startsWith("'") && FORMULA.test(cell.slice(1)) ? cell.slice(1) : cell;
}
