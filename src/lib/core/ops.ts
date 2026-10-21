import { z } from "zod";
import { createHash } from "node:crypto";
import { withTx, type Ctx } from "./db.server.ts";
import { AppError, fail } from "./errors.ts";
import { CURRENCIES, type Currency } from "./money.ts";
import { monthKey, todayISO, financialYear, lastNMonths, monthEnd } from "./dates.ts";
import * as ledger from "./ledger.server.ts";
import * as cats from "./categories.server.ts";
import * as reports from "./reports.server.ts";
import * as cards from "./cards.server.ts";
import * as loans from "./loans.server.ts";
import * as inv from "./investments.server.ts";
import * as settings from "./settings.server.ts";
import * as imports from "./import/import.server.ts";
import * as salary from "./salary.server.ts";
import * as recurring from "./recurring.server.ts";
import { num } from "./db.server.ts";

export type Effect = "read" | "write";
export type Op<I extends z.ZodTypeAny = z.ZodTypeAny> = {
  name: string; title: string; description: string; input: I; effect: Effect; destructive?: boolean; ai?: boolean;
  handler: (ctx: Ctx, args: z.infer<I>) => Promise<unknown>;
};
export const ops: Record<string, Op> = Object.create(null);
function op<I extends z.ZodTypeAny>(def: Op<I>) {
  ops[def.name] = def as unknown as Op;
}
// ---------- shared schema pieces ----------
const currency = z.enum(["INR", "USD"]).optional().describe("Ledger currency. Defaults to the workspace default (INR).");
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD").describe("Calendar date, YYYY-MM-DD");
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "YYYY-MM").describe("Month, YYYY-MM");
const minor = z.number().int().describe("Amount in minor units: paise for INR, cents for USD (₹125.50 = 12550)");
const positiveMinor = minor.positive();
const uuid = z.string().uuid();
const accountType = z.enum(["bank", "cash", "credit_card", "loan", "investment"]);
const split = z.object({ categoryId: z.string(), amountMinor: positiveMinor, component: z.enum(["interest", "fee"]).optional() });
const newTransaction = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("expense"), accountId: uuid, amountMinor: positiveMinor.optional(), categoryId: z.string().optional(), splits: z.array(split).optional(), date, note: z.string().max(500).optional(), payee: z.string().max(120).optional() }),
  z.object({ kind: z.literal("income"), accountId: uuid, amountMinor: positiveMinor.optional(), categoryId: z.string().optional(), splits: z.array(split).optional(), date, note: z.string().max(500).optional(), payee: z.string().max(120).optional() }),
  z.object({ kind: z.literal("transfer"), fromAccountId: uuid, toAccountId: uuid, amountMinor: positiveMinor, date, note: z.string().max(500).optional(), payee: z.string().max(120).optional() }).describe("Between own accounts; to a card becomes a card payment, to a loan a principal repayment."),
  z.object({ kind: z.literal("card_payment"), fromAccountId: uuid, toAccountId: uuid, amountMinor: positiveMinor, date, note: z.string().max(500).optional(), payee: z.string().max(120).optional() }),
  z.object({ kind: z.literal("loan_borrowing"), loanAccountId: uuid, toAccountId: uuid, amountMinor: positiveMinor, date, note: z.string().max(500).optional(), payee: z.string().max(120).optional() }),
  z.object({ kind: z.literal("loan_payment"), fromAccountId: uuid, loanAccountId: uuid, principalMinor: minor.nonnegative(), interestMinor: minor.nonnegative().optional(), feeMinor: minor.nonnegative().optional(), interestCategoryId: z.string().optional(), feeCategoryId: z.string().optional(), date, note: z.string().max(500).optional(), payee: z.string().max(120).optional() }),
  z.object({ kind: z.literal("refund"), accountId: uuid, amountMinor: positiveMinor, categoryId: z.string().optional(), date, note: z.string().max(500).optional(), payee: z.string().max(120).optional() }),
]);
const mapping = z.object({
  dateColumn: z.number().int().nonnegative(), descriptionColumns: z.array(z.number().int().nonnegative()), referenceColumn: z.number().int().nonnegative().nullable(), balanceColumn: z.number().int().nonnegative().nullable(),
  dateOrder: z.enum(["dmy", "mdy", "ymd", "auto"]),
  amount: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("debit_credit"), debitColumn: z.number().int().nonnegative(), creditColumn: z.number().int().nonnegative() }),
    z.object({ mode: z.literal("signed"), amountColumn: z.number().int().nonnegative(), positiveIs: z.enum(["in", "out"]) }),
    z.object({ mode: z.literal("indicator"), amountColumn: z.number().int().nonnegative(), indicatorColumn: z.number().int().nonnegative(), debitValues: z.array(z.string()).optional() }),
    z.object({ mode: z.literal("suffix"), amountColumn: z.number().int().nonnegative() }),
  ]),
  skipRowsMatching: z.string().nullable().optional(),
});
const bill = z.object({ statementDate: date, dueDate: date, totalDueMinor: minor.nonnegative(), minimumDueMinor: minor.nonnegative().optional() });
const C = (args: { currency?: Currency }) => args.currency ?? "INR";

// ---------- overview & reports ----------
op({ name: "get_overview", title: "Overview", description: "Dashboard bundle: net worth with breakdown and 12-month series, accounts, this month's income/spend/budgets, upcoming bills and EMIs, recent entries and items needing attention.", input: z.object({ currency, month: month.optional() }), effect: "read", ai: true, handler: (ctx, a) => reports.overview(ctx, C(a), a.month ?? monthKey()) });
op({ name: "get_spending_report", title: "Spending report", description: "Income and expense totals by category, payee and account for a date range.", input: z.object({ currency, from: date, to: date }), effect: "read", ai: true, handler: (ctx, a) => reports.spendingReport(ctx, C(a), a.from, a.to) });
op({ name: "get_category_trend", title: "Category trend", description: "Monthly expense totals for the top categories over recent months.", input: z.object({ currency, months: z.number().int().min(2).max(36).default(6) }), effect: "read", ai: true, handler: (ctx, a) => reports.categoryTrend(ctx, C(a), a.months) });
op({ name: "get_net_worth_series", title: "Net worth history", description: "Month-end assets, liabilities, investments and net worth.", input: z.object({ currency, months: z.number().int().min(2).max(60).default(12) }), effect: "read", ai: true, handler: (ctx, a) => reports.netWorthSeries(ctx, C(a), a.months) });
op({ name: "get_cashflow_series", title: "Cash flow history", description: "Monthly income versus expense.", input: z.object({ currency, months: z.number().int().min(2).max(60).default(12) }), effect: "read", ai: true, handler: (ctx, a) => reports.cashflowSeries(ctx, C(a), a.months) });
op({ name: "get_upcoming", title: "Upcoming obligations", description: "Card bills, EMIs, recurring entries and maturities due within the horizon.", input: z.object({ currency, days: z.number().int().min(1).max(365).default(45) }), effect: "read", ai: true, handler: async (ctx, a) => reports.upcoming(ctx, C(a), await ledger.listAccounts(ctx, C(a)), todayISO(), a.days) });

// ---------- accounts ----------
op({ name: "list_accounts", title: "Accounts", description: "All accounts with current balances (debt positive for cards and loans) and market value for investment accounts.", input: z.object({ currency, includeArchived: z.boolean().default(false), asOf: date.optional() }), effect: "read", ai: true, handler: (ctx, a) => ledger.listAccounts(ctx, C(a), { includeArchived: a.includeArchived, asOf: a.asOf }) });
op({ name: "get_account", title: "Account detail", description: "One account with balance history, card status and bills, loan terms and schedule, or holdings.", input: z.object({ currency, accountId: uuid, months: z.number().int().min(2).max(60).default(12) }), effect: "read", ai: true, handler: async (ctx, a) => {
  const cur = C(a);
  const account = await ledger.getAccount(ctx, cur, a.accountId);
  const months = lastNMonths(a.months);
  const history: Array<{ month: string; balanceMinor: number }> = [];
  for (const m of months) history.push({ month: m, balanceMinor: (await ledger.balances(ctx, cur, monthEnd(m))).get(a.accountId)?.balanceMinor ?? 0 });
  const recent = await ledger.listTransactions(ctx, cur, { accountId: a.accountId, limit: 20 });
  const extra: Record<string, unknown> = {};
  if (account.type === "credit_card") { extra.card = await cards.cardStatus(ctx, cur, account); extra.bills = await cards.listCardBills(ctx, cur, a.accountId); }
  if (account.type === "loan") { const status = await loans.loanStatus(ctx, cur, account); extra.loan = status; extra.schedule = status.terms ? loans.loanSchedule(status.terms) : []; }
  if (account.type === "investment") extra.holdings = await inv.listHoldings(ctx, cur, { accountId: a.accountId });
  return { account, history, recent: recent.items, ...extra };
} });
op({ name: "create_account", title: "Create account", description: "Add a bank, cash, credit card, loan or investment account, optionally with an opening balance (for loans and cards: amount currently owed).", input: z.object({ currency, type: accountType, name: z.string().min(1).max(80), institution: z.string().max(80).optional(), lastFour: z.string().regex(/^\d{2,4}$/).optional(), color: z.string().max(20).optional(), icon: z.string().max(40).optional(), notes: z.string().max(500).optional(), creditLimitMinor: positiveMinor.optional(), statementDay: z.number().int().min(1).max(31).optional(), dueDay: z.number().int().min(1).max(31).optional(), openingBalanceMinor: minor.optional(), openingDate: date.optional() }), effect: "write", ai: true, handler: (ctx, a) => ledger.createAccount(ctx, C(a), a) });
op({ name: "update_account", title: "Update account", description: "Rename, archive/restore, change institution, colour or card terms.", input: z.object({ currency, accountId: uuid, name: z.string().min(1).max(80).optional(), institution: z.string().max(80).optional(), lastFour: z.string().optional(), color: z.string().max(20).optional(), icon: z.string().max(40).optional(), notes: z.string().max(500).optional(), includeInNetWorth: z.boolean().optional(), creditLimitMinor: minor.nonnegative().optional(), statementDay: z.number().int().min(0).max(31).optional(), dueDay: z.number().int().min(0).max(31).optional(), archived: z.boolean().optional() }), effect: "write", ai: true, handler: (ctx, { accountId, ...patch }) => ledger.updateAccount(ctx, C(patch), accountId, patch) });
op({ name: "set_opening_balance", title: "Set opening balance", description: "Record or correct the balance an account had on a date (debt amount for cards and loans). Later corrections post an adjustment rather than rewriting history.", input: z.object({ currency, accountId: uuid, date, balanceMinor: minor }), effect: "write", ai: true, handler: (ctx, a) => ledger.setOpeningBalance(ctx, C(a), a.accountId, a.date, a.balanceMinor) });

// ---------- transactions ----------
op({ name: "list_transactions", title: "List transactions", description: "Search and page through entries. Totals cover the whole filter, not just the page.", input: z.object({ currency, accountId: uuid.optional(), categoryId: z.string().optional(), kind: z.string().optional(), from: date.optional(), to: date.optional(), q: z.string().max(120).optional(), payeeId: uuid.optional(), minMinor: minor.optional(), maxMinor: minor.optional(), includeReversed: z.boolean().optional(), uncategorised: z.boolean().optional(), source: z.string().optional(), limit: z.number().int().min(1).max(500).default(50), offset: z.number().int().min(0).default(0) }), effect: "read", ai: true, handler: (ctx, a) => ledger.listTransactions(ctx, C(a), a) });
op({ name: "get_transaction", title: "Get transaction", description: "One entry with its postings.", input: z.object({ currency, id: uuid }), effect: "read", ai: true, handler: (ctx, a) => ledger.getTransaction(ctx, C(a), a.id) });
op({ name: "create_transaction", title: "Record transaction", description: "Record an expense, income, transfer, card payment, loan borrowing/EMI or refund in one call.", input: z.object({ currency, transaction: newTransaction }), effect: "write", ai: true, handler: (ctx, a) => ledger.createTransaction(ctx, C(a), a.transaction, { source: ctx.actor === "ai" ? "ai" : ctx.actor.startsWith("mcp") ? "mcp" : "manual" }) });
op({ name: "update_transaction", title: "Edit transaction", description: "Change note, payee or category in place; changing amount, date or account reverses and re-posts. Set learn=true to remember the category for similar descriptions.", input: z.object({ currency, id: uuid, note: z.string().max(500).optional(), payee: z.string().max(120).nullable().optional(), categoryId: z.string().optional(), splits: z.array(split).optional(), date: date.optional(), amountMinor: positiveMinor.optional(), accountId: uuid.optional(), counterAccountId: uuid.optional(), learn: z.boolean().optional() }), effect: "write", ai: true, handler: (ctx, { id, learn, ...patch }) => ledger.updateTransaction(ctx, C(patch), id, patch, { learn }) });
op({ name: "delete_transaction", title: "Delete transaction", description: "Reverses an entry (history is kept; balances change as if it never happened).", input: z.object({ currency, id: uuid, note: z.string().max(200).optional() }), effect: "write", destructive: true, ai: true, handler: (ctx, a) => ledger.reverseTransaction(ctx, C(a), a.id, a.note ?? "Deleted") });
op({ name: "bulk_categorise", title: "Bulk categorise", description: "Assign one category to many entries.", input: z.object({ currency, ids: z.array(uuid).min(1).max(500), categoryId: z.string(), learn: z.boolean().default(false) }), effect: "write", ai: true, handler: (ctx, a) => ledger.bulkCategorise(ctx, C(a), a.ids, a.categoryId, a.learn) });
op({ name: "find_duplicates", title: "Find similar entries", description: "Entries on the same account with the same amount within a few days — use before recording to avoid double entry.", input: z.object({ currency, accountId: uuid, amountMinor: positiveMinor, date, days: z.number().int().min(0).max(30).default(3) }), effect: "read", ai: true, handler: (ctx, a) => ledger.findSimilar(ctx, C(a), a) });
op({ name: "suggest_category", title: "Suggest category", description: "Rule, payee-memory and keyword based suggestion for a description.", input: z.object({ currency, description: z.string().min(1).max(500), direction: z.enum(["in", "out"]).default("out"), accountId: uuid.optional() }), effect: "read", ai: true, handler: async (ctx, a) => (await cats.buildCategoriser(ctx, C(a)))(a.description, a.direction, a.accountId) });

// ---------- categories, payees, rules, budgets ----------
op({ name: "list_categories", title: "Categories", description: "Income and expense categories.", input: z.object({ includeArchived: z.boolean().default(false) }), effect: "read", ai: true, handler: (ctx, a) => cats.listCategories(ctx, a.includeArchived) });
op({ name: "create_category", title: "Create category", description: "Add a category.", input: z.object({ kind: z.enum(["income", "expense"]), name: z.string().min(1).max(60), icon: z.string().max(40).optional(), color: z.string().max(20).optional(), parentId: z.string().optional() }), effect: "write", ai: true, handler: (ctx, a) => cats.createCategory(ctx, a) });
op({ name: "update_category", title: "Update category", description: "Rename, recolour, archive or reorder a category.", input: z.object({ id: z.string(), name: z.string().min(1).max(60).optional(), icon: z.string().max(40).nullable().optional(), color: z.string().max(20).nullable().optional(), archived: z.boolean().optional(), sort: z.number().int().optional(), parentId: z.string().nullable().optional() }), effect: "write", ai: true, handler: (ctx, { id, ...patch }) => cats.updateCategory(ctx, id, patch) });
op({ name: "merge_category", title: "Merge category", description: "Move every entry from one category into another and archive the source.", input: z.object({ fromId: z.string(), intoId: z.string() }), effect: "write", destructive: true, handler: (ctx, a) => cats.mergeCategory(ctx, a.fromId, a.intoId) });
op({ name: "search_payees", title: "Payees", description: "Payee memory with default category and account.", input: z.object({ currency, q: z.string().max(120).default(""), limit: z.number().int().min(1).max(50).default(8) }), effect: "read", ai: true, handler: (ctx, a) => cats.searchPayees(ctx, C(a), a.q, a.limit) });
op({ name: "update_payee", title: "Update payee", description: "Rename a payee or set its default category/account.", input: z.object({ currency, id: uuid, name: z.string().max(120).optional(), defaultCategoryId: z.string().nullable().optional(), defaultAccountId: uuid.nullable().optional() }), effect: "write", handler: (ctx, { id, ...patch }) => cats.updatePayee(ctx, C(patch), id, patch) });
op({ name: "list_rules", title: "Categorisation rules", description: "Rules that map description patterns to categories, payees or transfer accounts.", input: z.object({ currency }), effect: "read", ai: true, handler: (ctx, a) => cats.listRules(ctx, C(a)) });
op({ name: "create_rule", title: "Create rule", description: "When a description matches, apply a category, payee name and/or treat it as a transfer to an account.", input: z.object({ currency, pattern: z.string().min(1).max(200), matchKind: z.enum(["contains", "regex", "equals"]).default("contains"), categoryId: z.string().nullable().optional(), payeeName: z.string().max(120).nullable().optional(), accountId: uuid.nullable().optional(), transferAccountId: uuid.nullable().optional(), priority: z.number().int().optional() }), effect: "write", ai: true, handler: (ctx, a) => cats.createRule(ctx, C(a), a) });
op({ name: "delete_rule", title: "Delete rule", description: "Remove a rule.", input: z.object({ currency, id: uuid }), effect: "write", destructive: true, handler: (ctx, a) => cats.deleteRule(ctx, C(a), a.id) });
op({ name: "apply_rules", title: "Apply rules to history", description: "Re-categorise uncategorised entries using current rules and keyword hints. Returns how many changed.", input: z.object({ currency, from: date.optional(), onlyUncategorised: z.boolean().default(true) }), effect: "write", ai: true, handler: async (ctx, a) => {
  const cur = C(a);
  const categorise = await cats.buildCategoriser(ctx, cur);
  const list = await ledger.listTransactions(ctx, cur, { uncategorised: a.onlyUncategorised, from: a.from, limit: 500 });
  let changed = 0;
  for (const t of list.items) {
    if (!["expense", "income"].includes(t.kind)) continue;
    const s = categorise(`${t.payee?.name ?? ""} ${t.note}`, t.kind === "income" ? "in" : "out", t.accountId ?? undefined);
    if (s.categoryId && s.categoryId !== t.categoryId) { await ledger.updateTransaction(ctx, cur, t.id, { categoryId: s.categoryId, ...(s.payeeName && !t.payee ? { payee: s.payeeName } : {}) }); changed += 1; }
  }
  return { scanned: list.items.length, changed };
} });
op({ name: "get_budgets", title: "Budgets", description: "Category limits and spending for a month.", input: z.object({ currency, month: month.optional() }), effect: "read", ai: true, handler: (ctx, a) => settings.budgetsForMonth(ctx, C(a), a.month ?? monthKey()) });
op({ name: "set_budget", title: "Set budget", description: "Set a monthly limit for a category (month '*' applies to every month); null removes it.", input: z.object({ currency, month: z.string().regex(/^(\*|\d{4}-(0[1-9]|1[0-2]))$/), categoryId: z.string(), limitMinor: positiveMinor.nullable() }), effect: "write", ai: true, handler: (ctx, a) => settings.setBudget(ctx, C(a), a) });
op({ name: "set_savings_goal", title: "Savings goal", description: "Set the monthly savings target shown on the dashboard.", input: z.object({ currency, name: z.string().max(60), targetMinor: minor.nonnegative() }), effect: "write", ai: true, handler: async (ctx, a) => { const s = await settings.getSettings(ctx); return settings.updateSettings(ctx, { savingsGoal: { ...s.savingsGoal, [C(a)]: { name: a.name, targetMinor: a.targetMinor } } }); } });

// ---------- cards & loans ----------
op({ name: "list_card_bills", title: "Card bills", description: "Statement bills for a credit card with paid/remaining status.", input: z.object({ currency, accountId: uuid }), effect: "read", ai: true, handler: async (ctx, a) => { await ledger.requireAccount(ctx, C(a), a.accountId, ["credit_card"], true); return cards.listCardBills(ctx, C(a), a.accountId); } });
op({ name: "record_card_bill", title: "Record card bill", description: "Record a credit card statement (statement date, due date, total and minimum due).", input: z.object({ currency, accountId: uuid, statementDate: date, dueDate: date, totalDueMinor: minor.nonnegative(), minimumDueMinor: minor.nonnegative().optional() }), effect: "write", ai: true, handler: (ctx, a) => cards.recordCardBill(ctx, C(a), a) });
op({ name: "delete_card_bill", title: "Delete card bill", description: "Remove a recorded bill.", input: z.object({ currency, id: uuid }), effect: "write", destructive: true, handler: (ctx, a) => cards.deleteCardBill(ctx, C(a), a.id) });
op({ name: "set_loan_terms", title: "Set loan terms", description: "Principal, annual rate (basis points: 8.5% = 850), tenure, EMI and first EMI date for a loan account.", input: z.object({ currency, accountId: uuid, principalMinor: positiveMinor, annualRateBps: z.number().int().min(0).max(100000), tenureMonths: z.number().int().min(1).max(600), emiMinor: positiveMinor.optional(), firstEmiDate: date, lender: z.string().max(80).optional(), notes: z.string().max(500).optional() }), effect: "write", ai: true, handler: (ctx, a) => loans.setLoanTerms(ctx, C(a), a) });
op({ name: "get_loan_schedule", title: "Loan schedule", description: "Amortisation schedule and payoff projection for a loan.", input: z.object({ currency, accountId: uuid }), effect: "read", ai: true, handler: async (ctx, a) => { await ledger.requireAccount(ctx, C(a), a.accountId, ["loan"], true); const account = await ledger.getAccount(ctx, C(a), a.accountId); const status = await loans.loanStatus(ctx, C(a), account); return { status, schedule: status.terms ? loans.loanSchedule(status.terms) : [] }; } });

// ---------- investments ----------
op({ name: "get_portfolio", title: "Portfolio", description: "Investment accounts, holdings with latest valuations, allocation and gains.", input: z.object({ currency, asOf: date.optional() }), effect: "read", ai: true, handler: (ctx, a) => inv.portfolio(ctx, C(a), a.asOf) });
op({ name: "list_holdings", title: "Holdings", description: "Holdings with latest valuation.", input: z.object({ currency, accountId: uuid.optional(), includeArchived: z.boolean().default(false) }), effect: "read", ai: true, handler: (ctx, a) => inv.listHoldings(ctx, C(a), a) });
op({ name: "create_holding", title: "Create holding", description: "Add a holding (fund, stock, gold, FD, RD, PPF…) inside an investment account, optionally with its first valuation.", input: z.object({ currency, accountId: uuid, type: z.enum(["mutual_fund", "stock", "etf", "gold", "fixed_deposit", "recurring_deposit", "ppf", "epf", "nps", "bond", "crypto", "real_estate", "other"]), name: z.string().min(1).max(120), identifier: z.string().max(60).optional(), maturityDate: date.optional(), expectedRateBps: z.number().int().optional(), initial: z.object({ date, units: z.number().optional(), costMinor: minor.nonnegative(), valueMinor: minor.nonnegative() }).optional() }), effect: "write", ai: true, handler: (ctx, a) => inv.createHolding(ctx, C(a), a) });
op({ name: "update_holding", title: "Update holding", description: "Rename, retype, archive or set maturity for a holding.", input: z.object({ currency, id: uuid, name: z.string().max(120).optional(), identifier: z.string().max(60).nullable().optional(), type: z.string().optional(), archived: z.boolean().optional(), maturityDate: date.nullable().optional(), expectedRateBps: z.number().int().nullable().optional() }), effect: "write", handler: (ctx, { id, ...patch }) => inv.updateHolding(ctx, C(patch), id, patch as any) });
op({ name: "record_valuation", title: "Record valuation", description: "Dated observation of a holding's units, cost basis and current value.", input: z.object({ currency, holdingId: uuid, date, units: z.number().nullable().optional(), costMinor: minor.nonnegative(), valueMinor: minor.nonnegative(), note: z.string().max(200).optional() }), effect: "write", ai: true, handler: (ctx, a) => inv.recordValuation(ctx, C(a), a) });
op({ name: "list_valuations", title: "Valuation history", description: "Past valuations for a holding.", input: z.object({ currency, holdingId: uuid, limit: z.number().int().min(1).max(500).default(100) }), effect: "read", ai: true, handler: (ctx, a) => inv.listValuations(ctx, C(a), a.holdingId, a.limit) });
op({ name: "delete_valuation", title: "Delete valuation", description: "Remove a valuation observation.", input: z.object({ currency, id: uuid }), effect: "write", destructive: true, handler: (ctx, a) => inv.deleteValuation(ctx, C(a), a.id) });

// ---------- imports ----------
op({ name: "list_imports", title: "Imports", description: "Statement imports (drafts and committed).", input: z.object({ currency, status: z.enum(["draft", "committed", "cancelled"]).optional(), accountId: uuid.optional(), limit: z.number().int().min(1).max(100).default(30) }), effect: "read", ai: true, handler: (ctx, a) => imports.listImports(ctx, C(a), a) });
op({ name: "create_import", title: "Start import", description: "Parse an uploaded CSV/PDF (fileId) or pasted text into a reviewable import for an account. Detects bank format, columns, period, duplicates and suggests categories.", input: z.object({ currency, accountId: uuid, fileId: uuid.optional(), text: z.string().max(5_000_000).optional(), fileName: z.string().max(200).optional(), mapping: mapping.optional(), periodFrom: date.optional(), periodTo: date.optional(), openingMinor: minor.nullable().optional(), closingMinor: minor.nullable().optional(), bill: bill.nullable().optional() }), effect: "write", ai: true, handler: (ctx, a) => imports.createImport(ctx, C(a), a as any) });
op({ name: "get_import", title: "Import detail", description: "Import metadata, summary and reconciliation; set includeRows for the row list.", input: z.object({ currency, importId: uuid, includeRows: z.boolean().default(false), status: z.string().optional(), limit: z.number().int().min(1).max(2000).default(500), offset: z.number().int().min(0).default(0) }), effect: "read", ai: true, handler: async (ctx, a) => { const view = await imports.getImport(ctx, C(a), a.importId); if (!a.includeRows) return view; const rows = await imports.listImportRows(ctx, C(a), a.importId, { status: a.status, limit: a.limit, offset: a.offset }); return { ...view, ...rows }; } });
op({ name: "preview_import_table", title: "Import raw table", description: "Headers and the first rows of the parsed file, for column mapping.", input: z.object({ currency, importId: uuid, limit: z.number().int().min(1).max(100).default(15) }), effect: "read", handler: (ctx, a) => imports.previewTable(ctx, C(a), a.importId, a.limit) });
op({ name: "update_import", title: "Update import", description: "Change the column mapping, target account, period, opening/closing balance or card bill of a draft import. Mapping/account changes rebuild the rows.", input: z.object({ currency, importId: uuid, mapping: mapping.optional(), accountId: uuid.optional(), periodFrom: date.nullable().optional(), periodTo: date.nullable().optional(), openingMinor: minor.nullable().optional(), closingMinor: minor.nullable().optional(), bill: bill.nullable().optional() }), effect: "write", ai: true, handler: (ctx, { importId, ...patch }) => imports.updateImport(ctx, C(patch), importId, patch as any) });
op({ name: "decide_import_rows", title: "Decide import rows", description: "Set status (new/excluded/duplicate/matched), category, payee, kind or counter account on rows; learn=true remembers the category for that merchant.", input: z.object({ currency, importId: uuid, decisions: z.array(z.object({ id: uuid, status: z.enum(["new", "excluded", "duplicate", "matched"]).optional(), categoryId: z.string().nullable().optional(), payeeName: z.string().max(120).nullable().optional(), kind: z.string().nullable().optional(), counterAccountId: uuid.nullable().optional(), matchEventId: uuid.nullable().optional(), learn: z.boolean().optional(), date: date.optional(), movementMinor: minor.optional(), description: z.string().max(500).optional() })).min(1).max(2000) }), effect: "write", ai: true, handler: (ctx, a) => imports.decideRows(ctx, C(a), a.importId, a.decisions) });
op({ name: "decide_similar_rows", title: "Decide similar rows", description: "Apply one decision to every row in the import from the same merchant.", input: z.object({ currency, importId: uuid, rowId: uuid, categoryId: z.string().nullable().optional(), payeeName: z.string().max(120).nullable().optional(), kind: z.string().nullable().optional(), counterAccountId: uuid.nullable().optional(), status: z.enum(["new", "excluded", "duplicate", "matched"]).optional(), learn: z.boolean().optional() }), effect: "write", ai: true, handler: (ctx, { importId, rowId, ...decision }) => imports.decideSimilar(ctx, C(decision), importId, rowId, decision) });
op({ name: "commit_import", title: "Commit import", description: "Post every row marked new, link matched rows, skip duplicates/excluded, and record the card bill if present.", input: z.object({ currency, importId: uuid }), effect: "write", ai: true, handler: (ctx, a) => imports.commitImport(ctx, C(a), a.importId) });
op({ name: "cancel_import", title: "Cancel import", description: "Discard a draft import.", input: z.object({ currency, importId: uuid }), effect: "write", destructive: true, handler: (ctx, a) => imports.cancelImport(ctx, C(a), a.importId) });

// ---------- salary & tax ----------
op({ name: "list_pay_slips", title: "Pay slips", description: "Recorded salary slips, optionally for one financial year (e.g. 2025-26).", input: z.object({ currency, fy: z.string().regex(/^\d{4}-\d{2}$/).optional() }), effect: "read", ai: true, handler: (ctx, a) => salary.listPaySlips(ctx, C(a), a) });
op({ name: "create_pay_slip", title: "Record pay slip", description: "Record a salary slip (gross, components, deductions such as pf/tds/professionalTax, net). Optionally post the net amount as salary income to a bank account.", input: z.object({ currency, employer: z.string().max(80).optional(), payDate: date, periodMonth: month.optional(), grossMinor: minor.nonnegative().optional(), netMinor: minor.nonnegative().optional(), components: z.record(z.string(), minor).optional(), deductions: z.record(z.string(), minor).optional(), tdsMinor: minor.nonnegative().optional(), notes: z.string().max(500).optional(), fileId: uuid.optional(), postToAccountId: uuid.nullable().optional() }), effect: "write", ai: true, handler: (ctx, a) => salary.createPaySlip(ctx, C(a), a) });
op({ name: "update_pay_slip", title: "Update pay slip", description: "Edit a recorded pay slip.", input: z.object({ currency, id: uuid, employer: z.string().max(80).optional(), payDate: date.optional(), periodMonth: month.optional(), grossMinor: minor.nonnegative().optional(), netMinor: minor.nonnegative().optional(), components: z.record(z.string(), minor).optional(), deductions: z.record(z.string(), minor).optional(), tdsMinor: minor.nonnegative().optional(), notes: z.string().max(500).optional() }), effect: "write", handler: (ctx, { id, ...patch }) => salary.updatePaySlip(ctx, C(patch), id, patch) });
op({ name: "delete_pay_slip", title: "Delete pay slip", description: "Remove a pay slip (the posted salary entry, if any, stays).", input: z.object({ currency, id: uuid }), effect: "write", destructive: true, handler: (ctx, a) => salary.deletePaySlip(ctx, C(a), a.id) });
op({ name: "get_tax_summary", title: "Tax summary", description: "Financial-year salary totals, TDS, old vs new regime estimate and projected liability.", input: z.object({ currency, fy: z.string().regex(/^\d{4}-\d{2}$/).optional() }), effect: "read", ai: true, handler: (ctx, a) => salary.taxSummary(ctx, C(a), a.fy ?? financialYear(todayISO())) });
op({ name: "set_tax_year", title: "Tax year settings", description: "Choose regime and record declarations (80C, 80D, hraExempt…), other income and advance tax for a financial year.", input: z.object({ fy: z.string().regex(/^\d{4}-\d{2}$/), regime: z.enum(["new", "old"]).optional(), declarations: z.record(z.string(), minor.nonnegative()).optional(), otherIncomeMinor: minor.nonnegative().optional(), advanceTaxMinor: minor.nonnegative().optional(), notes: z.string().max(500).optional() }), effect: "write", ai: true, handler: (ctx, a) => salary.setTaxYear(ctx, a) });

// ---------- recurring ----------
op({ name: "list_recurring", title: "Recurring entries", description: "Scheduled entries (rent, SIPs, subscriptions) and their next dates.", input: z.object({ currency, includeInactive: z.boolean().default(false) }), effect: "read", ai: true, handler: (ctx, a) => recurring.listRecurring(ctx, C(a), a.includeInactive) });
op({ name: "create_recurring", title: "Create recurring entry", description: "Schedule a transaction template to be posted on a cadence (you confirm each occurrence).", input: z.object({ currency, name: z.string().min(1).max(80), template: newTransaction, frequency: z.enum(["weekly", "monthly", "quarterly", "yearly"]), nextDate: date }), effect: "write", ai: true, handler: (ctx, a) => recurring.createRecurring(ctx, C(a), a) });
op({ name: "update_recurring", title: "Update recurring entry", description: "Change template, cadence, next date or pause it.", input: z.object({ currency, id: uuid, name: z.string().max(80).optional(), template: newTransaction.optional(), frequency: z.enum(["weekly", "monthly", "quarterly", "yearly"]).optional(), nextDate: date.optional(), active: z.boolean().optional() }), effect: "write", handler: (ctx, { id, ...patch }) => recurring.updateRecurring(ctx, C(patch), id, patch) });
op({ name: "delete_recurring", title: "Delete recurring entry", description: "Remove a schedule.", input: z.object({ currency, id: uuid }), effect: "write", destructive: true, handler: (ctx, a) => recurring.deleteRecurring(ctx, C(a), a.id) });
op({ name: "post_recurring", title: "Post recurring entry", description: "Post the next occurrence now (optionally with a different date/amount) or skip it.", input: z.object({ currency, id: uuid, date: date.optional(), amountMinor: positiveMinor.optional(), skip: z.boolean().optional() }), effect: "write", ai: true, handler: (ctx, a) => recurring.postRecurring(ctx, C(a), a.id, a) });

// ---------- settings & misc ----------
op({ name: "get_settings", title: "Settings", description: "Workspace settings (default currency, savings goals, AI provider, theme).", input: z.object({}), effect: "read", handler: (ctx) => settings.getSettings(ctx) });
op({ name: "update_settings", title: "Update settings", description: "Change settings. ai.apiKey stores the provider key server-side.", input: z.object({ defaultCurrency: z.enum(["INR", "USD"]).optional(), theme: z.enum(["system", "light", "dark"]).optional(), monthStartDay: z.number().int().min(1).max(28).optional(), ai: z.object({ provider: z.enum(["deepseek", "openai-compatible"]).optional(), baseUrl: z.string().max(200).optional(), model: z.string().max(80).optional(), shareNotes: z.boolean().optional(), apiKey: z.string().max(500).nullable().optional() }).optional() }), effect: "write", handler: (ctx, a) => settings.updateSettings(ctx, a as any) });
op({ name: "list_audit", title: "Audit log", description: "Recent actions.", input: z.object({ limit: z.number().int().min(1).max(500).default(100), before: z.number().int().optional() }), effect: "read", handler: async (ctx, a) => { const r = await ctx.db.query(`SELECT id, at, actor, action, entity, entity_id, detail FROM tally_audit_log WHERE owner_id=$1 ${a.before ? "AND id<$3" : "AND $3::bigint IS NULL"} ORDER BY id DESC LIMIT $2`, [ctx.owner, a.limit, a.before ?? null]); return r.rows.map((x) => ({ id: num(x.id), at: new Date(x.at).toISOString(), actor: x.actor, action: x.action, entity: x.entity, entityId: x.entity_id, detail: x.detail })); } });
op({ name: "get_status", title: "Service status", description: "Health, counts and version.", input: z.object({}), effect: "read", ai: true, handler: async (ctx) => { const r = await ctx.db.query("SELECT (SELECT count(*) FROM tally_financial_accounts WHERE owner_id=$1) AS accounts, (SELECT count(*) FROM tally_journal_events WHERE owner_id=$1) AS events, (SELECT count(*) FROM tally_imports WHERE owner_id=$1) AS imports", [ctx.owner]); return { ok: true, version: 3, currencies: CURRENCIES, accounts: num(r.rows[0].accounts), events: num(r.rows[0].events), imports: num(r.rows[0].imports), today: todayISO() }; } });

// ---------- runner ----------
export type RunOptions = { owner: string; actor: string; idempotencyKey?: string | null };
export function opList(filter: { ai?: boolean } = {}) {
  return Object.values(ops).filter((o) => (filter.ai ? o.ai : true));
}
export function jsonSchemaFor(o: Op) {
  return z.toJSONSchema(o.input, { unrepresentable: "any", io: "input" }) as Record<string, unknown>;
}
const seeded = new Set<string>();
/** Seeds built-in categories once per owner per process, in its own write transaction so read ops stay read-only. */
async function ensureSeeded(owner: string) {
  if (seeded.has(owner)) return;
  await withTx(owner, "system", (ctx) => cats.ensureDefaultCategories(ctx));
  seeded.add(owner);
}
export async function runOp(name: string, rawArgs: unknown, options: RunOptions): Promise<unknown> {
  const def = ops[name];
  if (!def) throw new AppError("unknown_op", `Unknown operation "${name}".`, 404);
  const parsed = def.input.safeParse(rawArgs ?? {});
  if (!parsed.success) throw new AppError("invalid_args", parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ").slice(0, 1000), 400, parsed.error.issues);
  const args: any = parsed.data;
  await ensureSeeded(options.owner);
  return withTx(options.owner, options.actor, async (ctx) => {
    if (Object.hasOwn((def.input as any).shape ?? {}, "currency") && args.currency === undefined) args.currency = (await settings.getSettings(ctx)).defaultCurrency;
    if (def.effect === "write" && options.idempotencyKey) {
      const fingerprint = createHash("sha256").update(JSON.stringify({ name, args })).digest("hex");
      const prior = await ctx.db.query("SELECT fingerprint, response FROM tally_idempotency WHERE owner_id=$1 AND key=$2", [ctx.owner, options.idempotencyKey]);
      if (prior.rows[0]) {
        if (prior.rows[0].fingerprint !== fingerprint) fail("idempotency_conflict", "This idempotency key was used for a different request.", 409);
        return prior.rows[0].response;
      }
      const result = await def.handler(ctx, args);
      await ctx.db.query("DELETE FROM tally_idempotency WHERE owner_id=$1 AND created_at < now() - interval '2 days'", [ctx.owner]);
      await ctx.db.query("INSERT INTO tally_idempotency(owner_id,key,fingerprint,response) VALUES($1,$2,$3,$4)", [ctx.owner, options.idempotencyKey, fingerprint, JSON.stringify(result ?? null)]);
      return result;
    }
    return def.handler(ctx, args);
  }, def.effect === "read");
}
