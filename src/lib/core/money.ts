export type Currency = "INR" | "USD";
export const CURRENCIES: Currency[] = ["INR", "USD"];
export const MAX_MINOR = 1_000_000_000_000;

export function formatMoney(minor: number | null | undefined, currency: Currency = "INR", opts: { compact?: boolean; sign?: boolean } = {}) {
  if (minor === null || minor === undefined || !Number.isFinite(minor)) return "—";
  const value = Math.trunc(minor);
  const abs = Math.abs(value) / 100;
  const locale = currency === "INR" ? "en-IN" : "en-US";
  let text: string;
  if (opts.compact && abs >= 100000) {
    if (currency === "INR") {
      if (abs >= 1e7) text = `₹${(abs / 1e7).toFixed(2)} Cr`;
      else text = `₹${(abs / 1e5).toFixed(2)} L`;
    } else text = new Intl.NumberFormat(locale, { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 }).format(abs);
  } else {
    text = new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(abs);
  }
  if (value < 0) return `−${text}`;
  if (opts.sign && value > 0) return `+${text}`;
  return text;
}
export function minorToInput(minor: number): string {
  const abs = Math.abs(Math.trunc(minor));
  return `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
/** Parses "1,234.50", "₹1 234", "1234" into integer minor units. Returns null when invalid. */
export function parseMoneyInput(input: string): number | null {
  const cleaned = input.trim().replace(/[₹$\s,]/g, "").replace(/^rs\.?/i, "");
  if (!/^-?\d+(\.\d{0,2})?$/.test(cleaned)) return null;
  const negative = cleaned.startsWith("-");
  const [whole, frac = ""] = cleaned.replace(/^-/, "").split(".");
  const minor = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(minor) || minor > MAX_MINOR) return null;
  return negative ? -minor : minor;
}
export function sumMinor(values: Array<number | null | undefined>) {
  let total = 0n;
  for (const v of values) if (typeof v === "number" && Number.isFinite(v)) total += BigInt(Math.trunc(v));
  if (total > BigInt(Number.MAX_SAFE_INTEGER) || total < BigInt(Number.MIN_SAFE_INTEGER)) throw new Error("Total exceeds safe integer precision.");
  return Number(total);
}
export function pct(part: number, whole: number) {
  if (!whole) return 0;
  return Math.round((part / whole) * 1000) / 10;
}
