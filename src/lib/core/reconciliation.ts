import { daysBetween } from "./dates.ts";

export type ReconcileAccountType = "bank" | "cash" | "credit_card" | "loan" | "investment";

export type ReconcileAccountInput = {
  accountId: string;
  name: string;
  type: ReconcileAccountType;
  liability: boolean;
  ledgerMinor: number;
  actualMinor: number;
  marketValueMinor: number | null;
  holdingsCount: number;
  opening: { date: string; balanceMinor: number } | null;
  earliestTxDate: string | null;
  loanEmiMinor: number | null;
};

export type ReconcileRecentTx = {
  id: string;
  date: string;
  kind: string;
  accountId: string;
  amountMinor: number;
  signedEffectMinor: number;
  label: string;
};

export type ReconcileDraftImport = {
  id: string;
  accountId: string;
  fileName: string | null;
  newCount: number;
  errorCount: number;
  netNewMinor: number;
};

export type CrossAccountSuggestion = {
  kind: "transfer" | "card_payment" | "loan_borrowing" | "loan_payment";
  fromAccountId: string;
  fromAccountName: string;
  toAccountId: string;
  toAccountName: string;
  amountMinor: number;
  principalMinor?: number;
  interestMinor?: number;
  reason: string;
};

export type AccountFinding =
  | { kind: "missing_opening"; message: string; suggestedOpeningMinor: number }
  | { kind: "possible_duplicate"; message: string; eventIds: [string, string]; amountMinor: number; date: string; label: string }
  | { kind: "draft_import"; message: string; importId: string; newCount: number; netNewMinor: number }
  | { kind: "investment_valuation"; message: string; holdingsCount: number; marketValueMinor: number | null };

export type AccountReconciliationDiagnosis = {
  accountId: string;
  name: string;
  type: ReconcileAccountType;
  liability: boolean;
  ledgerMinor: number;
  actualMinor: number;
  differenceMinor: number;
  status: "matched" | "discrepant";
  canAdjustOpening: boolean;
  suggestedOpeningMinor: number | null;
  findings: AccountFinding[];
};

export type ReconciliationDiagnosis = {
  asOf: string;
  accounts: AccountReconciliationDiagnosis[];
  crossAccountSuggestions: CrossAccountSuggestion[];
  summary: {
    totalAccounts: number;
    matchedCount: number;
    discrepantCount: number;
    totalAbsDifferenceMinor: number;
  };
};

/**
 * Signed cashflow effect needed to bring the account from ledgerMinor to actualMinor.
 * For assets, positive diff means inflow (+). For liabilities, positive diff means debt increased (- cashflow).
 */
export function cashEffectForAccount(liability: boolean, differenceMinor: number): number {
  return liability ? -differenceMinor : differenceMinor;
}

export function diagnoseDiscrepancies(input: {
  asOf: string;
  accounts: ReconcileAccountInput[];
  recentTransactions: ReconcileRecentTx[];
  draftImports: ReconcileDraftImport[];
}): ReconciliationDiagnosis {
  const { asOf, accounts, recentTransactions, draftImports } = input;

  const diagnosed: AccountReconciliationDiagnosis[] = accounts.map((acc) => {
    const compareBase = acc.type === "investment" && acc.holdingsCount > 0 && acc.marketValueMinor !== null ? acc.marketValueMinor : acc.ledgerMinor;
    const differenceMinor = acc.actualMinor - compareBase;
    const status = differenceMinor === 0 ? "matched" : "discrepant";
    const findings: AccountFinding[] = [];

    const canAdjustOpening = acc.type !== "investment" || acc.holdingsCount === 0
      ? !acc.opening || asOf >= acc.opening.date
      : false;
    const suggestedOpeningMinor = canAdjustOpening ? (acc.opening?.balanceMinor ?? 0) + differenceMinor : null;

    if (status === "discrepant") {
      if (acc.type === "investment" && acc.holdingsCount > 0) {
        findings.push({
          kind: "investment_valuation",
          holdingsCount: acc.holdingsCount,
          marketValueMinor: acc.marketValueMinor,
          message: `This investment account has ${acc.holdingsCount} holding${acc.holdingsCount === 1 ? "" : "s"}. Update holding valuations so market value matches your broker without altering contributed cost.`,
        });
      }

      if (!acc.opening && (acc.type === "bank" || acc.type === "cash")) {
        findings.push({
          kind: "missing_opening",
          suggestedOpeningMinor: suggestedOpeningMinor ?? acc.actualMinor,
          message: "No opening balance is set on this account. Setting the opening balance aligns the ledger without affecting spending or income.",
        });
      }

      // Pending draft imports on this account
      for (const imp of draftImports) {
        if (imp.accountId !== acc.accountId) continue;
        if (imp.newCount > 0 || imp.errorCount > 0) {
          findings.push({
            kind: "draft_import",
            importId: imp.id,
            newCount: imp.newCount,
            netNewMinor: imp.netNewMinor,
            message: `Draft import "${imp.fileName ?? "Pasted rows"}" has ${imp.newCount} unposted row${imp.newCount === 1 ? "" : "s"}${imp.errorCount ? ` and ${imp.errorCount} needing review` : ""}.`,
          });
        }
      }

      // Suspected duplicate transactions within ±3 days on this account whose amount matches |differenceMinor|
      const mine = recentTransactions
        .filter((t) => t.accountId === acc.accountId && t.date <= asOf)
        .sort((a, b) => a.date.localeCompare(b.date));
      const absDiff = Math.abs(differenceMinor);
      const seenPairs = new Set<string>();
      for (let i = 0; i < mine.length; i += 1) {
        for (let j = i + 1; j < mine.length; j += 1) {
          const a = mine[i];
          const b = mine[j];
          if (daysBetween(a.date, b.date) > 3) break;
          if (a.amountMinor !== b.amountMinor || a.signedEffectMinor !== b.signedEffectMinor) continue;
          // Reversing one of these duplicates shifts ledger by -a.signedEffectMinor (in asset/liability display terms).
          // Check if reversing one of them moves toward actualMinor (exact match on amount and direction).
          if (a.amountMinor !== absDiff) continue;
          if (-a.signedEffectMinor !== differenceMinor) continue;
          const pairKey = `${a.id}:${b.id}`;
          if (seenPairs.has(pairKey)) continue;
          seenPairs.add(pairKey);
          findings.push({
            kind: "possible_duplicate",
            eventIds: [a.id, b.id],
            amountMinor: a.amountMinor,
            date: b.date,
            label: b.label,
            message: `Possible duplicate entry "${b.label}" on ${b.date}. Reversing one removes the exact discrepancy.`,
          });
        }
      }
    }

    return {
      accountId: acc.accountId,
      name: acc.name,
      type: acc.type,
      liability: acc.liability,
      ledgerMinor: compareBase,
      actualMinor: acc.actualMinor,
      differenceMinor,
      status,
      canAdjustOpening,
      suggestedOpeningMinor,
      findings,
    };
  });

  // Cross-account conservation diagnostics across non-investment (or unvalued investment) discrepant accounts
  const crossAccountSuggestions: CrossAccountSuggestion[] = [];
  const discrepant = accounts
    .map((acc, idx) => ({ acc, diag: diagnosed[idx] }))
    .filter(({ acc, diag }) => diag.status === "discrepant" && !(acc.type === "investment" && acc.holdingsCount > 0));

  const outflows = discrepant.filter(({ acc, diag }) => cashEffectForAccount(acc.liability, diag.differenceMinor) < 0);
  const inflows = discrepant.filter(({ acc, diag }) => cashEffectForAccount(acc.liability, diag.differenceMinor) > 0);
  const usedPairs = new Set<string>();

  // 1. Exact conservation matches: cashEffect(from) + cashEffect(to) === 0
  for (const out of outflows) {
    const outAmt = Math.abs(cashEffectForAccount(out.acc.liability, out.diag.differenceMinor));
    for (const inp of inflows) {
      if (out.acc.accountId === inp.acc.accountId) continue;
      const inAmt = cashEffectForAccount(inp.acc.liability, inp.diag.differenceMinor);
      if (outAmt !== inAmt) continue;
      const pairKey = `${out.acc.accountId}->${inp.acc.accountId}`;
      if (usedPairs.has(pairKey)) continue;
      usedPairs.add(pairKey);

      if ((out.acc.type === "bank" || out.acc.type === "cash") && inp.acc.type === "credit_card") {
        crossAccountSuggestions.push({
          kind: "card_payment",
          fromAccountId: out.acc.accountId,
          fromAccountName: out.acc.name,
          toAccountId: inp.acc.accountId,
          toAccountName: inp.acc.name,
          amountMinor: outAmt,
          reason: "Both accounts are off by the exact same amount in opposite directions — likely an unrecorded card payment.",
        });
      } else if (out.acc.type === "loan" && (inp.acc.type === "bank" || inp.acc.type === "cash")) {
        crossAccountSuggestions.push({
          kind: "loan_borrowing",
          fromAccountId: out.acc.accountId,
          fromAccountName: out.acc.name,
          toAccountId: inp.acc.accountId,
          toAccountName: inp.acc.name,
          amountMinor: outAmt,
          reason: "Loan debt and bank balance are both higher by the exact same amount — likely an unrecorded loan disbursal.",
        });
      } else if ((out.acc.type === "bank" || out.acc.type === "cash") && inp.acc.type === "loan") {
        crossAccountSuggestions.push({
          kind: "loan_payment",
          fromAccountId: out.acc.accountId,
          fromAccountName: out.acc.accountId ? out.acc.name : "",
          toAccountId: inp.acc.accountId,
          toAccountName: inp.acc.name,
          amountMinor: outAmt,
          principalMinor: outAmt,
          interestMinor: 0,
          reason: "Bank balance and loan principal are both lower by the exact same amount — likely an unrecorded principal prepayment.",
        });
      } else if (!out.acc.liability && !inp.acc.liability) {
        crossAccountSuggestions.push({
          kind: "transfer",
          fromAccountId: out.acc.accountId,
          fromAccountName: out.acc.name,
          toAccountId: inp.acc.accountId,
          toAccountName: inp.acc.name,
          amountMinor: outAmt,
          reason: "Both accounts are off by the exact same amount in opposite directions — likely an unrecorded transfer.",
        });
      }
    }
  }

  // 2. Likely Bank/Cash -> Loan EMI match where bank outflow > loan principal reduction (difference = interest)
  for (const out of outflows) {
    if (out.acc.type !== "bank" && out.acc.type !== "cash") continue;
    const bankOut = Math.abs(cashEffectForAccount(false, out.diag.differenceMinor));
    for (const inp of inflows) {
      if (inp.acc.type !== "loan") continue;
      const pairKey = `${out.acc.accountId}->${inp.acc.accountId}`;
      if (usedPairs.has(pairKey)) continue;
      const principalReduction = cashEffectForAccount(true, inp.diag.differenceMinor);
      if (principalReduction <= 0 || principalReduction >= bankOut) continue;
      const impliedInterest = bankOut - principalReduction;
      const emiMatch = inp.acc.loanEmiMinor ? Math.abs(bankOut - inp.acc.loanEmiMinor) <= Math.max(500, Math.round(inp.acc.loanEmiMinor * 0.05)) : false;
      if (emiMatch || impliedInterest <= bankOut * 0.9) {
        if (!emiMatch && inp.acc.loanEmiMinor) continue;
        usedPairs.add(pairKey);
        crossAccountSuggestions.push({
          kind: "loan_payment",
          fromAccountId: out.acc.accountId,
          fromAccountName: out.acc.name,
          toAccountId: inp.acc.accountId,
          toAccountName: inp.acc.name,
          amountMinor: bankOut,
          principalMinor: principalReduction,
          interestMinor: impliedInterest,
          reason: emiMatch
            ? "Bank outflow matches the loan's contractual EMI, with the difference matching interest."
            : "Bank outflow exceeds the loan principal drop — likely an unrecorded EMI with interest.",
        });
      }
    }
  }

  const matchedCount = diagnosed.filter((d) => d.status === "matched").length;
  const discrepantCount = diagnosed.length - matchedCount;
  const totalAbsDifferenceMinor = diagnosed.reduce((s, d) => s + Math.abs(d.differenceMinor), 0);

  return {
    asOf,
    accounts: diagnosed,
    crossAccountSuggestions,
    summary: {
      totalAccounts: diagnosed.length,
      matchedCount,
      discrepantCount,
      totalAbsDifferenceMinor,
    },
  };
}
