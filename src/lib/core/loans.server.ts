import type { Ctx } from "./db.server.ts";
import { audit, num } from "./db.server.ts";
import { fail, notFound } from "./errors.ts";
import type { Currency } from "./money.ts";
import { addMonths, addMonthsAnchored, daysBetween, isISODate, todayISO } from "./dates.ts";
import { balances, loadEvents, lockLoanAccounts, requireAccount, type AccountView } from "./ledger.server.ts";
import { amortisation, emiFor, remainingSchedule, splitEmi, type LoanTerms } from "./loans.ts";

export type LoanTermsView = LoanTerms & { emiMinor: number; lender: string | null; notes: string | null };
export type LoanStatus = {
  accountId: string;
  outstandingMinor: number;
  terms: LoanTermsView | null;
  paidPrincipalMinor: number;
  paidInterestMinor: number;
  paidFeesMinor: number;
  emiCount: number;
  lastEmiDate: string | null;
  nextEmiDate: string | null;
  nextEmi: { emiMinor: number; principalMinor: number; interestMinor: number } | null;
  projectedPayoffDate: string | null;
  remainingEmis: number | null;
  totalInterestRemainingMinor: number | null;
  progressPct: number | null;
  underwater: boolean;
};

export async function getLoanTerms(ctx: Ctx, currency: Currency, accountId: string): Promise<LoanTermsView | null> {
  const r = await ctx.db.query("SELECT * FROM tally_loan_terms WHERE owner_id=$1 AND currency=$2 AND account_id=$3", [ctx.owner, currency, accountId]);
  const row = r.rows[0];
  if (!row) return null;
  return {
    principalMinor: num(row.principal_minor),
    annualRateBps: row.annual_rate_bps,
    tenureMonths: row.tenure_months,
    emiMinor: num(row.emi_minor),
    firstEmiDate: String(row.first_emi_date).slice(0, 10),
    lender: row.lender,
    notes: row.notes,
  };
}

export async function setLoanTerms(
  ctx: Ctx,
  currency: Currency,
  input: { accountId: string; principalMinor: number; annualRateBps: number; tenureMonths: number; emiMinor?: number; firstEmiDate: string; lender?: string; notes?: string },
) {
  await requireAccount(ctx, currency, input.accountId, ["loan"], true);
  await lockLoanAccounts(ctx, currency, [input.accountId]);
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

/** Splits an EMI total into principal and interest using the loan's terms and outstanding balance as of `date`. */
export async function computeLoanSplit(
  ctx: Ctx,
  currency: Currency,
  loanAccountId: string,
  totalMinor: number,
  date: string,
  feeMinor = 0,
  replacesEventId?: string,
) {
  const netPayment = Math.max(0, totalMinor - feeMinor);
  const terms = await getLoanTerms(ctx, currency, loanAccountId);
  if (!terms) return { principalMinor: netPayment, interestMinor: 0, feeMinor, usedTerms: false };
  let bal = (await balances(ctx, currency, date)).get(loanAccountId)?.balanceMinor ?? 0;
  if (replacesEventId) {
    const [existing] = await loadEvents(ctx, currency, [replacesEventId]);
    if (!existing) notFound("Transaction");
    if (existing.reversed || existing.kind === "reversal") {
      fail("invalid_args", "Reversed entries cannot be edited.");
    }
    if (existing.date <= date) {
      for (const p of existing.postings) {
        if (p.accountId === loanAccountId) {
          bal += p.side === "debit" ? p.amountMinor : -p.amountMinor;
        }
      }
    }
  }
  if (bal <= 0) return { principalMinor: netPayment, interestMinor: 0, feeMinor, usedTerms: true };
  const { interestMinor } = splitEmi(bal, terms.annualRateBps, netPayment);
  return { principalMinor: Math.max(0, netPayment - interestMinor), interestMinor, feeMinor, usedTerms: true };
}

export async function loanStatus(ctx: Ctx, currency: Currency, account: AccountView, asOf = todayISO()): Promise<LoanStatus> {
  const terms = await getLoanTerms(ctx, currency, account.id);
  const paid = await ctx.db.query(
    `SELECT
       coalesce(sum(CASE WHEN e.event_kind='loan_payment' AND p.financial_account_id=$3 AND p.side='debit' THEN p.amount_minor
                         WHEN e.event_kind='reversal' AND o.event_kind='loan_payment' AND p.financial_account_id=$3 AND p.side='credit' THEN -p.amount_minor ELSE 0 END),0) AS principal,
       coalesce(sum(CASE WHEN e.event_kind='loan_payment' AND p.component='interest' AND p.side='debit' THEN p.amount_minor
                         WHEN e.event_kind='reversal' AND o.event_kind='loan_payment' AND p.component='interest' AND p.side='credit' THEN -p.amount_minor ELSE 0 END),0) AS interest,
       coalesce(sum(CASE WHEN e.event_kind='loan_payment' AND p.component='fee' AND p.side='debit' THEN p.amount_minor
                         WHEN e.event_kind='reversal' AND o.event_kind='loan_payment' AND p.component='fee' AND p.side='credit' THEN -p.amount_minor ELSE 0 END),0) AS fees,
       count(DISTINCT CASE WHEN e.event_kind='loan_payment' AND NOT EXISTS (SELECT 1 FROM tally_journal_events r WHERE r.owner_id=e.owner_id AND r.currency=e.currency AND r.related_event_id=e.id AND r.event_kind='reversal' AND r.effective_date<=$4) THEN e.id END) AS emis,
       max(CASE WHEN e.event_kind='loan_payment' AND NOT EXISTS (SELECT 1 FROM tally_journal_events r WHERE r.owner_id=e.owner_id AND r.currency=e.currency AND r.related_event_id=e.id AND r.event_kind='reversal' AND r.effective_date<=$4) THEN e.effective_date END) AS last_emi_date
     FROM tally_journal_events e
     JOIN tally_journal_postings p ON p.owner_id=e.owner_id AND p.currency=e.currency AND p.event_id=e.id
     LEFT JOIN tally_journal_events o ON o.owner_id=e.owner_id AND o.currency=e.currency AND o.id=e.related_event_id
     WHERE e.owner_id=$1 AND e.currency=$2 AND e.effective_date<=$4 AND e.event_kind IN ('loan_payment','reversal')
       AND coalesce(e.document->>'loanAccountId', o.document->>'loanAccountId',
         (SELECT q.financial_account_id::text FROM tally_journal_postings q
          JOIN tally_financial_accounts a ON a.owner_id=q.owner_id AND a.currency=q.currency AND a.id=q.financial_account_id
          WHERE q.owner_id=e.owner_id AND q.currency=e.currency AND q.event_id=e.id AND a.account_type='loan' LIMIT 1))=$3::text`,
    [ctx.owner, currency, account.id, asOf],
  );
  const row = paid.rows[0];
  const lastEmiDate = row.last_emi_date ? String(row.last_emi_date).slice(0, 10) : null;
  const outstanding = (await balances(ctx, currency, asOf)).get(account.id)?.balanceMinor ?? 0;
  let nextEmiDate: string | null = null;
  let nextEmi: LoanStatus["nextEmi"] = null;
  let payoff: string | null = null;
  let remainingEmis: number | null = null;
  let interestRemaining: number | null = null;
  let underwater = false;

  if (terms && outstanding > 0) {
    const first = terms.firstEmiDate;
    const anchorDay = Number(first.slice(8, 10));
    const monthsSinceFirst = Math.max(0, (Number(asOf.slice(0, 4)) - Number(first.slice(0, 4))) * 12 + (Number(asOf.slice(5, 7)) - Number(first.slice(5, 7))));
    nextEmiDate = addMonthsAnchored(first, monthsSinceFirst, anchorDay);
    if (nextEmiDate < asOf) nextEmiDate = addMonthsAnchored(nextEmiDate, 1, anchorDay);
    // If an EMI has already been recorded in the current cycle (same month or within 10 days before nextEmiDate), advance to the following cycle.
    if (lastEmiDate && (lastEmiDate.slice(0, 7) === nextEmiDate.slice(0, 7) || (lastEmiDate <= nextEmiDate && daysBetween(lastEmiDate, nextEmiDate) <= 10))) {
      nextEmiDate = addMonthsAnchored(nextEmiDate, 1, anchorDay);
    }

    const rem = remainingSchedule(outstanding, terms, nextEmiDate, (date, months) => addMonthsAnchored(date, months, anchorDay));
    underwater = rem.underwater;
    if (!rem.underwater && !rem.truncated) {
      remainingEmis = rem.months;
      interestRemaining = rem.totalInterestMinor;
      payoff = rem.payoffDate;
    }
    const split = splitEmi(outstanding, terms.annualRateBps, terms.emiMinor);
    nextEmi = { emiMinor: Math.min(terms.emiMinor, split.principalMinor + split.interestMinor), principalMinor: split.principalMinor, interestMinor: split.interestMinor };
  }

  return {
    accountId: account.id,
    outstandingMinor: outstanding,
    terms,
    paidPrincipalMinor: num(row.principal),
    paidInterestMinor: num(row.interest),
    paidFeesMinor: num(row.fees),
    emiCount: num(row.emis),
    lastEmiDate,
    nextEmiDate,
    nextEmi,
    projectedPayoffDate: payoff,
    remainingEmis,
    totalInterestRemainingMinor: interestRemaining,
    progressPct: terms ? Math.max(0, Math.min(100, Math.round(((terms.principalMinor - outstanding) / terms.principalMinor) * 1000) / 10)) : null,
    underwater,
  };
}

export function loanSchedule(terms: LoanTermsView) {
  return amortisation(terms, addMonths);
}

export function loanRemainingSchedule(outstandingMinor: number, terms: LoanTermsView, nextEmiDate: string) {
  const anchorDay = Number(terms.firstEmiDate.slice(8, 10));
  return remainingSchedule(outstandingMinor, terms, nextEmiDate, (date, months) => addMonthsAnchored(date, months, anchorDay));
}
