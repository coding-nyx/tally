import { ArrowLeftRight, CreditCard, Landmark, RotateCcw } from "lucide-react";
import { Money, Pill } from "@/components/ui/primitives";
import { fmtDate, KIND_LABEL, signedAmount } from "@/components/format";
import type { Currency } from "@/lib/core/money";
import type { TransactionView } from "@/lib/core/ledger.server";

export function TransactionRow({ t, currency, onClick, selected, onSelect, showAccount = true, perspectiveAccountId }: { t: TransactionView; currency: Currency; onClick?: () => void; selected?: boolean; onSelect?: (v: boolean) => void; showAccount?: boolean; perspectiveAccountId?: string }) {
  const transfer = ["transfer", "card_payment", "loan_payment", "loan_borrowing"].includes(t.kind);
  let amount = signedAmount(t);
  if (perspectiveAccountId) {
    const p = t.postings.find((x) => x.accountId === perspectiveAccountId);
    if (p) { const liability = t.accountId === perspectiveAccountId ? t.accountType === "credit_card" || t.accountType === "loan" : t.counterAccountType === "credit_card" || t.counterAccountType === "loan"; amount = (p.side === "debit") !== liability ? p.amountMinor : -p.amountMinor; if (liability) amount = -amount; }
  } else if (transfer) amount = -t.amountMinor;
  const Icon = t.kind === "card_payment" ? CreditCard : t.kind === "loan_payment" || t.kind === "loan_borrowing" ? Landmark : t.kind === "refund" || t.kind === "reversal" ? RotateCcw : ArrowLeftRight;
  const title = t.payee?.name || t.note || KIND_LABEL[t.kind] || t.kind;
  const sub = [fmtDate(t.date), transfer ? `${t.accountName} → ${t.counterAccountName}` : showAccount ? t.accountName : null, t.categoryName && !transfer ? t.categoryName : transfer ? KIND_LABEL[t.kind] : null, t.payee?.name && t.note && t.note !== t.payee.name ? t.note : null].filter(Boolean).join(" · ");
  return (
    <li className={`flex items-center gap-3 py-2.5 ${onClick ? "cursor-pointer row-hover -mx-2 px-2 rounded-lg" : ""}`} onClick={onClick}>
      {onSelect ? <input type="checkbox" checked={!!selected} onChange={(e) => onSelect(e.target.checked)} onClick={(e) => e.stopPropagation()} aria-label="Select" className="size-4 accent-[var(--accent)]" /> : null}
      <span className={`grid size-8 shrink-0 place-items-center rounded-full ${transfer ? "bg-track text-muted" : amount > 0 ? "bg-income/10 text-income" : "bg-expense/10 text-expense"}`}>{transfer || t.kind === "refund" || t.kind === "reversal" ? <Icon className="size-4" /> : <span className="text-xs font-semibold">{(t.categoryName ?? "?").slice(0, 1)}</span>}</span>
      <div className="min-w-0 flex-1"><p className="truncate font-medium text-sm">{title}{t.reversed ? <Pill tone="warn" className="ml-2">reversed</Pill> : null}{t.splits.length > 1 && !transfer && t.kind !== "loan_payment" ? <Pill className="ml-2">split</Pill> : null}</p><p className="truncate text-xs text-muted">{sub}</p></div>
      <Money minor={amount} currency={currency} sign className={`shrink-0 text-sm font-semibold ${transfer && !perspectiveAccountId ? "!text-muted" : ""}`} tone={transfer && !perspectiveAccountId ? "none" : "auto"} />
    </li>
  );
}
