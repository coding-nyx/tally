import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { OTHER_INCOME, UNCATEGORISED_EXPENSE } from "../../defaults.ts";

const testUrl = process.env.TEST_DATABASE_URL?.trim();
if (!testUrl) throw new Error("TEST_DATABASE_URL is required for database tests.");
const parsed = new URL(testUrl);
if (!new Set(["127.0.0.1", "localhost", "::1"]).has(parsed.hostname)) throw new Error("Database tests only run against a loopback PostgreSQL URL.");

const guard = new pg.Client({ connectionString: testUrl });
await guard.connect();
try {
  const identity = await guard.query("SELECT current_database() AS database, current_user AS role, to_regclass('public.tally_disposable_test_marker') AS marker_table");
  const row = identity.rows[0];
  if (row.database !== "tally_test" || row.role !== "tally_test") throw new Error("Refusing database tests: expected the exact tally_test database and role.");
  if (!row.marker_table) throw new Error("Refusing database tests: independently provision public.tally_disposable_test_marker first.");
  const marker = await guard.query("SELECT 1 FROM public.tally_disposable_test_marker WHERE marker=$1", ["TALLY_AGENT_TEST_ONLY"]);
  if (marker.rowCount !== 1) throw new Error("Refusing database tests: disposable-test marker is missing.");
} finally {
  await guard.end();
}

process.env.TALLY_AGENT_DATABASE_URL = testUrl;
const { runOp } = await import("../../ops.ts");

function harness(label: string) {
  const options = { owner: `${label}-${randomUUID()}`, actor: "test" };
  const call = <T = any>(name: string, args: Record<string, unknown> = {}) => runOp(name, { currency: "INR", ...args }, options) as Promise<T>;
  return { call };
}

test("uncategorised filter: includes expense:Uncategorised and income:Other, excludes expense:Personal, handles refunds, splits, pagination, overview, and apply_rules", async () => {
  const { call } = harness("uncat-filter");
  const bank = await call<any>("create_account", { type: "bank", name: "Primary Bank", openingBalanceMinor: 500_000, openingDate: "2026-01-01" });

  // 1. Uncategorised expense -> INCLUDED when uncategorised=true
  const uncatExpense = await call<any>("create_transaction", {
    transaction: { kind: "expense", accountId: bank.id, amountMinor: 50_000, categoryId: UNCATEGORISED_EXPENSE, date: "2026-06-01", note: "MYSTERY-MERCHANT-UNCAT" },
  });
  // 2. Personal expense -> EXCLUDED when uncategorised=true
  const personalExpense = await call<any>("create_transaction", {
    transaction: { kind: "expense", accountId: bank.id, amountMinor: 60_000, categoryId: "expense:Personal", date: "2026-06-02", note: "PERSONAL-GROOMING-KEEP" },
  });
  // 3. Other income -> INCLUDED when uncategorised=true
  const otherIncome = await call<any>("create_transaction", {
    transaction: { kind: "income", accountId: bank.id, amountMinor: 100_000, categoryId: OTHER_INCOME, date: "2026-06-03", note: "MISC-CREDIT-OTHER" },
  });
  // 4. Categorised income -> EXCLUDED when uncategorised=true
  const salaryIncome = await call<any>("create_transaction", {
    transaction: { kind: "income", accountId: bank.id, amountMinor: 250_000, categoryId: "income:Pay", date: "2026-06-04", note: "Monthly salary" },
  });
  // 5. Uncategorised refund -> INCLUDED when uncategorised=true
  const uncatRefund = await call<any>("create_transaction", {
    transaction: { kind: "refund", accountId: bank.id, amountMinor: 20_000, categoryId: UNCATEGORISED_EXPENSE, date: "2026-06-05", note: "Uncategorised refund" },
  });
  // 6. Categorised refund -> EXCLUDED when uncategorised=true
  const catRefund = await call<any>("create_transaction", {
    transaction: { kind: "refund", accountId: bank.id, amountMinor: 15_000, categoryId: "expense:Shopping", date: "2026-06-06", note: "Shopping refund" },
  });
  // 7. Split expense containing an uncategorised split -> INCLUDED when uncategorised=true
  const uncatSplit = await call<any>("create_transaction", {
    transaction: {
      kind: "expense",
      accountId: bank.id,
      date: "2026-06-07",
      note: "Split with uncategorised part",
      splits: [
        { categoryId: "expense:Groceries", amountMinor: 30_000 },
        { categoryId: UNCATEGORISED_EXPENSE, amountMinor: 40_000 },
      ],
    },
  });
  // 8. Fully categorised split expense (including Personal) -> EXCLUDED when uncategorised=true
  const catSplit = await call<any>("create_transaction", {
    transaction: {
      kind: "expense",
      accountId: bank.id,
      date: "2026-06-08",
      note: "Split groceries and personal",
      splits: [
        { categoryId: "expense:Groceries", amountMinor: 30_000 },
        { categoryId: "expense:Personal", amountMinor: 20_000 },
      ],
    },
  });
  // 9. Reversed uncategorised expense -> EXCLUDED from active queries
  const reversedUncat = await call<any>("create_transaction", {
    transaction: { kind: "expense", accountId: bank.id, amountMinor: 99_900, categoryId: UNCATEGORISED_EXPENSE, date: "2026-06-09", note: "Deleted uncategorised" },
  });
  await call("delete_transaction", { id: reversedUncat.id, note: "Remove duplicate" });

  // uncategorised: true -> exact 4 matching entries
  const onlyUncat = await call<any>("list_transactions", { uncategorised: true, limit: 50, offset: 0 });
  const uncatIds = new Set(onlyUncat.items.map((t: any) => t.id));
  assert.equal(onlyUncat.total, 4);
  assert.equal(onlyUncat.items.length, 4);
  assert.deepEqual(uncatIds, new Set([uncatExpense.id, otherIncome.id, uncatRefund.id, uncatSplit.id]));
  assert.equal(uncatIds.has(personalExpense.id), false);
  assert.equal(uncatIds.has(salaryIncome.id), false);
  assert.equal(uncatIds.has(catRefund.id), false);
  assert.equal(uncatIds.has(catSplit.id), false);
  assert.equal(uncatIds.has(reversedUncat.id), false);
  assert.equal(onlyUncat.incomeMinor, 100_000);
  // 50,000 (expense) + 70,000 (split) - 20,000 (refund) = 100,000
  assert.equal(onlyUncat.expenseMinor, 100_000);

  // Verify split view shows first split as categoryId while still carrying the uncategorised split
  const splitItem = onlyUncat.items.find((t: any) => t.id === uncatSplit.id);
  assert.equal(splitItem.categoryId, "expense:Groceries");
  assert.ok(splitItem.splits.some((s: any) => s.categoryId === UNCATEGORISED_EXPENSE));

  // Pagination: total and totals stay full filtered count across pages, items partition the set cleanly
  const page1 = await call<any>("list_transactions", { uncategorised: true, limit: 2, offset: 0 });
  const page2 = await call<any>("list_transactions", { uncategorised: true, limit: 2, offset: 2 });
  assert.equal(page1.total, 4);
  assert.equal(page1.items.length, 2);
  assert.equal(page1.incomeMinor, 100_000);
  assert.equal(page1.expenseMinor, 100_000);
  assert.equal(page2.total, 4);
  assert.equal(page2.items.length, 2);
  assert.equal(page2.incomeMinor, 100_000);
  assert.equal(page2.expenseMinor, 100_000);
  const pagedIds = [...page1.items, ...page2.items].map((t: any) => t.id);
  assert.equal(new Set(pagedIds).size, 4);
  assert.deepEqual(new Set(pagedIds), uncatIds);

  // uncategorised: false -> filter disabled, returns all active entries (opening + 8 active transactions)
  const withFalse = await call<any>("list_transactions", { uncategorised: false, limit: 50, offset: 0 });
  const withOmitted = await call<any>("list_transactions", { limit: 50, offset: 0 });
  assert.equal(withFalse.total, 9); // 1 opening + 8 active fixtures
  assert.equal(withFalse.items.length, 9);
  assert.equal(withFalse.total, withOmitted.total);
  assert.deepEqual(
    withFalse.items.map((t: any) => t.id),
    withOmitted.items.map((t: any) => t.id),
  );
  // Income: 100,000 + 250,000 = 350,000
  assert.equal(withFalse.incomeMinor, 350_000);
  // Expense: 50,000 + 60,000 + 70,000 + 50,000 - 20,000 - 15,000 = 195,000
  assert.equal(withFalse.expenseMinor, 195_000);
  assert.equal(withFalse.items.some((t: any) => t.id === reversedUncat.id), false);

  // Overview attention count must match list_transactions({ uncategorised: true }).total (including uncategorised refund & split)
  const overview = await call<any>("get_overview", { month: "2026-06" });
  const uncAttention = overview.attention.find((a: any) => a.kind === "uncategorised");
  assert.ok(uncAttention, "Expected uncategorised attention item in overview");
  assert.equal(uncAttention.count, onlyUncat.total);
  assert.equal(uncAttention.href, "/transactions?uncategorised=1");

  // apply_rules with onlyUncategorised=true must NOT overwrite expense:Personal, but MUST update expense:Uncategorised & income:Other
  await call("create_rule", { pattern: "PERSONAL-GROOMING-KEEP", categoryId: "expense:Shopping" });
  await call("create_rule", { pattern: "MYSTERY-MERCHANT-UNCAT", categoryId: "expense:Dining" });
  await call("create_rule", { pattern: "MISC-CREDIT-OTHER", categoryId: "income:Freelance" });

  const applied = await call<any>("apply_rules", { onlyUncategorised: true });
  assert.equal(applied.scanned, 4);
  assert.equal(applied.changed, 2);

  const personalAfter = await call<any>("get_transaction", { id: personalExpense.id });
  assert.equal(personalAfter.categoryId, "expense:Personal");
  const uncatAfter = await call<any>("get_transaction", { id: uncatExpense.id });
  assert.equal(uncatAfter.categoryId, "expense:Dining");
  const otherAfter = await call<any>("get_transaction", { id: otherIncome.id });
  assert.equal(otherAfter.categoryId, "income:Freelance");

  // Remaining uncategorised count should now be 2 (uncatRefund + uncatSplit)
  const remaining = await call<any>("list_transactions", { uncategorised: true });
  assert.equal(remaining.total, 2);
  const overviewAfter = await call<any>("get_overview", { month: "2026-06" });
  assert.equal(overviewAfter.attention.find((a: any) => a.kind === "uncategorised")?.count, 2);
});
