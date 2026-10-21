import { inferDateOrder, looksLikeAmount, looksLikeDate, parseAmount, type DateOrder } from "./values.ts";
export type AmountMode =
  | { mode: "debit_credit"; debitColumn: number; creditColumn: number }
  | { mode: "signed"; amountColumn: number; positiveIs: "in" | "out" }
  | { mode: "indicator"; amountColumn: number; indicatorColumn: number; debitValues?: string[] }
  | { mode: "suffix"; amountColumn: number };
export type Mapping = { dateColumn: number; descriptionColumns: number[]; referenceColumn: number | null; balanceColumn: number | null; dateOrder: DateOrder; amount: AmountMode; skipRowsMatching?: string | null };
export type Profile = { id: string; label: string; match: (headers: string[]) => boolean; apply?: (m: Mapping, headers: string[]) => Mapping };
const H = (headers: string[]) => headers.map((h) => h.toLowerCase().replace(/\s+/g, " ").trim());
const has = (hs: string[], re: RegExp) => hs.some((h) => re.test(h));
export const PROFILES: Profile[] = [
  { id: "hdfc", label: "HDFC Bank", match: (hs) => has(hs, /^narration$/) && has(hs, /withdrawal amt/) && has(hs, /deposit amt/) },
  { id: "icici", label: "ICICI Bank", match: (hs) => has(hs, /transaction remarks/) && has(hs, /withdrawal amount/) },
  { id: "sbi", label: "State Bank of India", match: (hs) => has(hs, /^txn date$/) && has(hs, /ref no\.?\/cheque no/) },
  { id: "axis", label: "Axis Bank", match: (hs) => has(hs, /^tran date$/) && has(hs, /^particulars$/) },
  { id: "kotak", label: "Kotak Mahindra Bank", match: (hs) => has(hs, /transaction details/) && has(hs, /^dr\s*\/\s*cr$/) },
  { id: "federal", label: "Federal Bank / Jupiter", match: (hs) => has(hs, /^particulars$/) && has(hs, /^withdrawals?$/) && has(hs, /^deposits?$/) },
  { id: "indian", label: "Indian Bank", match: (hs) => has(hs, /^description$/) && has(hs, /^debit$/) && has(hs, /^credit$/) && has(hs, /^reference$/) },
  { id: "amex", label: "American Express", match: (hs) => has(hs, /^date$/) && has(hs, /^description$/) && has(hs, /^amount$/) && has(hs, /card member|extended details/) },
  { id: "generic_card", label: "Card statement", match: (hs) => has(hs, /^date$/) && has(hs, /^description|merchant$/) && has(hs, /^amount/) && !has(hs, /balance/) },
];
const pick = (hs: string[], patterns: RegExp[], exclude: number[] = []) => {
  for (const p of patterns) { const i = hs.findIndex((h, idx) => !exclude.includes(idx) && p.test(h)); if (i >= 0) return i; }
  return -1;
};
export function detectProfile(headers: string[]) {
  const hs = H(headers);
  return PROFILES.find((p) => p.match(hs)) ?? null;
}
/** Proposes a mapping from headers plus a few sample rows. Returns null when no date or amount column can be found. */
export function suggestMapping(headers: string[], rows: string[][], accountType: "bank" | "cash" | "credit_card" | "loan" | "investment" = "bank"): Mapping | null {
  const hs = H(headers);
  const sample = rows.slice(0, 25);
  const colHas = (i: number, test: (v: string) => boolean, min = 0.5) => { const vals = sample.map((r) => r[i] ?? "").filter((v) => v !== ""); return vals.length > 0 && vals.filter(test).length / vals.length >= min; };
  let dateColumn = pick(hs, [/^(txn|tran|transaction|posting|post|booking) ?date$/, /^date$/, /transaction date/, /^value ?(date|dt)$/, /date/]);
  if (dateColumn < 0 || !colHas(dateColumn, looksLikeDate)) {
    dateColumn = hs.findIndex((_, i) => colHas(i, looksLikeDate, 0.8));
  }
  if (dateColumn < 0) return null;
  const used = [dateColumn];
  const debit = pick(hs, [/^debit( amount| amt\.?)?( \(inr ?\))?$/, /^withdrawal(s| amt\.?| amount)?( \(inr ?\))?$/, /^(money out|paid out|dr amount|debits?)$/, /withdrawal/, /^debit/], used);
  const credit = pick(hs, [/^credit( amount| amt\.?)?( \(inr ?\))?$/, /^deposit(s| amt\.?| amount)?( \(inr ?\))?$/, /^(money in|paid in|cr amount|credits?)$/, /deposit/, /^credit/], used);
  const indicator = pick(hs, [/^dr ?\/ ?cr$/, /^cr ?\/ ?dr$/, /^(type|txn type|transaction type|dr\/cr indicator|indicator)$/], used);
  const amountCol = pick(hs, [/^amount( \(inr ?\))?$/, /^transaction amount/, /^amount/, /amount/, /^value$/], used);
  const balanceColumn = pick(hs, [/closing balance/, /^balance( \(inr ?\))?$/, /running balance/, /available balance/, /balance/], used);
  const referenceColumn = pick(hs, [/^(ref(erence)?( no\.?| number)?|chq\.?\/ref\.? ?no\.?|cheque number|ref no\.?\/cheque no\.?|utr|transaction id|txn id|chq no)$/, /ref/, /cheque|chq/], used);
  const descriptionColumns = hs.map((h, i) => ({ h, i })).filter(({ h, i }) => ![dateColumn, debit, credit, amountCol, balanceColumn, referenceColumn, indicator].includes(i) && /narration|description|particulars|details|remarks|merchant|memo|payee|name|transaction/.test(h)).map((x) => x.i);
  if (!descriptionColumns.length) {
    // fall back to the longest text column
    let bestI = -1, bestLen = 0;
    hs.forEach((_, i) => { if ([dateColumn, debit, credit, amountCol, balanceColumn, referenceColumn, indicator].includes(i)) return; const len = sample.reduce((s, r) => s + (r[i]?.length ?? 0), 0); if (len > bestLen && !colHas(i, looksLikeAmount, 0.8)) { bestLen = len; bestI = i; } });
    if (bestI >= 0) descriptionColumns.push(bestI);
  }
  let amount: AmountMode | null = null;
  if (debit >= 0 && credit >= 0 && debit !== credit) amount = { mode: "debit_credit", debitColumn: debit, creditColumn: credit };
  else if (amountCol >= 0 && indicator >= 0) amount = { mode: "indicator", amountColumn: amountCol, indicatorColumn: indicator };
  else if (amountCol >= 0 && colHas(amountCol, (v) => /\b(dr|cr)\.?$/i.test(v.trim()), 0.6)) amount = { mode: "suffix", amountColumn: amountCol };
  else if (amountCol >= 0) {
    amount = { mode: "signed", amountColumn: amountCol, positiveIs: inferPositive(sample, amountCol, balanceColumn, accountType) };
  } else if (debit >= 0 || credit >= 0) {
    const only = debit >= 0 ? debit : credit;
    amount = { mode: "signed", amountColumn: only, positiveIs: debit >= 0 ? "out" : "in" };
  } else {
    // choose the most numeric non-date column
    const numericCols = hs.map((_, i) => i).filter((i) => i !== dateColumn && i !== balanceColumn && colHas(i, looksLikeAmount, 0.8));
    if (!numericCols.length) return null;
    const col = numericCols[0];
    amount = { mode: "signed", amountColumn: col, positiveIs: inferPositive(sample, col, balanceColumn, accountType) };
  }
  const dateOrder = inferDateOrder(sample.map((r) => r[dateColumn] ?? ""));
  return { dateColumn, descriptionColumns, referenceColumn: referenceColumn >= 0 ? referenceColumn : null, balanceColumn: balanceColumn >= 0 ? balanceColumn : null, dateOrder, amount };
}
/** For signed single-column amounts, use the running balance to learn which sign means money in; else fall back on account type. */
function inferPositive(sample: string[][], amountCol: number, balanceCol: number, accountType: string): "in" | "out" {
  if (balanceCol >= 0) {
    let agreeIn = 0, agreeOut = 0;
    for (let i = 1; i < sample.length; i += 1) {
      const a = parseAmount(sample[i][amountCol] ?? ""), b0 = parseAmount(sample[i - 1][balanceCol] ?? ""), b1 = parseAmount(sample[i][balanceCol] ?? "");
      if (!a || !b0 || !b1 || a.sign === 0) continue;
      const delta = b1.minor * (b1.sign || 1) - b0.minor * (b0.sign || 1);
      const signed = a.minor * a.sign;
      if (delta === signed) agreeIn += 1; else if (delta === -signed) agreeOut += 1;
    }
    if (agreeIn || agreeOut) {
      // rows could be newest-first; both orientations were counted symmetrically so take the majority after also testing reversed order
      let revIn = 0, revOut = 0;
      for (let i = sample.length - 1; i > 0; i -= 1) {
        const a = parseAmount(sample[i - 1][amountCol] ?? ""), b0 = parseAmount(sample[i][balanceCol] ?? ""), b1 = parseAmount(sample[i - 1][balanceCol] ?? "");
        if (!a || !b0 || !b1 || a.sign === 0) continue;
        const delta = b1.minor * (b1.sign || 1) - b0.minor * (b0.sign || 1);
        const signed = a.minor * a.sign;
        if (delta === signed) revIn += 1; else if (delta === -signed) revOut += 1;
      }
      const inScore = Math.max(agreeIn, revIn), outScore = Math.max(agreeOut, revOut);
      if (inScore !== outScore) return inScore > outScore ? "in" : "out";
    }
  }
  return accountType === "credit_card" ? "out" : "in";
}
