/** Normalisation helpers shared by payee memory, rules and import fingerprints. */
const NOISE = new Set([
  "upi", "upiout", "upiin", "upi/dr", "upi/cr", "neft", "nft", "imps", "rtgs", "pos", "atm", "ach", "nach", "ecs", "mb", "ib", "txn", "ref", "to", "from", "by", "transfer", "payment", "dr", "cr", "debit", "credit", "ltd", "pvt", "limited", "private", "india", "in", "the", "and", "of",
  "auto", "autopay", "autodebit", "online", "mobile", "net", "banking", "chq", "cheque", "trf", "fund", "funds", "p2a", "p2m", "vps", "sal", "salary", "bill", "pay", "paid", "paytm", "phonepe", "gpay", "googlepay", "bhim", "ybl", "okaxis", "okhdfcbank", "oksbi", "okicici", "apl", "rapl", "ibl", "axl", "paytmqr", "collect", "request", "int", "inb", "ltd.", "com", "www", "via",
]);
export function normalizeDescription(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9@. ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
/** Alpha tokens that survive after removing references, digits and payment-rail noise. */
export function merchantTokens(text: string): string[] {
  const raw = text.normalize("NFKC").toLowerCase().replace(/[\\/|,;:()[\]{}*#_-]+/g, " ");
  const tokens = raw.split(/\s+/).flatMap((t) => t.split("@")[0].split(".")).map((t) => t.trim()).filter(Boolean);
  const out: string[] = [];
  for (const token of tokens) {
    if (NOISE.has(token)) continue;
    if (/^\d+$/.test(token)) continue;
    if (/^[a-z]{1,2}$/.test(token)) continue;
    if (/\d{6,}/.test(token)) continue;
    const alpha = token.replace(/\d+/g, "");
    if (alpha.length < 3) continue;
    out.push(alpha.slice(0, 32));
    if (out.length >= 4) break;
  }
  return out;
}
/** A stable merchant key: the first meaningful token, used for learned rules and payee grouping. */
export function merchantKey(text: string): string | null {
  return merchantTokens(text)[0] ?? null;
}
export function titleCase(text: string) {
  return text.replace(/\b([a-z])/g, (m) => m.toUpperCase());
}
export function tokenSimilarity(a: string, b: string) {
  const ta = new Set(merchantTokens(a));
  const tb = new Set(merchantTokens(b));
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared += 1;
  return shared / Math.max(ta.size, tb.size);
}
