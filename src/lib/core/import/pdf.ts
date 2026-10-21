import { looksLikeAmount, looksLikeDate } from "./values.ts";
export type PdfTextRun = { page: number; x: number; y: number; width: number; text: string };
type Cell = { x: number; width: number; text: string };
type Line = { page: number; y: number; cells: Cell[] };
const LINE_TOLERANCE = 2.5;
const ROW_SPREAD = 15; // wrapped text within a table cell sits this close to the row's date line
const COLUMN_GAP = 12;
const HEADER = /\b(date|txn date|transaction date|posting date|value date|tran date)\b/i;
const HEADER_AMOUNT = /\b(amount|debit|withdrawal|credit|deposit|money out|money in|dr|cr|balance)\b/i;
const kindOf = (t: string) => (looksLikeAmount(t) ? "amount" : looksLikeDate(t) ? "date" : "text");

function groupLines(runs: PdfTextRun[]): Line[] {
  const ordered = runs.filter((r) => r.text.trim()).sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x);
  const lines: Line[] = [];
  for (const run of ordered) {
    const last = lines.at(-1);
    if (last && last.page === run.page && Math.abs(last.y - run.y) <= LINE_TOLERANCE) last.cells.push({ x: run.x, width: run.width, text: run.text });
    else lines.push({ page: run.page, y: run.y, cells: [{ x: run.x, width: run.width, text: run.text }] });
  }
  return lines.map((l) => ({ ...l, cells: mergeRuns(l.cells) }));
}
function mergeRuns(cells: Cell[]): Cell[] {
  const ordered = cells.slice().sort((a, b) => a.x - b.x);
  const out: Cell[] = [];
  for (const c of ordered) {
    const prev = out.at(-1);
    const gap = prev ? c.x - (prev.x + prev.width) : Infinity;
    if (prev && gap < COLUMN_GAP && kindOf(prev.text) === kindOf(c.text)) { prev.text = `${prev.text}${gap > 1.5 && !prev.text.endsWith(" ") ? " " : ""}${c.text}`; prev.width = Math.max(prev.width, c.x + c.width - prev.x); }
    else out.push({ ...c, text: c.text.trim() });
  }
  return out;
}
const isHeader = (cells: Cell[]) => { const t = cells.map((c) => c.text).join(" "); return HEADER.test(t) && HEADER_AMOUNT.test(t) && cells.length >= 3; };
/** Merge cells from several lines whose x ranges overlap (multi-line header labels). */
function mergeVertically(lines: Line[]): Cell[] {
  const cells: Cell[] = [];
  for (const line of lines) for (const c of line.cells) {
    const hit = cells.find((k) => Math.min(k.x + k.width, c.x + c.width) - Math.max(k.x, c.x) > Math.min(k.width, c.width) * 0.3);
    if (hit) { hit.text = `${hit.text} ${c.text}`.trim(); const right = Math.max(hit.x + hit.width, c.x + c.width); hit.x = Math.min(hit.x, c.x); hit.width = right - hit.x; }
    else cells.push({ ...c });
  }
  return cells.sort((a, b) => a.x - b.x);
}
type Column = { left: number; right: number; center: number; regionLeft: number; regionRight: number };
function setRegions(columns: Column[]) {
  columns.forEach((col, i) => {
    col.regionLeft = i === 0 ? -Infinity : (columns[i - 1].right + col.left) / 2;
    col.regionRight = i === columns.length - 1 ? Infinity : (col.right + columns[i + 1].left) / 2;
  });
}
function columnIndex(columns: Column[], left: number, right: number, numeric: boolean) {
  let best = 0, bestScore = -Infinity;
  columns.forEach((col, i) => {
    const overlap = Math.max(0, Math.min(right, col.regionRight) - Math.max(left, col.regionLeft));
    const score = overlap * 10 + (numeric ? 200 - Math.min(200, Math.abs(right - col.right)) : 0);
    if (score > bestScore) { bestScore = score; best = i; }
  });
  return best;
}
/** Splits a run that spans several columns (pdf.js sometimes joins a whole row into one item). */
function splitWide(cell: Cell, columns: Column[]): Cell[] {
  const start = columnIndex(columns, cell.x, cell.x + 1, false);
  const end = columnIndex(columns, cell.x + cell.width - 1, cell.x + cell.width, false);
  if (end <= start) return [cell];
  const text = cell.text.trim();
  const parts: Cell[] = [];
  const charW = cell.width / Math.max(text.length, 1);
  let rest = text, cursorX = cell.x;
  const dateMatch = /^(\d{1,2}[-/.][A-Za-z0-9]{1,3}[-/.]\d{2,4}|\d{4}-\d{2}-\d{2})\s+/.exec(rest);
  if (dateMatch) { parts.push({ x: cursorX, width: dateMatch[1].length * charW, text: dateMatch[1] }); cursorX += dateMatch[0].length * charW; rest = rest.slice(dateMatch[0].length); }
  const amounts: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = /\s+((?:\d{1,3}(?:,\d{2,3})*|\d+)(?:\.\d{1,2})?(?:\s*(?:Dr|Cr))?)$/i.exec(rest)) && amounts.length < 3) { amounts.unshift(m[1]); rest = rest.slice(0, m.index); }
  const refMatch = /\s+([A-Z0-9/-]*\d[A-Z0-9/-]*)$/.exec(rest);
  let ref: string | null = null;
  if (refMatch && refMatch[1].length >= 4 && rest.trim().split(/\s+/).length > 1) { ref = refMatch[1]; rest = rest.slice(0, refMatch.index); }
  if (rest.trim()) { parts.push({ x: cursorX, width: rest.length * charW, text: rest.trim() }); cursorX += rest.length * charW; }
  if (ref) { parts.push({ x: cursorX, width: ref.length * charW, text: ref }); cursorX += (ref.length + 1) * charW; }
  let tail = cell.x + cell.width;
  for (let i = amounts.length - 1; i >= 0; i -= 1) { const w = amounts[i].length * charW; parts.push({ x: tail - w, width: w, text: amounts[i] }); tail -= w + charW; }
  return parts.length > 1 ? parts.sort((a, b) => a.x - b.x) : [cell];
}
export function tableFromPdfRuns(runs: PdfTextRun[]): { headers: string[]; rows: string[][]; warnings: string[] } {
  const lines = groupLines(runs);
  // Header: one line, or up to three consecutive close lines whose labels wrap.
  let headerIndex = -1, headerSpan = 1, headerCells: Cell[] = [];
  for (let i = 0; i < lines.length && headerIndex < 0; i += 1) {
    for (let span = 1; span <= 3 && i + span <= lines.length; span += 1) {
      const slice = lines.slice(i, i + span);
      if (slice.some((l, k) => k > 0 && (l.page !== slice[0].page || slice[k - 1].y - l.y > 16))) break;
      const merged = span === 1 ? slice[0].cells : mergeVertically(slice);
      if (isHeader(merged)) {
        headerIndex = i; headerSpan = span; headerCells = merged;
        // absorb further wrapped label lines (e.g. "Amt.", "Balance") that only extend existing cells
        while (i + headerSpan < lines.length) {
          const next = lines[i + headerSpan];
          const prev = lines[i + headerSpan - 1];
          if (next.page !== prev.page || prev.y - next.y > 16) break;
          const overlapsAll = next.cells.every((c) => headerCells.some((k) => Math.min(k.x + k.width, c.x + c.width) - Math.max(k.x, c.x) > 0));
          const short = next.cells.every((c) => c.text.trim().length <= 16);
          if (!overlapsAll || !short || next.cells.some((c) => kindOf(c.text) !== "text") || (next.cells.length < 2 && prev.y - next.y > 9)) break;
          headerCells = mergeVertically([{ ...next, cells: headerCells }, next]);
          headerSpan += 1;
        }
        break;
      }
    }
  }
  if (headerIndex < 0) throw new Error("Could not recognise a transaction table (a header with date and amount columns). Use the bank's CSV export instead.");
  const headers = headerCells.map((c, i) => c.text.replace(/\s+/g, " ").trim() || `Column ${i + 1}`);
  const columns: Column[] = headerCells.map((c) => ({ left: c.x, right: c.x + Math.max(c.width, 1), center: c.x + Math.max(c.width, 1) / 2, regionLeft: -Infinity, regionRight: Infinity }));
  setRegions(columns);
  const body = lines.slice(headerIndex + headerSpan).filter((l) => !isHeader(l.cells) && !isHeader(mergeVertically([l])));
  // Widen numeric columns from the body so right-aligned numbers land in the right place.
  for (const line of body.slice(0, 60)) for (const cell of line.cells) {
    if (!looksLikeAmount(cell.text)) continue;
    const i = columnIndex(columns, cell.x, cell.x + cell.width, true);
    columns[i].left = Math.min(columns[i].left, cell.x); columns[i].right = Math.max(columns[i].right, cell.x + cell.width);
  }
  for (let i = 0; i < columns.length - 1; i += 1) if (columns[i].right > columns[i + 1].left) { const mid = (columns[i].right + columns[i + 1].left) / 2; columns[i].right = mid; columns[i + 1].left = mid; }
  setRegions(columns);
  const dateCol = Math.max(0, headers.findIndex((h) => HEADER.test(h)));
  const hasDate = (l: Line) => l.cells.some((c) => kindOf(c.text) === "date" || /^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b/.test(c.text));
  // Cluster lines into records anchored on lines that carry a date.
  type Record = { anchorY: number; page: number; lines: Line[] };
  const records: Record[] = [];
  let pending: Line[] = [];
  for (const line of body) {
    const joined = line.cells.map((c) => c.text).join(" ");
    if (/^(page \d+( of \d+)?|statement summary|closing balance|opening balance|total|grand total|\*\*)/i.test(joined.trim())) { pending = []; continue; }
    if (hasDate(line)) {
      const rec: Record = { anchorY: line.y, page: line.page, lines: [...pending.filter((p) => p.page === line.page && p.y - line.y <= ROW_SPREAD), line] };
      records.push(rec); pending = [];
    } else {
      const current = records.at(-1);
      if (current && current.page === line.page && current.anchorY - line.y <= ROW_SPREAD && current.anchorY - line.y > -ROW_SPREAD) current.lines.push(line);
      else pending.push(line);
    }
  }
  const rows: string[][] = [];
  for (const rec of records) {
    const values = columns.map(() => "");
    const cells = rec.lines.sort((a, b) => b.y - a.y).flatMap((l) => l.cells.flatMap((c) => splitWide(c, columns)));
    for (const cell of cells) {
      const i = columnIndex(columns, cell.x, cell.x + cell.width, kindOf(cell.text) !== "text");
      values[i] = `${values[i]}${values[i] ? " " : ""}${cell.text.trim()}`.trim();
    }
    if (values.some(Boolean) && values[dateCol]) rows.push(values);
  }
  return { headers, rows, warnings: ["PDF columns are inferred from text positions. Check amounts against the statement before committing."] };
}
