/** Pure EMI arithmetic (reducing-balance, monthly compounding). Amounts in minor units. */
export type LoanTerms = { principalMinor: number; annualRateBps: number; tenureMonths: number; emiMinor?: number; firstEmiDate: string };
export function emiFor(principalMinor: number, annualRateBps: number, tenureMonths: number) {
  const r = annualRateBps / 10000 / 12;
  if (tenureMonths <= 0) return principalMinor;
  if (r === 0) return Math.round(principalMinor / tenureMonths);
  const f = Math.pow(1 + r, tenureMonths);
  return Math.round((principalMinor * r * f) / (f - 1));
}
export type ScheduleRow = { n: number; date: string; emiMinor: number; principalMinor: number; interestMinor: number; closingMinor: number };
export function amortisation(terms: LoanTerms, addMonths: (date: string, m: number) => string): ScheduleRow[] {
  const emi = terms.emiMinor ?? emiFor(terms.principalMinor, terms.annualRateBps, terms.tenureMonths);
  const r = terms.annualRateBps / 10000 / 12;
  const rows: ScheduleRow[] = [];
  let balance = terms.principalMinor;
  for (let n = 1; n <= terms.tenureMonths && balance > 0; n += 1) {
    const interest = Math.round(balance * r);
    let principal = Math.min(balance, emi - interest);
    if (n === terms.tenureMonths || principal >= balance) principal = balance;
    if (principal < 0) principal = 0;
    balance -= principal;
    rows.push({ n, date: addMonths(terms.firstEmiDate, n - 1), emiMinor: principal + interest, principalMinor: principal, interestMinor: interest, closingMinor: balance });
  }
  return rows;
}
/** Splits one EMI payment into principal and interest given the outstanding balance before payment. */
export function splitEmi(outstandingMinor: number, annualRateBps: number, paidMinor: number) {
  if (outstandingMinor <= 0 || paidMinor <= 0) return { interestMinor: 0, principalMinor: 0 };
  const interest = Math.min(paidMinor, Math.round((outstandingMinor * annualRateBps) / 10000 / 12));
  const interestMinor = Math.max(0, interest);
  const principalMinor = Math.max(0, Math.min(outstandingMinor, paidMinor - interestMinor));
  return { interestMinor, principalMinor };
}
export type RemainingScheduleResult = {
  rows: ScheduleRow[];
  months: number;
  totalInterestMinor: number;
  totalPrincipalMinor: number;
  payoffDate: string | null;
  underwater: boolean;
  truncated: boolean;
};
/** Projects remaining EMIs from current outstanding balance, optionally applying extra monthly or lump-sum prepayments. */
export function remainingSchedule(
  outstandingMinor: number,
  terms: { annualRateBps: number; emiMinor: number },
  nextEmiDate: string,
  addMonths: (date: string, m: number) => string,
  extraMonthlyMinor = 0,
  lumpSumMinor = 0,
): RemainingScheduleResult {
  if (outstandingMinor <= 0) return { rows: [], months: 0, totalInterestMinor: 0, totalPrincipalMinor: 0, payoffDate: null, underwater: false, truncated: false };
  const extra = Math.max(0, Math.trunc(extraMonthlyMinor));
  const lump = Math.max(0, Math.trunc(lumpSumMinor));
  let balance = Math.max(0, outstandingMinor - lump);
  if (balance === 0) return { rows: [], months: 0, totalInterestMinor: 0, totalPrincipalMinor: outstandingMinor, payoffDate: nextEmiDate, underwater: false, truncated: false };
  const r = terms.annualRateBps / 10000 / 12;
  const monthlyPayment = terms.emiMinor + extra;
  const rows: ScheduleRow[] = [];
  let totalInterestMinor = 0;
  let totalPrincipalMinor = 0;
  for (let n = 1; n <= 1200 && balance > 0; n += 1) {
    const interest = Math.round(balance * r);
    const principal = Math.min(balance, monthlyPayment - interest);
    if (principal <= 0) {
      return { rows: [], months: 0, totalInterestMinor: 0, totalPrincipalMinor: 0, payoffDate: null, underwater: true, truncated: false };
    }
    balance -= principal;
    totalInterestMinor += interest;
    totalPrincipalMinor += principal;
    rows.push({ n, date: addMonths(nextEmiDate, n - 1), emiMinor: principal + interest, principalMinor: principal, interestMinor: interest, closingMinor: balance });
  }
  const truncated = balance > 0;
  return { rows, months: rows.length, totalInterestMinor, totalPrincipalMinor, payoffDate: truncated ? null : (rows.at(-1)?.date ?? null), underwater: false, truncated };
}
export function simulatePrepayment(
  outstandingMinor: number,
  terms: { annualRateBps: number; emiMinor: number },
  nextEmiDate: string,
  addMonths: (date: string, m: number) => string,
  extraMonthlyMinor = 0,
  lumpSumMinor = 0,
) {
  const baseline = remainingSchedule(outstandingMinor, terms, nextEmiDate, addMonths, 0, 0);
  const accelerated = remainingSchedule(outstandingMinor, terms, nextEmiDate, addMonths, extraMonthlyMinor, lumpSumMinor);
  const comparable = !baseline.underwater && !accelerated.underwater && !baseline.truncated && !accelerated.truncated;
  return {
    baseline,
    accelerated,
    comparable,
    monthsSaved: comparable ? Math.max(0, baseline.months - accelerated.months) : 0,
    interestSavedMinor: comparable ? Math.max(0, baseline.totalInterestMinor - accelerated.totalInterestMinor) : 0,
  };
}
export type SchedulePeriodBar = { period: string; label: string; principalMinor: number; interestMinor: number; closingMinor: number };
export function aggregateScheduleBars(rows: ScheduleRow[]): SchedulePeriodBar[] {
  if (!rows.length) return [];
  const byMonth = rows.length <= 24;
  const map = new Map<string, SchedulePeriodBar>();
  for (const r of rows) {
    const period = byMonth ? r.date.slice(0, 7) : r.date.slice(0, 4);
    const prev = map.get(period);
    if (prev) {
      prev.principalMinor += r.principalMinor;
      prev.interestMinor += r.interestMinor;
      prev.closingMinor = r.closingMinor;
    } else {
      map.set(period, { period, label: period, principalMinor: r.principalMinor, interestMinor: r.interestMinor, closingMinor: r.closingMinor });
    }
  }
  return [...map.values()];
}
