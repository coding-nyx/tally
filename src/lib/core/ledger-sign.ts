const TRANSFER_KINDS = new Set(["transfer", "card_payment", "loan_payment", "loan_borrowing"]);
const SPECIAL_KINDS = new Set(["reconciliation", "opening", "opening_correction"]);

/**
 * Compute the signed display/export amount for a transaction.
 * When `perspectiveAccountId` is provided (e.g. account detail view, account-filtered
 * Transactions list, or account-scoped CSV export), transfers and payments reflect the
 * cash-flow direction from that account's perspective (positive for inflows/debt reductions,
 * negative for outflows/charges).
 */
export function perspectiveSignedAmount(
  t: {
    kind: string;
    amountMinor: number;
    accountId: string | null;
    accountType?: string | null;
    counterAccountType?: string | null;
    loanAccountId?: string | null;
    postings: Array<{ accountId?: string | null; side: "debit" | "credit"; amountMinor: number }>;
  },
  perspectiveAccountId?: string,
): { amountMinor: number; neutralPerspective: boolean } {
  const transfer = TRANSFER_KINDS.has(t.kind);
  const special = SPECIAL_KINDS.has(t.kind);

  if (perspectiveAccountId) {
    const p = t.postings.find((x) => x.accountId === perspectiveAccountId);
    if (p) {
      const liability =
        t.accountId === perspectiveAccountId
          ? t.accountType === "credit_card" || t.accountType === "loan"
          : t.counterAccountType === "credit_card" || t.counterAccountType === "loan";
      let amount = (p.side === "debit") !== liability ? p.amountMinor : -p.amountMinor;
      if (liability) amount = -amount;
      return { amountMinor: amount, neutralPerspective: false };
    }
    if (t.kind === "loan_payment" && t.loanAccountId === perspectiveAccountId) {
      return { amountMinor: t.amountMinor, neutralPerspective: true };
    }
  }

  if (transfer) {
    return { amountMinor: -t.amountMinor, neutralPerspective: false };
  }

  if (special) {
    const p = t.postings.find((x) => x.accountId === t.accountId);
    if (p) {
      const liability = t.accountType === "credit_card" || t.accountType === "loan";
      const amount = (p.side === "debit") !== liability ? p.amountMinor : -p.amountMinor;
      return { amountMinor: amount, neutralPerspective: false };
    }
  }

  if (t.kind === "income" || t.kind === "refund" || t.kind === "loan_borrowing") {
    return { amountMinor: t.amountMinor, neutralPerspective: false };
  }
  if (t.kind === "expense") {
    return { amountMinor: -t.amountMinor, neutralPerspective: false };
  }
  return { amountMinor: t.amountMinor, neutralPerspective: false };
}

/**
 * Compute FY selector options anchored to `currentFy` so selecting an earlier
 * financial year never drops the current financial year from the dropdown.
 */
export function financialYearOptions(currentFy: string, selectedFy: string, pastCount = 3): string[] {
  const baseYear = Number(currentFy.slice(0, 4));
  const out = new Set<string>([currentFy, selectedFy]);
  if (Number.isFinite(baseYear)) {
    for (let d = 0; d >= -pastCount; d -= 1) {
      const y = baseYear + d;
      out.add(`${y}-${String((y + 1) % 100).padStart(2, "0")}`);
    }
  }
  return [...out].sort().reverse();
}
