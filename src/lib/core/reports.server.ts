import type { Ctx } from "./db.server.ts";
import { num } from "./db.server.ts";
import type { Currency } from "./money.ts";
import { addDays, lastNMonths, monthEnd, monthKey, monthOf, shiftMonth, todayISO, daysBetween } from "./dates.ts";
import { listAccounts, listTransactions, countUncategorised, isLiability, type AccountView } from "./ledger.server.ts";
import { budgetsForMonth, getSettings } from "./settings.server.ts";
import { cardStatus } from "./cards.server.ts";
import { loanStatus } from "./loans.server.ts";
import { recurringTemplateAmountMinor } from "./projections.ts";
import { listSubscriptions } from "./subscriptions.server.ts";
import { passThroughExclusions } from "./flows.server.ts";
import { merchantKey } from "./text.ts";

export type NetWorthOptions = { includeLoans?: boolean; includeCreditCards?: boolean; includeInvestments?: boolean };
export type NetWorthPoint = { month: string; assetsMinor: number; liabilitiesMinor: number; investmentsMinor: number; cardsMinor: number; loansMinor: number; netMinor: number };
export type CashflowPoint = { month: string; incomeMinor: number; expenseMinor: number; netMinor: number };

export function netWorthOf(accounts: AccountView[], opts: NetWorthOptions = {}) {
  const includeLoans = opts.includeLoans ?? false;
  const includeCreditCards = opts.includeCreditCards ?? true;
  const includeInvestments = opts.includeInvestments ?? true;
  const live = accounts.filter((a) => !a.archived && a.includeInNetWorth !== false);
  const cash = live.filter((a) => a.type === "bank" || a.type === "cash").reduce((s, a) => s + a.balanceMinor, 0);
  const investments = live.filter((a) => a.type === "investment").reduce((s, a) => s + (a.marketValueMinor ?? a.balanceMinor), 0);
  const cards = live.filter((a) => a.type === "credit_card").reduce((s, a) => s + a.balanceMinor, 0);
  const loans = live.filter((a) => a.type === "loan").reduce((s, a) => s + a.balanceMinor, 0);
  const includedInvestments = includeInvestments ? investments : 0;
  const includedCards = includeCreditCards ? cards : 0;
  const includedLoans = includeLoans ? loans : 0;
  const assetsMinor = cash + includedInvestments;
  const liabilitiesMinor = includedCards + includedLoans;
  return {
    cashMinor: cash,
    investmentsMinor: investments,
    includedInvestmentsMinor: includedInvestments,
    cardsMinor: cards,
    loansMinor: loans,
    includedCardsMinor: includedCards,
    includedLoansMinor: includedLoans,
    includeLoans,
    includeCreditCards,
    includeInvestments,
    assetsMinor,
    liabilitiesMinor,
    netMinor: assetsMinor - liabilitiesMinor,
  };
}
/** Month-end net worth for the last N months from one aggregate query plus valuations. */
export async function netWorthSeries(ctx: Ctx, currency: Currency, months = 12, now = new Date(), opts?: NetWorthOptions): Promise<NetWorthPoint[]> {
  const settings =
    opts?.includeLoans === undefined ||
    opts?.includeCreditCards === undefined ||
    opts?.includeInvestments === undefined
      ? await getSettings(ctx)
      : null;
  const includeLoans = opts?.includeLoans ?? settings!.netWorth.includeLoans;
  const includeCreditCards = opts?.includeCreditCards ?? settings!.netWorth.includeCreditCards;
  const includeInvestments = opts?.includeInvestments ?? settings!.netWorth.includeInvestments;
  const keys = lastNMonths(months, now);
  const accounts = await listAccounts(ctx, currency, { includeArchived: true });
  const include = new Map(accounts.filter((a) => a.includeInNetWorth !== false).map((a) => [a.id, a]));
  const agg = await ctx.db.query(
    `SELECT p.financial_account_id AS id, to_char(e.effective_date,'YYYY-MM') AS month,
       sum(CASE WHEN p.side='debit' THEN p.amount_minor ELSE -p.amount_minor END) AS net
     FROM tally_journal_postings p JOIN tally_journal_events e ON e.owner_id=p.owner_id AND e.currency=p.currency AND e.id=p.event_id
     WHERE p.owner_id=$1 AND p.currency=$2 AND p.financial_account_id IS NOT NULL AND e.effective_date<=$3 GROUP BY 1,2`,
    [ctx.owner, currency, monthEnd(keys[keys.length - 1])],
  );
  const perAccount = new Map<string, Map<string, number>>();
  for (const r of agg.rows) {
    if (!perAccount.has(r.id)) perAccount.set(r.id, new Map());
    perAccount.get(r.id)!.set(r.month, num(r.net));
  }
  const valuations = await ctx.db.query(
    `SELECT h.account_id, v.holding_id, v.date::text AS date, v.value_minor, v.created_at FROM tally_valuations v JOIN tally_holdings h ON h.owner_id=v.owner_id AND h.currency=v.currency AND h.id=v.holding_id
     WHERE v.owner_id=$1 AND v.currency=$2 AND NOT h.archived ORDER BY v.date, v.created_at`,
    [ctx.owner, currency],
  );
  const points: NetWorthPoint[] = [];
  const running = new Map<string, number>();
  for (const month of keys) {
    const end = monthEnd(month);
    for (const [id, byMonth] of perAccount) {
      // accumulate everything up to and including this month (first iteration also folds earlier months)
      for (const [m, net] of byMonth) if (m <= month && (points.length === 0 || m === month)) running.set(id, (running.get(id) ?? 0) + net);
    }
    let cash = 0, cards = 0, loans = 0, investments = 0;
    const valuedAccounts = new Set<string>();
    const latestPerHolding = new Map<string, { accountId: string; value: number }>();
    for (const v of valuations.rows) if (v.date <= end) latestPerHolding.set(v.holding_id, { accountId: v.account_id, value: num(v.value_minor) });
    const marketByAccount = new Map<string, number>();
    for (const { accountId, value } of latestPerHolding.values()) { marketByAccount.set(accountId, (marketByAccount.get(accountId) ?? 0) + value); valuedAccounts.add(accountId); }
    for (const [id, account] of include) {
      const net = running.get(id) ?? 0;
      const bal = isLiability(account.type) ? -net : net;
      if (account.type === "bank" || account.type === "cash") cash += bal;
      else if (account.type === "credit_card") cards += bal;
      else if (account.type === "loan") loans += bal;
      else if (account.type === "investment") investments += valuedAccounts.has(id) ? (marketByAccount.get(id) ?? 0) : bal;
    }
    const assetsMinor = cash + (includeInvestments ? investments : 0);
    const liabilitiesMinor = (includeCreditCards ? cards : 0) + (includeLoans ? loans : 0);
    points.push({ month, assetsMinor, liabilitiesMinor, investmentsMinor: investments, cardsMinor: cards, loansMinor: loans, netMinor: assetsMinor - liabilitiesMinor });
  }
  return points;
}
export async function cashflowSeries(ctx: Ctx, currency: Currency, months = 12, now = new Date()): Promise<CashflowPoint[]> {
  const keys = lastNMonths(months, now);
  const from = `${keys[0]}-01`;
  const to = monthEnd(keys[keys.length - 1]);
  const r = await ctx.db.query(
    `SELECT to_char(e.effective_date,'YYYY-MM') AS month,
       sum(CASE WHEN p.role='income' THEN (CASE WHEN p.side='credit' THEN p.amount_minor ELSE -p.amount_minor END) ELSE 0 END) AS income,
       sum(CASE WHEN p.role='expense' THEN (CASE WHEN p.side='debit' THEN p.amount_minor ELSE -p.amount_minor END) ELSE 0 END) AS expense
     FROM tally_journal_postings p JOIN tally_journal_events e ON e.owner_id=p.owner_id AND e.currency=p.currency AND e.id=p.event_id
     WHERE p.owner_id=$1 AND p.currency=$2 AND p.role IN ('income','expense') AND e.effective_date BETWEEN $3 AND $4 GROUP BY 1`,
    [ctx.owner, currency, from, to],
  );
  const excl = await passThroughExclusions(ctx, currency, from, to);
  const map = new Map(r.rows.map((row) => [row.month, { income: num(row.income), expense: num(row.expense) }]));
  return keys.map((month) => {
    const v = map.get(month) ?? { income: 0, expense: 0 };
    const ex = excl.byMonth.get(month);
    const incomeMinor = Math.max(0, v.income - (ex?.incomeMinor ?? 0));
    const expenseMinor = Math.max(0, v.expense - (ex?.expenseMinor ?? 0));
    return { month, incomeMinor, expenseMinor, netMinor: incomeMinor - expenseMinor };
  });
}
export async function spendingReport(ctx: Ctx, currency: Currency, from: string, to: string) {
  const byCategory = await ctx.db.query(
    `SELECT p.role, p.category_id, c.name, c.color, c.icon, sum(CASE WHEN p.side=(CASE WHEN p.role='expense' THEN 'debit' ELSE 'credit' END) THEN p.amount_minor ELSE -p.amount_minor END) AS total, count(DISTINCT e.id) AS n
     FROM tally_journal_postings p JOIN tally_journal_events e ON e.owner_id=p.owner_id AND e.currency=p.currency AND e.id=p.event_id
     LEFT JOIN tally_categories c ON c.owner_id=p.owner_id AND c.id=p.category_id
     WHERE p.owner_id=$1 AND p.currency=$2 AND p.role IN ('income','expense') AND e.effective_date BETWEEN $3 AND $4 GROUP BY 1,2,3,4,5 ORDER BY total DESC`,
    [ctx.owner, currency, from, to],
  );
  const byPayee = await ctx.db.query(
    `SELECT py.id, py.name, sum(x.amount) AS total, count(*) AS n FROM (
       SELECT e.id, e.payee_id, sum(CASE WHEN p.side='debit' THEN p.amount_minor ELSE -p.amount_minor END) AS amount
       FROM tally_journal_events e JOIN tally_journal_postings p ON p.owner_id=e.owner_id AND p.currency=e.currency AND p.event_id=e.id AND p.role='expense'
       WHERE e.owner_id=$1 AND e.currency=$2 AND e.event_kind IN ('expense','refund') AND e.payee_id IS NOT NULL AND e.effective_date BETWEEN $3 AND $4 GROUP BY 1,2) x
     JOIN tally_payees py ON py.owner_id=$1 AND py.currency=$2 AND py.id=x.payee_id GROUP BY 1,2 ORDER BY total DESC LIMIT 15`,
    [ctx.owner, currency, from, to],
  );
  const byAccount = await ctx.db.query(
    `SELECT a.id, a.document->>'name' AS name, a.account_type AS type,
       sum(CASE WHEN e.event_kind IN ('expense') AND p.financial_account_id=a.id THEN p.amount_minor WHEN e.event_kind='refund' AND p.financial_account_id=a.id THEN -p.amount_minor ELSE 0 END) AS spent
     FROM tally_financial_accounts a JOIN tally_journal_postings p ON p.owner_id=a.owner_id AND p.currency=a.currency AND p.financial_account_id=a.id
     JOIN tally_journal_events e ON e.owner_id=p.owner_id AND e.currency=p.currency AND e.id=p.event_id
     WHERE a.owner_id=$1 AND a.currency=$2 AND e.effective_date BETWEEN $3 AND $4 AND e.event_kind IN ('expense','refund') GROUP BY 1,2,3 HAVING sum(CASE WHEN e.event_kind='expense' THEN p.amount_minor ELSE -p.amount_minor END)<>0 ORDER BY spent DESC`,
    [ctx.owner, currency, from, to],
  );
  const excl = await passThroughExclusions(ctx, currency, from, to);
  const expenses = byCategory.rows
    .filter((r) => r.role === "expense")
    .map((r) => ({ categoryId: r.category_id, name: r.name ?? "Unknown", color: r.color, icon: r.icon, totalMinor: Math.max(0, num(r.total) - (excl.byCategory.get(`expense:${r.category_id}`) ?? 0)), count: num(r.n) }))
    .filter((c) => c.totalMinor > 0)
    .sort((a, b) => b.totalMinor - a.totalMinor);
  const income = byCategory.rows
    .filter((r) => r.role === "income")
    .map((r) => ({ categoryId: r.category_id, name: r.name ?? "Unknown", color: r.color, icon: r.icon, totalMinor: Math.max(0, num(r.total) - (excl.byCategory.get(`income:${r.category_id}`) ?? 0)), count: num(r.n) }))
    .filter((c) => c.totalMinor > 0)
    .sort((a, b) => b.totalMinor - a.totalMinor);
  const expenseTotal = expenses.reduce((s, c) => s + c.totalMinor, 0);
  const incomeTotal = income.reduce((s, c) => s + c.totalMinor, 0);
  const payees = byPayee.rows
    .map((r) => ({ payeeId: r.id, name: r.name, totalMinor: Math.max(0, num(r.total) - (excl.byPayee.get(r.id) ?? 0)), count: num(r.n) }))
    .filter((p) => p.totalMinor > 0)
    .sort((a, b) => b.totalMinor - a.totalMinor);
  return {
    currency, from, to, expenseMinor: expenseTotal, incomeMinor: incomeTotal, netMinor: incomeTotal - expenseTotal,
    excludedPassThroughIncomeMinor: excl.totalIncomeMinor,
    excludedPassThroughExpenseMinor: excl.totalExpenseMinor,
    savingsRatePct: incomeTotal > 0 ? Math.round(((incomeTotal - expenseTotal) / incomeTotal) * 1000) / 10 : null,
    expenses: expenses.map((c) => ({ ...c, sharePct: expenseTotal ? Math.round((c.totalMinor / expenseTotal) * 1000) / 10 : 0 })),
    income,
    payees,
    accounts: byAccount.rows.map((r) => ({ accountId: r.id, name: r.name, type: r.type, spentMinor: num(r.spent) })),
  };
}
export async function categoryTrend(ctx: Ctx, currency: Currency, months = 6, now = new Date()) {
  const keys = lastNMonths(months, now);
  const r = await ctx.db.query(
    `SELECT to_char(e.effective_date,'YYYY-MM') AS month, p.category_id, c.name, c.color, sum(CASE WHEN p.side='debit' THEN p.amount_minor ELSE -p.amount_minor END) AS total
     FROM tally_journal_postings p JOIN tally_journal_events e ON e.owner_id=p.owner_id AND e.currency=p.currency AND e.id=p.event_id
     LEFT JOIN tally_categories c ON c.owner_id=p.owner_id AND c.id=p.category_id
     WHERE p.owner_id=$1 AND p.currency=$2 AND p.role='expense' AND e.effective_date BETWEEN $3 AND $4 GROUP BY 1,2,3,4`,
    [ctx.owner, currency, `${keys[0]}-01`, monthEnd(keys[keys.length - 1])],
  );
  const totals = new Map<string, number>();
  for (const row of r.rows) totals.set(row.category_id, (totals.get(row.category_id) ?? 0) + num(row.total));
  const top = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([id]) => id);
  const names = new Map(r.rows.map((row) => [row.category_id, { name: row.name ?? "Unknown", color: row.color }]));
  const series = keys.map((month) => {
    const point: Record<string, number | string> = { month };
    let other = 0;
    for (const row of r.rows.filter((x) => x.month === month)) {
      if (top.includes(row.category_id)) point[row.category_id] = num(row.total);
      else other += num(row.total);
    }
    if (other) point.other = other;
    return point;
  });
  return { months: keys, categories: top.map((id) => ({ id, ...names.get(id)! })), series };
}
export async function upcoming(ctx: Ctx, currency: Currency, accounts: AccountView[], asOf = todayISO(), horizonDays = 45) {
  const items: Array<{ kind: "card_bill" | "emi" | "recurring" | "subscription" | "maturity"; date: string; label: string; amountMinor: number | null; accountId: string | null; refId: string | null; overdue: boolean; meta?: Record<string, unknown> }> = [];
  const horizon = addDays(asOf, horizonDays);
  for (const a of accounts.filter((x) => !x.archived)) {
    if (a.type === "credit_card") {
      const s = await cardStatus(ctx, currency, a, asOf);
      if (s.latestBill && s.latestBill.remainingMinor > 0) items.push({ kind: "card_bill", date: s.latestBill.dueDate, label: `${a.name} bill`, amountMinor: s.latestBill.remainingMinor, accountId: a.id, refId: s.latestBill.id, overdue: s.latestBill.dueDate < asOf, meta: { minimumMinor: Math.max(0, s.latestBill.minimumDueMinor - s.latestBill.paidMinor) } });
      else if (s.nextStatementDate && s.nextStatementDate <= horizon && a.balanceMinor > 0) items.push({ kind: "card_bill", date: s.nextStatementDate, label: `${a.name} statement`, amountMinor: a.balanceMinor, accountId: a.id, refId: null, overdue: false, meta: { estimate: true } });
    } else if (a.type === "loan" && a.balanceMinor > 0) {
      const s = await loanStatus(ctx, currency, a, asOf);
      if (s.nextEmiDate && s.nextEmi && s.nextEmiDate <= horizon) items.push({ kind: "emi", date: s.nextEmiDate, label: `${a.name} EMI`, amountMinor: s.nextEmi.emiMinor, accountId: a.id, refId: null, overdue: false, meta: { principalMinor: s.nextEmi.principalMinor, interestMinor: s.nextEmi.interestMinor } });
    }
  }
  const rec = await ctx.db.query("SELECT id, name, template, next_date::text AS next_date FROM tally_recurring WHERE owner_id=$1 AND currency=$2 AND active AND next_date<=$3 ORDER BY next_date", [ctx.owner, currency, horizon]);
  const recKeys = new Set<string>();
  for (const r of rec.rows) {
    const accId = r.template?.accountId ?? r.template?.fromAccountId ?? null;
    const mk = merchantKey(r.template?.payee || r.name);
    if (accId && mk) recKeys.add(`${accId}:${mk}`);
    items.push({ kind: "recurring", date: r.next_date, label: r.name, amountMinor: recurringTemplateAmountMinor(r.template) || null, accountId: accId, refId: r.id, overdue: r.next_date < asOf, meta: { template: r.template } });
  }
  const subs = await listSubscriptions(ctx, currency, { includeInactive: false, includeDetected: false, asOf });
  for (const s of subs.items) {
    if (s.accountId && recKeys.has(`${s.accountId}:${s.merchantKey}`)) continue;
    if (s.effectiveNextBillingDate <= horizon) {
      items.push({
        kind: "subscription",
        date: s.effectiveNextBillingDate,
        label: `${s.name} (${s.frequency})`,
        amountMinor: s.amountMinor,
        accountId: s.accountId,
        refId: s.id,
        overdue: s.effectiveNextBillingDate < asOf,
        meta: { autoPay: s.autoPay, frequency: s.frequency },
      });
    }
  }
  const mat = await ctx.db.query("SELECT h.id, h.name, h.maturity_date::text AS d, h.account_id FROM tally_holdings h WHERE h.owner_id=$1 AND h.currency=$2 AND NOT h.archived AND h.maturity_date BETWEEN $3 AND $4", [ctx.owner, currency, asOf, horizon]);
  for (const m of mat.rows) items.push({ kind: "maturity", date: m.d, label: `${m.name} matures`, amountMinor: null, accountId: m.account_id, refId: m.id, overdue: false });
  return items.sort((a, b) => a.date.localeCompare(b.date));
}
export async function overview(ctx: Ctx, currency: Currency, month = monthKey(), asOf = todayISO(), opts?: NetWorthOptions) {
  const accounts = await listAccounts(ctx, currency, { asOf });
  const settings = await getSettings(ctx);
  const nwOpts: NetWorthOptions = {
    includeLoans: opts?.includeLoans ?? settings.netWorth.includeLoans,
    includeCreditCards: opts?.includeCreditCards ?? settings.netWorth.includeCreditCards,
    includeInvestments: opts?.includeInvestments ?? settings.netWorth.includeInvestments,
  };
  const nw = netWorthOf(accounts, nwOpts);
  const series = await netWorthSeries(ctx, currency, 12, new Date(), nwOpts);
  const cashflow = await cashflowSeries(ctx, currency, 12);
  const budgets = await budgetsForMonth(ctx, currency, month);
  const recent = await listTransactions(ctx, currency, { limit: 8 });
  const thisMonth = await spendingReport(ctx, currency, `${month}-01`, monthEnd(month));
  const lastMonth = await spendingReport(ctx, currency, `${shiftMonth(month, -1)}-01`, monthEnd(shiftMonth(month, -1)));
  const up = await upcoming(ctx, currency, accounts, asOf);
  const unc = await countUncategorised(ctx, currency);
  const drafts = await ctx.db.query("SELECT count(*) AS n FROM tally_imports WHERE owner_id=$1 AND currency=$2 AND status='draft'", [ctx.owner, currency]);
  const attention: Array<{ kind: string; label: string; count?: number; href: string }> = [];
  if (unc) attention.push({ kind: "uncategorised", label: `${unc} entries need a category`, count: unc, href: "/transactions?uncategorised=1" });
  const d = num(drafts.rows[0].n);
  if (d) attention.push({ kind: "imports", label: `${d} import${d > 1 ? "s" : ""} waiting for review`, count: d, href: "/import" });
  for (const a of accounts) if ((a.type === "bank" || a.type === "cash") && !a.opening && !a.archived) attention.push({ kind: "opening", label: `${a.name} has no opening balance`, href: `/accounts/${a.id}` });
  for (const u of up) if (u.overdue) attention.push({ kind: "overdue", label: `${u.label} was due ${Math.abs(daysBetween(u.date, asOf))} days ago`, href: u.kind === "subscription" ? "/subscriptions" : u.accountId ? `/accounts/${u.accountId}` : "/" });
  const subsAll = await listSubscriptions(ctx, currency, { includeInactive: true, includeDetected: false, asOf });
  for (const s of subsAll.items) {
    if (s.zombieCharge) {
      attention.push({ kind: "subscription_zombie", label: `Cancelled subscription "${s.name}" was charged on ${s.zombieCharge.date}`, href: "/subscriptions" });
    }
  }
  const stale = accounts.filter((a) => a.type === "bank" && !a.archived && a.lastActivity && daysBetween(a.lastActivity, asOf) > 45);
  for (const a of stale) attention.push({ kind: "stale", label: `${a.name} has no entries for ${daysBetween(a.lastActivity!, asOf)} days`, href: `/accounts/${a.id}` });
  const prevPoint = series.at(-2);
  const goal = settings.savingsGoal[currency] ?? null;
  return {
    currency, month, asOf,
    netWorth: { ...nw, changeMinor: prevPoint ? nw.netMinor - prevPoint.netMinor : null },
    accounts,
    series, cashflow,
    month_summary: {
      incomeMinor: thisMonth.incomeMinor, expenseMinor: thisMonth.expenseMinor, netMinor: thisMonth.netMinor, savingsRatePct: thisMonth.savingsRatePct,
      previous: { incomeMinor: lastMonth.incomeMinor, expenseMinor: lastMonth.expenseMinor, netMinor: lastMonth.netMinor },
      topCategories: thisMonth.expenses.slice(0, 6), topPayees: thisMonth.payees.slice(0, 5),
    },
    budgets,
    goal,
    recent: recent.items,
    upcoming: up,
    attention,
  };
}
export { monthOf };
