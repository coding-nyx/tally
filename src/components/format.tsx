import { dateLabel, monthLabel } from "@/lib/core/dates";
export const KIND_LABEL: Record<string, string> = { expense: "Expense", income: "Income", transfer: "Transfer", card_payment: "Card payment", loan_payment: "Loan EMI", loan_borrowing: "Borrowed", refund: "Refund", opening: "Opening balance", opening_correction: "Opening correction", reconciliation: "Reconciliation", reversal: "Reversal" };
export const TYPE_LABEL: Record<string, string> = { bank: "Bank", cash: "Cash", credit_card: "Credit card", loan: "Loan", investment: "Investment" };
export const HOLDING_LABEL: Record<string, string> = { mutual_fund: "Mutual fund", stock: "Stock", etf: "ETF", gold: "Gold", fixed_deposit: "Fixed deposit", recurring_deposit: "Recurring deposit", ppf: "PPF", epf: "EPF", nps: "NPS", bond: "Bond", crypto: "Crypto", real_estate: "Real estate", other: "Other" };
export function fmtDate(date: string | null | undefined, withYear = false) { return date ? dateLabel(date, withYear) : "—"; }
export function fmtMonth(month: string, style: "short" | "long" = "short") { return monthLabel(month, style); }
/** Signed amount from the person's point of view for a transaction view. */
export function signedAmount(t: { kind: string; amountMinor: number; accountType?: string | null }) {
  if (t.kind === "income" || t.kind === "refund" || t.kind === "loan_borrowing") return t.amountMinor;
  if (t.kind === "expense" || t.kind === "loan_payment") return -t.amountMinor;
  return 0;
}
export function relativeDays(days: number) {
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return days > 0 ? `in ${days} days` : `${Math.abs(days)} days ago`;
}
export function pctLabel(value: number | null | undefined) { return value === null || value === undefined ? "—" : `${value > 0 ? "+" : ""}${value}%`; }
