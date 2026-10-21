import type { Ctx } from "./db.server.ts";
import { audit, num } from "./db.server.ts";
import { fail } from "./errors.ts";
import type { Currency } from "./money.ts";
import { addMonths, isISODate, todayISO } from "./dates.ts";
import { requireAccount, type AccountView } from "./ledger.server.ts";
import { amortisation, emiFor, splitEmi, type LoanTerms } from "./loans.ts";

export type LoanTermsView = LoanTerms & { emiMinor: number; lender: string | null; notes: string | null };
export type LoanStatus = {
  accountId: string; outstandingMinor: number; terms: LoanTermsView | null;
  paidPrincipalMinor: number; paidInterestMinor: number; paidFeesMinor: number; emiCount: number;
  nextEmiDate: string | null; nextEmi: { emiMinor: number; principalMinor: number; interestMinor: number } | null;
  projectedPayoffDate: string | null; remainingEmis: number | null; totalInterestRemainingMinor: number | null; progressPct: number | null;
};
export async function getLoanTerms(ctx: Ctx, currency: Currency, accountId: string): Promise<LoanTermsView | null> {
  const r = await ctx.db.query("SELECT * FROM tally_loan_terms WHERE owner_id=$1 AND currency=$2 AND account_id=$3", [ctx.owner, currency, accountId]);
  const row = r.rows[0];
  if (!row) return null;
  return { principalMinor: num(row.principal_minor), annualRateBps: row.annual_rate_bps, tenureMonths: row.tenure_months, emiMinor: num(row.emi_minor), firstEmiDate: String(row.first_emi_date).slice(0, 10), lender: row.lender, notes: row.notes };
}
export async function setLoanTerms(ctx: Ctx, currency: Currency, input: { accountId: string; principalMinor: number; annualRateBps: number; tenureMonths: number; emiMinor?: number; firstEmiDate: string; lender?: string; notes?: string }) {
  await requireAccount(ctx, currency, input.accountId, ["loan"], true);
  if (!Number.isSafeInteger(input.principalMinor) || input.principalMinor <= 0) fail("invalid_amount", "Principal must be positive.");
  if (!Number.isInteger(input.annualRateBps) || input.annualRateBps < 0 || input.annualRateBps > 100000) fail("invalid_args", "Rate must be between 0 and 1000% (basis points).");
  if (!Number.isInteger(input.tenureMonths) || input.tenureMonths < 1 || input.tenureMonths > 600) fail("invalid_args", "Tenure must be 1–600 months.");
  if (!isISODate(input.firstEmiDate)) fail("invalid_date", "First EMI date must be YYYY-MM-DD.");
  const emi = input.emiMinor && input.emiMinor > 0 ? input.emiMinor : emiFor(input.principalMinor, input.annualRateBps, input.tenureMonths);
  await ctx.db.query(
    `INSERT INTO tally_loan_terms(owner_id,currency,account_id,principal_minor,annual_rate_bps,tenure_months,emi_minor,first_emi_date,lender,notes,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())
     ON CONFLICT(owner_id,currency,account_id) DO UPDATE SET principal_minor=excluded.principal_minor,annual_rate_bps=excluded.annual_rate_bps,tenure_months=excluded.tenure_months,emi_minor=excluded.emi_minor,first_emi_date=excluded.first_emi_date,lender=excluded.lender,notes=excluded.notes,updated_at=now()`,
    [ctx.owner, currency, input.accountId, input.principalMinor, input.annualRateBps, input.tenureMonths, emi, input.firstEmiDate, input.lender ?? null, input.notes ?? null],
  );
  await audit(ctx, "loan.terms", "account", input.accountId, { principalMinor: input.principalMinor, annualRateBps: input.annualRateBps, tenureMonths: input.tenureMonths });
  return getLoanTerms(ctx, currency, input.accountId);
}
export async function loanStatus(ctx: Ctx, currency: Currency, account: AccountView, asOf = todayISO()): Promise<LoanStatus> {
  const terms = await getLoanTerms(ctx, currency, account.id);
  const paid = await ctx.db.query(
    `SELECT
       coalesce(sum(CASE WHEN p.financial_account_id=$3 AND p.side='debit' THEN p.amount_minor WHEN p.financial_account_id=$3 AND p.side='credit' AND e.event_kind='reversal' THEN -p.amount_minor ELSE 0 END),0) AS principal,
       coalesce(sum(CASE WHEN p.component='interest' THEN (CASE WHEN p.side='debit' THEN p.amount_minor ELSE -p.amount_minor END) ELSE 0 END),0) AS interest,
       coalesce(sum(CASE WHEN p.component='fee' THEN (CASE WHEN p.side='debit' THEN p.amount_minor ELSE -p.amount_minor END) ELSE 0 END),0) AS fees,
       count(DISTINCT CASE WHEN e.event_kind='loan_payment' THEN e.id END) AS emis
     FROM tally_journal_events e JOIN tally_journal_postings p ON p.owner_id=e.owner_id AND p.currency=e.currency AND p.event_id=e.id
     WHERE e.owner_id=$1 AND e.currency=$2 AND e.effective_date<=$4 AND e.event_kind IN ('loan_payment','reversal')
       AND EXISTS (SELECT 1 FROM tally_journal_postings q WHERE q.owner_id=e.owner_id AND q.currency=e.currency AND q.event_id=e.id AND q.financial_account_id=$3)`,
    [ctx.owner, currency, account.id, asOf],
  );
  const row = paid.rows[0];
  const outstanding = account.balanceMinor;
  let nextEmiDate: string | null = null;
  let nextEmi: LoanStatus["nextEmi"] = null;
  let payoff: string | null = null;
  let remainingEmis: number | null = null;
  let interestRemaining: number | null = null;
  if (terms && outstanding > 0) {
    const schedule = amortisation({ ...terms, principalMinor: outstanding, tenureMonths: 600, firstEmiDate: terms.firstEmiDate }, addMonths);
    const emi = terms.emiMinor;
    // Project forward from outstanding with the contractual EMI.
    const r = terms.annualRateBps / 10000 / 12;
    let balance = outstanding;
    let months = 0;
    let interestSum = 0;
    while (balance > 0 && months < 1200) {
      const interest = Math.round(balance * r);
      const principal = Math.min(balance, Math.max(1, emi - interest));
      interestSum += interest;
      balance -= principal;
      months += 1;
    }
    remainingEmis = months;
    interestRemaining = interestSum;
    const first = terms.firstEmiDate;
    const monthsSinceFirst = Math.max(0, (Number(asOf.slice(0, 4)) - Number(first.slice(0, 4))) * 12 + (Number(asOf.slice(5, 7)) - Number(first.slice(5, 7))));
    nextEmiDate = addMonths(first, monthsSinceFirst);
    if (nextEmiDate < asOf) nextEmiDate = addMonths(first, monthsSinceFirst + 1);
    payoff = addMonths(nextEmiDate, Math.max(0, months - 1));
    const split = splitEmi(outstanding, terms.annualRateBps, emi);
    nextEmi = { emiMinor: Math.min(emi, split.principalMinor + split.interestMinor), principalMinor: split.principalMinor, interestMinor: split.interestMinor };
    void schedule;
  }
  return {
    accountId: account.id, outstandingMinor: outstanding, terms,
    paidPrincipalMinor: num(row.principal), paidInterestMinor: num(row.interest), paidFeesMinor: num(row.fees), emiCount: num(row.emis),
    nextEmiDate, nextEmi, projectedPayoffDate: payoff, remainingEmis, totalInterestRemainingMinor: interestRemaining,
    progressPct: terms ? Math.max(0, Math.min(100, Math.round(((terms.principalMinor - outstanding) / terms.principalMinor) * 1000) / 10)) : null,
  };
}
export function loanSchedule(terms: LoanTermsView) {
  return amortisation(terms, addMonths);
}
