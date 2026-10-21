import { looksLikeAmount, looksLikeDate } from "./values.ts";
export type RawTable = { headers: string[]; rows: string[][]; delimiter: string; headerRow: number; preamble: string[]; footer: string[] };
export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 20_000;
const HEADER_WORDS = /\b(date|txn|transaction|value date|narration|description|particulars|details|remarks|debit|credit|withdrawal|deposit|amount|balance|dr|cr|cheque|chq|ref)\b/i;

export function sniffDelimiter(text: string): string {
  const sample = text.split(/\r?\n/).slice(0, 40).filter((l) => l.trim());
  const candidates = [",", "\t", ";", "|"];
  let best = ",", bestScore = -1;
  for (const d of candidates) {
    const counts = sample.map((l) => countOutsideQuotes(l, d));
    const nonZero = counts.filter((c) => c > 0);
    if (!nonZero.length) continue;
    const mode = nonZero.sort((a, b) => a - b)[Math.floor(nonZero.length / 2)];
    const consistent = counts.filter((c) => c === mode).length;
    const score = consistent * 10 + mode;
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}
function countOutsideQuotes(line: string, d: string) {
  let n = 0, q = false;
  for (const ch of line) { if (ch === '"') q = !q; else if (ch === d && !q) n += 1; }
  return n;
}
export function parseRecords(text: string, delimiter: string): string[][] {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records: string[][] = [];
  let record: string[] = [], field = "", quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i], next = source[i + 1];
    if (quoted) {
      if (ch === '"' && next === '"') { field += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else field += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === delimiter) { record.push(field); field = ""; continue; }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && next === "\n") i += 1;
      record.push(field); field = "";
      if (record.some((c) => c.trim() !== "")) records.push(record.map((c) => c.trim()));
      record = [];
      continue;
    }
    field += ch;
  }
  record.push(field);
  if (record.some((c) => c.trim() !== "")) records.push(record.map((c) => c.trim()));
  return records;
}
/** Scores how header-like a record is and whether the next records contain dates and amounts under it. */
function headerScore(records: string[][], index: number) {
  const row = records[index];
  const filled = row.filter((c) => c !== "");
  if (filled.length < 3) return 0;
  const words = filled.filter((c) => HEADER_WORDS.test(c)).length;
  if (words < 2) return 0;
  const numericCells = filled.filter((c) => looksLikeAmount(c) || looksLikeDate(c)).length;
  if (numericCells > filled.length / 2) return 0;
  let support = 0;
  for (let j = index + 1; j < Math.min(records.length, index + 6); j += 1) {
    const r = records[j];
    if (r.some(looksLikeDate) && r.some(looksLikeAmount)) support += 1;
  }
  return words * 2 + support * 3 + Math.min(filled.length, 8);
}
export function tableFromText(text: string): RawTable {
  if (new TextEncoder().encode(text).byteLength > MAX_IMPORT_BYTES) throw new Error("This file is over the 10 MB import limit.");
  const delimiter = sniffDelimiter(text);
  const records = parseRecords(text, delimiter);
  if (records.length < 2) throw new Error("The file needs a header row and at least one transaction row.");
  let headerRow = -1, best = 0;
  for (let i = 0; i < Math.min(records.length - 1, 60); i += 1) {
    const score = headerScore(records, i);
    if (score > best) { best = score; headerRow = i; }
  }
  if (headerRow < 0) {
    // No recognisable header: synthesise one when rows already look like transactions.
    if (records[0].some(looksLikeDate) && records[0].some(looksLikeAmount)) {
      const width = Math.max(...records.map((r) => r.length));
      const headers = Array.from({ length: width }, (_, i) => `Column ${i + 1}`);
      return finish(headers, records, delimiter, -1, []);
    }
    throw new Error("Could not find a header row with date and amount columns. Export the statement as CSV from your bank, or map the columns manually.");
  }
  const headers = records[headerRow].map((h, i) => h.replace(/\s+/g, " ").trim() || `Column ${i + 1}`);
  return finish(headers, records.slice(headerRow + 1), delimiter, headerRow, records.slice(0, headerRow).map((r) => r.join(" ").trim()));
}
function finish(headers: string[], body: string[][], delimiter: string, headerRow: number, preamble: string[]): RawTable {
  const seen = new Map<string, number>();
  const unique = headers.map((h) => { const n = (seen.get(h.toLowerCase()) ?? 0) + 1; seen.set(h.toLowerCase(), n); return n > 1 ? `${h} ${n}` : h; });
  // Trim footer: trailing rows with no date cell (totals, legends, disclaimers).
  let end = body.length;
  while (end > 0 && !body[end - 1].some(looksLikeDate)) end -= 1;
  const footer = body.slice(end).map((r) => r.join(" ").trim()).filter(Boolean);
  const rows = body.slice(0, end).filter((r) => r.some((c) => c !== "")).map((r) => {
    if (r.length > unique.length) return [...r.slice(0, unique.length - 1), r.slice(unique.length - 1).join(" ")];
    return [...r, ...Array(unique.length - r.length).fill("")];
  });
  if (rows.length > MAX_IMPORT_ROWS) throw new Error("This file has more than 20,000 rows. Split it first.");
  return { headers: unique, rows, delimiter, headerRow, preamble, footer };
}
