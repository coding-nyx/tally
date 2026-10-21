import { looksLikeAmount, looksLikeDate } from "./values.ts";
export type PdfTextRun = { page: number; x: number; y: number; width: number; text: string };
type Cell = { x: number; width: number; text: string };
type Line = { page: number; y: number; cells: Cell[] };
const LINE_TOLERANCE = 2.5;
const COLUMN_GAP = 12;
const HEADER = /\b(date|txn date|transaction date|posting date|value date)\b/i;
const HEADER_AMOUNT = /\b(amount|debit|withdrawal|credit|deposit|money out|money in|dr|cr|balance)\b/i;

function groupLines(runs: PdfTextRun[]): Line[] {
  const ordered = runs.filter((r) => r.text.trim()).sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x);
  const lines: Line[] = [];
  for (const run of ordered) {
    const last = lines.at(-1);
    const line = last && last.page === run.page && Math.abs(last.y - run.y) <= LINE_TOLERANCE ? last : null;
    if (line) line.cells.push({ x: run.x, width: run.width, text: run.text });
    else lines.push({ page: run.page, y: run.y, cells: [{ x: run.x, width: run.width, text: run.text }] });
  }
  return lines.map((l) => ({ ...l, cells: merge(l.cells) }));
}
function merge(cells: Cell[]): Cell[] {
  const ordered = cells.slice().sort((a, b) => a.x - b.x);
  const out: Cell[] = [];
  for (const c of ordered) {
    const prev = out.at(-1);
    const gap = prev ? c.x - (prev.x + prev.width) : Infinity;
    const kindOf = (t: string) => (looksLikeAmount(t) ? "amount" : looksLikeDate(t) ? "date" : "text");
    if (prev && gap < COLUMN_GAP && kindOf(prev.text) === kindOf(c.text)) { prev.text = `${prev.text}${gap > 1.5 && !prev.text.endsWith(" ") ? " " : ""}${c.text}`; prev.width = Math.max(prev.width, c.x + c.width - prev.x); }
    else out.push({ ...c, text: c.text.trim() });
  }
  return out;
}
const isHeader = (cells: Cell[]) => { const t = cells.map((c) => c.text).join(" "); return HEADER.test(t) && HEADER_AMOUNT.test(t) && cells.length >= 3; };
type Column = { left: number; right: number; center: number; numeric: boolean };
/** Assigns a cell to the column whose span overlaps it most; numeric cells prefer right-edge alignment. */
function assign(cells: Cell[], columns: Column[]): string[] {
  const out = columns.map(() => "");
  for (const cell of cells) {
    const left = cell.x, right = cell.x + cell.width, center = left + cell.width / 2;
    const numeric = looksLikeAmount(cell.text) || looksLikeDate(cell.text);
    let best = -1, bestScore = -Infinity;
    columns.forEach((col, i) => {
      const overlap = Math.max(0, Math.min(right, col.right) - Math.max(left, col.left));
      let score = overlap;
      if (numeric) score += 1000 - Math.abs(right - col.right) * 2;
      else score += 500 - Math.abs(center - col.center);
      if (score > bestScore) { bestScore = score; best = i; }
    });
    out[best] = `${out[best]}${out[best] ? " " : ""}${cell.text.trim()}`.trim();
  }
  return out;
}
export function tableFromPdfRuns(runs: PdfTextRun[]): { headers: string[]; rows: string[][]; warnings: string[] } {
  const lines = groupLines(runs);
  const headerIndex = lines.findIndex((l) => isHeader(l.cells));
  if (headerIndex < 0) throw new Error("Could not recognise a transaction table (a header with date and amount columns). Use the bank's CSV export instead.");
  const header = lines[headerIndex];
  const headers = header.cells.map((c, i) => c.text.replace(/\s+/g, " ").trim() || `Column ${i + 1}`);
  const columns: Column[] = header.cells.map((c) => ({ left: c.x, right: c.x + Math.max(c.width, 1), center: c.x + Math.max(c.width, 1) / 2, numeric: false }));
  // Widen column spans using the first 40 body lines so right-aligned numbers land in the right column.
  for (const line of lines.slice(headerIndex + 1, headerIndex + 41)) {
    for (const cell of line.cells) {
      const center = cell.x + cell.width / 2;
      let nearest = 0, dist = Infinity;
      columns.forEach((col, i) => { const d = Math.abs(center - col.center); if (d < dist) { dist = d; nearest = i; } });
      const col = columns[nearest];
      if (looksLikeAmount(cell.text)) { col.numeric = true; col.right = Math.max(col.right, cell.x + cell.width); col.left = Math.min(col.left, cell.x); }
    }
  }
  for (let i = 0; i < columns.length - 1; i += 1) if (columns[i].right > columns[i + 1].left) { const mid = (columns[i].right + columns[i + 1].left) / 2; columns[i].right = mid; columns[i + 1].left = mid; }
  const rows: string[][] = [];
  for (const line of lines.slice(headerIndex + 1)) {
    if (isHeader(line.cells)) continue; // repeated page header
    const joined = line.cells.map((c) => c.text).join(" ");
    if (/^(page \d+|statement summary|closing balance|opening balance|total|grand total|\*\*)/i.test(joined.trim())) continue;
    const values = assign(line.cells, columns);
    if (values.every((v) => !v)) continue;
    rows.push(values);
  }
  // Merge continuation lines (no date, no amount) into the previous row's longest text column.
  const merged: string[][] = [];
  const textCol = headers.findIndex((h) => /narration|description|particulars|details|remarks/i.test(h));
  for (const r of rows) {
    const hasDate = r.some(looksLikeDate), hasAmount = r.some(looksLikeAmount);
    const prev = merged.at(-1);
    if (!hasDate && !hasAmount && prev && textCol >= 0) { prev[textCol] = `${prev[textCol]} ${r.filter(Boolean).join(" ")}`.trim(); continue; }
    merged.push(r);
  }
  return { headers, rows: merged, warnings: ["PDF columns are inferred from text positions. Check amounts against the statement before committing."] };
}
