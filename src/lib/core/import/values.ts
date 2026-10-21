/** Flexible date and amount parsing for bank/card exports. */
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
export type DateOrder = "dmy" | "mdy" | "ymd" | "auto";
const pad = (n: number) => String(n).padStart(2, "0");
function valid(y: number, m: number, d: number) {
  if (y < 1970 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}
function year(y: string) {
  const n = Number(y);
  return y.length === 2 ? (n >= 70 ? 1900 + n : 2000 + n) : n;
}
/** Returns an ISO date or null. `order` resolves purely-numeric ambiguity. */
export function parseDate(input: string, order: DateOrder = "auto"): string | null {
  let s = input.trim().replace(/\s+/g, " ");
  if (!s) return null;
  s = s.replace(/[,]/g, " ").replace(/\s+(\d{1,2}:\d{2}(:\d{2})?\s*(am|pm)?|\d{1,2}:\d{2}:\d{2}).*$/i, "").replace(/T\d{2}:\d{2}.*$/, "").trim();
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) return valid(Number(m[1]), Number(m[2]), Number(m[3]));
  if ((m = /^(\d{1,2})[-/. ]([a-z]{3,9})[-/. ,]*(\d{2}|\d{4})$/i.exec(s))) {
    const mon = MONTHS[m[2].slice(0, 3).toLowerCase()] ?? MONTHS[m[2].toLowerCase()];
    return mon ? valid(year(m[3]), mon, Number(m[1])) : null;
  }
  if ((m = /^([a-z]{3,9})[-/. ]+(\d{1,2})[-/. ,]*(\d{2}|\d{4})$/i.exec(s))) {
    const mon = MONTHS[m[1].slice(0, 3).toLowerCase()];
    return mon ? valid(year(m[3]), mon, Number(m[2])) : null;
  }
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s))) {
    const a = Number(m[1]), b = Number(m[2]), y = year(m[3]);
    if (order === "dmy") return valid(y, b, a);
    if (order === "mdy") return valid(y, a, b);
    if (a > 12 && b <= 12) return valid(y, b, a);
    if (b > 12 && a <= 12) return valid(y, a, b);
    return valid(y, b, a); // ambiguous: Indian statements are day-first
  }
  if ((m = /^(\d{2})(\d{2})(\d{4})$/.exec(s))) return order === "mdy" ? valid(Number(m[3]), Number(m[1]), Number(m[2])) : valid(Number(m[3]), Number(m[2]), Number(m[1]));
  return null;
}
/** Decides the numeric date order that parses every sample; prefers dmy when both work. */
export function inferDateOrder(samples: string[]): DateOrder {
  const numeric = samples.filter((s) => /^\s*\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}/.test(s));
  if (!numeric.length) return "auto";
  const okDmy = numeric.every((s) => parseDate(s, "dmy"));
  const okMdy = numeric.every((s) => parseDate(s, "mdy"));
  if (okDmy && !okMdy) return "dmy";
  if (okMdy && !okDmy) return "mdy";
  return "dmy";
}
export type ParsedAmount = { minor: number; sign: 1 | -1 | 0; indicator: "dr" | "cr" | null };
/** Parses "1,23,456.78", "₹ 1,234", "Rs.500 Cr", "(200.00)", "500-", "INR 10.5". Returns null when not numeric. */
export function parseAmount(input: string): ParsedAmount | null {
  let s = input.trim();
  if (!s || /^(-|—|nil|na|n\/a)$/i.test(s)) return null;
  let indicator: "dr" | "cr" | null = null;
  const tail = /(^|\s)(dr|cr|debit|credit)\.?\s*$/i.exec(s);
  const head = /^(dr|cr)\.?\s+/i.exec(s);
  if (tail) { indicator = tail[2].toLowerCase().startsWith("c") ? "cr" : "dr"; s = s.slice(0, tail.index).trim(); }
  else if (head) { indicator = head[1].toLowerCase() === "cr" ? "cr" : "dr"; s = s.slice(head[0].length).trim(); }
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  if (/-$/.test(s)) { negative = true; s = s.slice(0, -1); }
  s = s.replace(/^(rs\.?|inr|usd|₹|\$|us\$)\s*/i, "").replace(/\s*(rs\.?|inr|usd|₹|\$)$/i, "").replace(/[\s,]/g, "").replace(/^\+/, "");
  if (s.startsWith("-")) { negative = !negative || negative; negative = true; s = s.slice(1); }
  if (!/^\d+(\.\d+)?$/.test(s) && !/^\.\d+$/.test(s)) return null;
  const [whole = "0", frac = ""] = s.split(".");
  if (frac.length > 2 && Number(frac.slice(2)) !== 0) {
    // round half away from zero to two places
    const minor = Math.round(Number(`${whole}.${frac}`) * 100);
    if (!Number.isSafeInteger(minor)) return null;
    return { minor, sign: minor === 0 ? 0 : negative ? -1 : 1, indicator };
  }
  const minor = Number(whole) * 100 + Number(frac.slice(0, 2).padEnd(2, "0"));
  if (!Number.isSafeInteger(minor) || minor > 1_000_000_000_000) return null;
  return { minor, sign: minor === 0 ? 0 : negative ? -1 : 1, indicator };
}
export function looksLikeDate(value: string) {
  return parseDate(value) !== null;
}
export function looksLikeAmount(value: string) {
  const v = value.trim();
  if (!v) return false;
  if (!/\d/.test(v)) return false;
  if (/^\d{4}-\d{2}-\d{2}/.test(v) || /^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}/.test(v)) return false;
  return parseAmount(v) !== null && !/^\d{9,}$/.test(v.replace(/[\s,]/g, ""));
}
