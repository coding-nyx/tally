import type { Ctx } from "./db.server.ts";
import type { Currency } from "./money.ts";
import { lastNMonths, monthEnd, shiftMonth, todayISO } from "./dates.ts";
import { balances, investmentValues, type AccountView } from "./ledger.server.ts";
import { listRecurring } from "./recurring.server.ts";
import { listSubscriptions } from "./subscriptions.server.ts";
import { merchantKey } from "./text.ts";
import type { CardStatus } from "./cards.server.ts";
import type { LoanStatus } from "./loans.server.ts";
import type { HoldingView } from "./investments.server.ts";
import {
  buildCardProjection,
  buildCashProjection,
  buildInvestmentProjection,
  buildLoanProjection,
  expandRecurringFlows,
  recurringTemplateAmountMinor,
  type AccountProjectionBundle,
  type ScheduledFlow,
} from "./projections.ts";

export function recurringDeltaForAccount(template: any, accountId: string): number {
  const amt = recurringTemplateAmountMinor(template);
  if (!amt) return 0;
  switch (template.kind) {
    case "income":
    case "refund":
      return template.accountId === accountId ? amt : 0;
    case "expense":
      return template.accountId === accountId ? -amt : 0;
    case "transfer":
    case "card_payment":
      if (template.fromAccountId === accountId) return -amt;
      if (template.toAccountId === accountId) return amt;
      return 0;
    case "loan_payment":
      if (template.fromAccountId === accountId) return -amt;
      return 0;
    case "loan_borrowing":
      if (template.toAccountId === accountId) return amt;
      return 0;
    default:
      return 0;
  }
}

export async function accountHistory(ctx: Ctx, currency: Currency, account: AccountView, monthsCount = 12): Promise<Array<{ month: string; balanceMinor: number }>> {
  const months = lastNMonths(monthsCount);
  const history: Array<{ month: string; balanceMinor: number }> = [];
  for (const m of months) {
    const end = monthEnd(m);
    if (account.type === "investment") {
      const invVal = (await investmentValues(ctx, currency, end)).get(account.id);
      const bal = invVal ? invVal.valueMinor : ((await balances(ctx, currency, end)).get(account.id)?.balanceMinor ?? 0);
      history.push({ month: m, balanceMinor: bal });
    } else {
      history.push({ month: m, balanceMinor: (await balances(ctx, currency, end)).get(account.id)?.balanceMinor ?? 0 });
    }
  }
  return history;
}

export async function buildAccountProjection(
  ctx: Ctx,
  currency: Currency,
  account: AccountView,
  history: Array<{ month: string; balanceMinor: number }>,
  extras: {
    card?: CardStatus;
    loan?: LoanStatus;
    holdings?: HoldingView[];
  },
  asOf = todayISO(),
): Promise<AccountProjectionBundle> {
  const currentMonth = asOf.slice(0, 7);

  if (account.type === "loan") {
    return buildLoanProjection(
      account.id,
      history,
      account.balanceMinor,
      currentMonth,
      extras.loan?.terms ?? null,
      extras.loan?.nextEmiDate ?? null,
    );
  }

  const recurring = await listRecurring(ctx, currency, false);
  const subsBundle =
    account.type === "bank" || account.type === "cash" || account.type === "credit_card"
      ? await listSubscriptions(ctx, currency, { includeInactive: false, includeDetected: false, asOf })
      : null;
  const recurringKeys = new Set<string>();
  for (const r of recurring) {
    const acc = (r.template as any).accountId ?? (r.template as any).fromAccountId ?? "";
    const k = merchantKey((r.template as any).payee || r.name);
    if (acc && k) recurringKeys.add(`${acc}:${k}`);
  }
  const activeSubs = (subsBundle?.items ?? []).filter((s) => s.accountId === account.id && !recurringKeys.has(`${s.accountId}:${s.merchantKey}`));

  if (account.type === "bank" || account.type === "cash") {
    const horizonMonths = 12;
    const horizonEnd = monthEnd(shiftMonth(currentMonth, horizonMonths));
    const entries = recurring
      .map((r) => ({ frequency: r.frequency, nextDate: r.nextDate, deltaMinor: recurringDeltaForAccount(r.template, account.id), anchorDay: Number((r.template as any).scheduleAnchorDay) || Number(r.nextDate.slice(8, 10)) }))
      .filter((e) => e.deltaMinor !== 0);
    for (const s of activeSubs) {
      entries.push({ frequency: s.frequency, nextDate: s.effectiveNextBillingDate, deltaMinor: -s.amountMinor, anchorDay: s.anchorDay });
    }
    const flows: ScheduledFlow[] = expandRecurringFlows(entries, asOf, horizonEnd);
    return buildCashProjection(account.id, account.type, history, account.balanceMinor, currentMonth, flows, horizonMonths);
  }

  if (account.type === "investment") {
    const holdings = extras.holdings ?? [];
    const totalVal = holdings.reduce((s, h) => s + (h.latest?.valueMinor ?? 0), 0);
    const totalCost = holdings.reduce((s, h) => s + (h.latest?.costMinor ?? 0), 0);
    const currentValueMinor = account.marketValueMinor ?? (totalVal > 0 ? totalVal : account.balanceMinor);
    const currentCostMinor = totalCost > 0 ? totalCost : account.balanceMinor;

    // Weighted average expectedRateBps from holdings that define it; default to 10% (1000 bps).
    let weightedSum = 0;
    let weightedBase = 0;
    for (const h of holdings) {
      if (h.expectedRateBps !== null && h.expectedRateBps !== undefined) {
        const w = h.latest?.valueMinor ?? 1;
        weightedSum += h.expectedRateBps * w;
        weightedBase += w;
      }
    }
    const expectedRateBps = weightedBase > 0 ? Math.round(weightedSum / weightedBase) : 1000;

    // Monthly-equivalent SIPs flowing into this investment account.
    let monthlySipMinor = 0;
    for (const r of recurring) {
      const d = recurringDeltaForAccount(r.template, account.id);
      if (d > 0) {
        const mult = r.frequency === "weekly" ? 4.33 : r.frequency === "monthly" ? 1 : r.frequency === "quarterly" ? 1 / 3 : 1 / 12;
        monthlySipMinor += Math.round(d * mult);
      }
    }

    return buildInvestmentProjection(account.id, history, currentValueMinor, currentCostMinor, currentMonth, expectedRateBps, monthlySipMinor, 60);
  }

  // Credit card
  let monthlyRecurringSpend = 0;
  for (const r of recurring) {
    const d = recurringDeltaForAccount(r.template, account.id);
    if (d < 0) {
      const mult = r.frequency === "weekly" ? 4.33 : r.frequency === "monthly" ? 1 : r.frequency === "quarterly" ? 1 / 3 : 1 / 12;
      monthlyRecurringSpend += Math.round(Math.abs(d) * mult);
    }
  }
  for (const s of activeSubs) {
    monthlyRecurringSpend += s.monthlyMinor;
  }
  const unpaidBillMinor = extras.card?.latestBill?.remainingMinor ?? 0;
  return buildCardProjection(
    account.id,
    history,
    account.balanceMinor,
    currentMonth,
    extras.card?.creditLimitMinor ?? null,
    unpaidBillMinor,
    monthlyRecurringSpend,
    6,
  );
}
