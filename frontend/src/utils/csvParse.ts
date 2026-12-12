/**
 * Reading CSV files on import. The writing half is `csvCell.ts`.
 */

/**
 * Split CSV text into rows of trimmed fields. A quoted field may hold commas, line breaks
 * and doubled quotes; a quote in the middle of an unquoted field (`6" pipe`) is just text.
 * Blank lines are dropped, and so is a UTF-8 BOM (trimming counts it as a space).
 */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  const endField = () => {
    row.push(field.trim());
    field = '';
  };
  const endRow = () => {
    endField();
    if (row.length > 1 || row[0]) rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && !field.trim()) {
      quoted = true;
      field = '';
    } else if (ch === ',') {
      endField();
    } else if (ch === '\n' || ch === '\r') {
      endRow(); // the \n of a \r\n ends an empty row, which is dropped
    } else {
      field += ch;
    }
  }
  endRow();
  return rows;
}

// Sign, currency before ("NT$"), digits with or without thousands separators, exponent
// (our own export writes 0.00001 as 1e-05), currency after ("TWD", "元").
const CSV_NUMBER =
  /^([+-]?)\s*[^\d\s.,()+-]*\s*((?:\d{1,3}(?:,\d{3})+(?:\.\d*)?|\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*[^\d\s.,()+-]*$/i;

/**
 * The number in a CSV cell, or NaN when it isn't clearly one number. `parseFloat` stops at
 * the first comma, so "1,500" was read as 1; "1.500,00" is refused rather than guessed at.
 */
export function parseCsvNumber(value: string): number {
  const match = CSV_NUMBER.exec(value.trim());
  if (!match) return NaN;
  const amount = Number(match[2].replace(/,/g, ''));
  return match[1] === '-' ? -amount : amount;
}
