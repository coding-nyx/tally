import { addDays, addMonthsAnchored, monthEnd, shiftMonth } from "./dates.ts";
import { aggregateScheduleBars, remainingSchedule, type SchedulePeriodBar } from "./loans.ts";

export type ProjectionPoint = {
  month: string;
  actualMinor: number | null;
  projectedMinor: number | null;
  benchmarkMinor?: number | null;
};

export type AccountProjectionBundle = {
  accountId: string;
  accountType: "bank" | "cash" | "credit_card" | "loan" | "investment";
  currentMonth: string;
  points: ProjectionPoint[];
  loanBreakdown?: SchedulePeriodBar[];
  meta: {
    horizonMonths: number;
    monthlyNetScheduledMinor?: number;
    monthlyNetTrendMinor?: number;
    expectedRateBps?: number;
    monthlySipMinor?: number;
    creditLimitMinor?: number | null;
    payoffDate?: string | null;
    remainingMonths?: number | null;
    underwater?: boolean;
  };
};

export function buildLoanProjection(
  accountId: string,
  history: Array<{ month: string; balanceMinor: number }>,
  outstandingMinor: number,
  currentMonth: string,
  terms: { annualRateBps: number; emiMinor: number; firstEmiDate?: string } | null,
  nextEmiDate: string | null,
): AccountProjectionBundle {
  const points: ProjectionPoint[] = history.map((h) => ({
    month: h.month,
    actualMinor: h.balanceMinor,
    projectedMinor: h.month === currentMonth ? outstandingMinor : null,
  }));

  if (!terms || outstandingMinor <= 0 || !nextEmiDate) {
    return {
      accountId,
      accountType: "loan",
      currentMonth,
      points,
      loanBreakdown: [],
      meta: { horizonMonths: 0, payoffDate: null, remainingMonths: outstandingMinor <= 0 ? 0 : null, underwater: false },
    };
  }

  const anchorDay = Number((terms.firstEmiDate ?? nextEmiDate).slice(8, 10));
  const rem = remainingSchedule(outstandingMinor, terms, nextEmiDate, (date, months) => addMonthsAnchored(date, months, anchorDay));
  const loanBreakdown = aggregateScheduleBars(rem.rows);

  if (!rem.underwater && rem.rows.length > 0) {
    const step = rem.rows.length > 120 ? 3 : 1;
    for (let i = 0; i < rem.rows.length; i += 1) {
      const r = rem.rows[i];
      const isLast = i === rem.rows.length - 1;
      if (i < 12 || isLast || i % step === 0) {
        const m = r.date.slice(0, 7);
        const existing = points.find((p) => p.month === m);
        if (existing) existing.projectedMinor = r.closingMinor;
        else points.push({ month: m, actualMinor: null, projectedMinor: r.closingMinor });
      }
    }
  }

  return {
    accountId,
    accountType: "loan",
    currentMonth,
    points,
    loanBreakdown,
    meta: {
      horizonMonths: rem.months,
      payoffDate: rem.payoffDate,
      remainingMonths: rem.underwater || rem.truncated ? null : rem.months,
      underwater: rem.underwater,
    },
  };
}

export type ScheduledFlow = { date: string; deltaMinor: number };

export function expandRecurringFlows(
  entries: Array<{ frequency: "weekly" | "monthly" | "quarterly" | "yearly"; nextDate: string; deltaMinor: number; anchorDay?: number }>,
  fromDate: string,
  toDate: string,
): ScheduledFlow[] {
  const out: ScheduledFlow[] = [];
  for (const e of entries) {
    if (!e.deltaMinor) continue;
    let d = e.nextDate;
    let guard = 0;
    while (d <= toDate && guard < 400) {
      guard += 1;
      if (d >= fromDate) out.push({ date: d, deltaMinor: e.deltaMinor });
      const anchor = e.anchorDay ?? Number(e.nextDate.slice(8, 10));
      d = e.frequency === "weekly" ? addDays(d, 7) : e.frequency === "monthly" ? addMonthsAnchored(d, 1, anchor) : e.frequency === "quarterly" ? addMonthsAnchored(d, 3, anchor) : addMonthsAnchored(d, 12, anchor);
    }
  }
  return out;
}

export function buildCashProjection(
  accountId: string,
  accountType: "bank" | "cash",
  history: Array<{ month: string; balanceMinor: number }>,
  currentBalanceMinor: number,
  currentMonth: string,
  scheduledFlows: ScheduledFlow[],
  horizonMonths = 12,
): AccountProjectionBundle {
  const points: ProjectionPoint[] = history.map((h) => ({
    month: h.month,
    actualMinor: h.balanceMinor,
    projectedMinor: h.month === currentMonth ? currentBalanceMinor : null,
    benchmarkMinor: h.month === currentMonth ? currentBalanceMinor : null,
  }));

  // Trailing 3-month (or available) average monthly change for trend line
  const recent = history.slice(-4);
  const avgTrendDelta = recent.length >= 2 ? Math.round((recent[recent.length - 1].balanceMinor - recent[0].balanceMinor) / (recent.length - 1)) : 0;

  const flowByMonth = new Map<string, number>();
  for (const f of scheduledFlows) {
    const m = f.date.slice(0, 7);
    flowByMonth.set(m, (flowByMonth.get(m) ?? 0) + f.deltaMinor);
  }

  let schedBal = currentBalanceMinor;
  let trendBal = currentBalanceMinor;
  let totalScheduledDelta = 0;

  for (let i = 1; i <= horizonMonths; i += 1) {
    const m = shiftMonth(currentMonth, i);
    const delta = (i === 1 ? (flowByMonth.get(currentMonth) ?? 0) : 0) + (flowByMonth.get(m) ?? 0);
    schedBal += delta;
    totalScheduledDelta += delta;
    trendBal += avgTrendDelta;
    points.push({
      month: m,
      actualMinor: null,
      projectedMinor: schedBal,
      benchmarkMinor: trendBal,
    });
  }

  return {
    accountId,
    accountType,
    currentMonth,
    points,
    meta: {
      horizonMonths,
      monthlyNetScheduledMinor: Math.round(totalScheduledDelta / Math.max(1, horizonMonths)),
      monthlyNetTrendMinor: avgTrendDelta,
    },
  };
}

export function buildInvestmentProjection(
  accountId: string,
  history: Array<{ month: string; balanceMinor: number }>,
  currentValueMinor: number,
  currentCostMinor: number,
  currentMonth: string,
  expectedRateBps: number,
  monthlySipMinor: number,
  horizonMonths = 60,
): AccountProjectionBundle {
  const points: ProjectionPoint[] = history.map((h) => ({
    month: h.month,
    actualMinor: h.balanceMinor,
    projectedMinor: h.month === currentMonth ? currentValueMinor : null,
    benchmarkMinor: h.month === currentMonth ? currentCostMinor : null,
  }));

  const r = Math.max(-10_000, expectedRateBps) / 10000 / 12;
  let val = currentValueMinor;
  let cost = currentCostMinor;

  for (let i = 1; i <= horizonMonths; i += 1) {
    val = Math.round(val * (1 + r) + monthlySipMinor);
    cost += monthlySipMinor;
    const m = shiftMonth(currentMonth, i);
    points.push({
      month: m,
      actualMinor: null,
      projectedMinor: val,
      benchmarkMinor: cost,
    });
  }

  return {
    accountId,
    accountType: "investment",
    currentMonth,
    points,
    meta: {
      horizonMonths,
      expectedRateBps,
      monthlySipMinor,
    },
  };
}

export function buildCardProjection(
  accountId: string,
  history: Array<{ month: string; balanceMinor: number }>,
  currentBalanceMinor: number,
  currentMonth: string,
  creditLimitMinor: number | null,
  unpaidBillMinor: number,
  monthlyRecurringSpendMinor: number,
  horizonMonths = 6,
): AccountProjectionBundle {
  const points: ProjectionPoint[] = history.map((h) => ({
    month: h.month,
    actualMinor: h.balanceMinor,
    projectedMinor: h.month === currentMonth ? currentBalanceMinor : null,
    benchmarkMinor: creditLimitMinor,
  }));

  // Only the current statement is assumed paid; never invent future payments.
  let bal = Math.max(0, currentBalanceMinor - unpaidBillMinor);
  for (let i = 1; i <= horizonMonths; i += 1) {
    bal += monthlyRecurringSpendMinor;
    points.push({
      month: shiftMonth(currentMonth, i),
      actualMinor: null,
      projectedMinor: bal,
      benchmarkMinor: creditLimitMinor,
    });
  }

  return {
    accountId,
    accountType: "credit_card",
    currentMonth,
    points,
    meta: {
      horizonMonths,
      creditLimitMinor,
    },
  };
}

export function recurringTemplateAmountMinor(template: any): number {
  if (!template) return 0;
  if (typeof template.emiMinor === "number") return template.emiMinor;
  if (typeof template.amountMinor === "number") return template.amountMinor;
  if (Array.isArray(template.splits)) {
    return template.splits.reduce((s: number, x: any) => s + (x.amountMinor ?? 0), 0);
  }
  return (template.principalMinor ?? 0) + (template.interestMinor ?? 0) + (template.feeMinor ?? 0);
}

export { monthEnd };
