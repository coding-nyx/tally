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
    balance -= principal;
    rows.push({ n, date: addMonths(terms.firstEmiDate, n - 1), emiMinor: principal + interest, principalMinor: principal, interestMinor: interest, closingMinor: balance });
  }
  return rows;
}
/** Splits one EMI payment into principal and interest given the outstanding balance before payment. */
export function splitEmi(outstandingMinor: number, annualRateBps: number, paidMinor: number) {
  const interest = Math.min(paidMinor, Math.round((outstandingMinor * annualRateBps) / 10000 / 12));
  return { interestMinor: Math.max(0, interest), principalMinor: Math.max(0, Math.min(outstandingMinor, paidMinor - Math.max(0, interest))) };
}
