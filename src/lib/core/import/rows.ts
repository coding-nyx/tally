import { createHash } from "node:crypto";
import { parseAmount, parseDate } from "./values.ts";
import type { Mapping } from "./detect.ts";
import { normalizeDescription } from "../text.ts";

export type DraftRow = { rowNumber: number; raw: string[]; date: string | null; movementMinor: number | null; description: string; reference: string | null; balanceMinor: number | null; error: string | null };
/**
 * Builds normalised rows. `movementMinor` is the change to the account's displayed balance:
 * money in / debt reduced is negative for liabilities (card payments), positive for assets (deposits).
 * Liability accounts (cards, loans) show debt as positive, so a purchase is positive movement.
 */
export function buildRows(table: { headers: string[]; rows: string[][] }, mapping: Mapping, liability: boolean): DraftRow[] {
  const skip = mapping.skipRowsMatching ? new RegExp(mapping.skipRowsMatching, "i") : null;
  const out: DraftRow[] = [];
  let pendingContinuation: DraftRow | null = null;
  table.rows.forEach((raw, index) => {
    const rowNumber = index + 1;
    const joined = raw.join(" ");
    if (skip && skip.test(joined)) return;
    const dateValue = raw[mapping.dateColumn] ?? "";
    const date = parseDate(dateValue, mapping.dateOrder);
    const description = mapping.descriptionColumns.map((c) => raw[c] ?? "").join(" ").replace(/\s+/g, " ").trim();
    const reference = mapping.referenceColumn !== null ? (raw[mapping.referenceColumn] ?? "").trim() || null : null;
    const balance = mapping.balanceColumn !== null ? parseAmount(raw[mapping.balanceColumn] ?? "") : null;
    const balanceMinor = balance ? balance.minor * (balance.sign || 1) * (balance.indicator === "dr" && !liability ? -1 : 1) : null;
    const amount = amountOf(raw, mapping, liability);
    if (!date && amount.kind === "none" && description && pendingContinuation) {
      // multi-line narration continuation
      pendingContinuation.description = `${pendingContinuation.description} ${description}`.trim();
      pendingContinuation.raw = pendingContinuation.raw.map((v, i) => (i === mapping.descriptionColumns[0] ? `${v} ${description}`.trim() : v));
      return;
    }
    let error: string | null = null;
    if (!date) error = dateValue ? `Unreadable date "${dateValue}"` : "Missing date";
    else if (amount.kind === "none") error = "No amount in this row";
    else if (amount.kind === "both") error = "Both debit and credit have values";
    else if (amount.kind === "invalid") error = `Unreadable amount "${amount.text}"`;
    const row: DraftRow = { rowNumber, raw, date, movementMinor: amount.kind === "ok" ? amount.movementMinor : null, description: description || "(no description)", reference, balanceMinor, error };
    out.push(row);
    pendingContinuation = error ? null : row;
  });
  return out;
}
type AmountResult = { kind: "ok"; movementMinor: number } | { kind: "none" } | { kind: "both" } | { kind: "invalid"; text: string };
function amountOf(raw: string[], mapping: Mapping, liability: boolean): AmountResult {
  const a = mapping.amount;
  const inSign = liability ? -1 : 1; // money coming in reduces debt
  if (a.mode === "debit_credit") {
    const d = (raw[a.debitColumn] ?? "").trim(), c = (raw[a.creditColumn] ?? "").trim();
    const pd = d ? parseAmount(d) : null, pc = c ? parseAmount(c) : null;
    if (d && !pd) return { kind: "invalid", text: d };
    if (c && !pc) return { kind: "invalid", text: c };
    const dv = pd?.minor ?? 0, cv = pc?.minor ?? 0;
    if (dv && cv) return { kind: "both" };
    if (!dv && !cv) return { kind: "none" };
    return { kind: "ok", movementMinor: dv ? -dv * inSign : cv * inSign };
  }
  const text = (raw[a.amountColumn] ?? "").trim();
  if (!text) return { kind: "none" };
  const p = parseAmount(text);
  if (!p) return { kind: "invalid", text };
  if (p.minor === 0) return { kind: "none" };
  if (a.mode === "indicator") {
    const ind = (raw[a.indicatorColumn] ?? "").trim().toLowerCase();
    const debitValues = (a.debitValues ?? ["dr", "d", "debit", "withdrawal", "out", "purchase"]).map((v) => v.toLowerCase());
    const isDebit = debitValues.includes(ind) || /^dr/.test(ind) || /debit|withdraw|purchase|charge/.test(ind);
    return { kind: "ok", movementMinor: isDebit ? -p.minor * inSign : p.minor * inSign };
  }
  if (a.mode === "suffix") {
    if (!p.indicator) return { kind: "ok", movementMinor: p.sign < 0 ? -p.minor * inSign : p.minor * inSign };
    return { kind: "ok", movementMinor: p.indicator === "dr" ? -p.minor * inSign : p.minor * inSign };
  }
  // signed
  if (p.indicator) return { kind: "ok", movementMinor: p.indicator === "dr" ? -p.minor * inSign : p.minor * inSign };
  const positiveIn = a.positiveIs === "in";
  const isIn = p.sign >= 0 ? positiveIn : !positiveIn;
  return { kind: "ok", movementMinor: isIn ? p.minor * inSign : -p.minor * inSign };
}
/** Exact identity of a statement line, stable across files from the same bank. */
/** Description key that does not depend on the evolving noise-word list: lowercase alphanumerics with long digit runs removed. */
export function descriptionKey(description: string) {
  return normalizeDescription(description).replace(/\d{4,}/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 48);
}
export function fingerprint(accountId: string, date: string, movementMinor: number, description: string, reference: string | null) {
  const key = reference && reference.replace(/\D/g, "").length >= 6 ? `ref:${reference.replace(/\s+/g, "").toLowerCase()}` : `desc:${descriptionKey(description)}`;
  return createHash("sha256").update(`${accountId}|${date}|${movementMinor}|${key}`).digest("hex");
}
/** Infers period and opening/closing from rows (handles newest-first files). */
export function inferPeriod(rows: DraftRow[]) {
  const dated = rows.filter((r) => r.date && r.movementMinor !== null);
  if (!dated.length) return { periodFrom: null, periodTo: null, openingMinor: null, closingMinor: null, newestFirst: false };
  const dates = dated.map((r) => r.date!).sort();
  const newestFirst = dated.length > 1 && dated[0].date! > dated[dated.length - 1].date!;
  const first = newestFirst ? dated[dated.length - 1] : dated[0];
  const last = newestFirst ? dated[0] : dated[dated.length - 1];
  const openingMinor = first.balanceMinor !== null && first.movementMinor !== null ? first.balanceMinor - first.movementMinor : null;
  return { periodFrom: dates[0], periodTo: dates[dates.length - 1], openingMinor, closingMinor: last.balanceMinor, newestFirst };
}
