import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";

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

test("subscriptions: auto-detection, live price-hike sync, charge recording, dismissal, and zombie alert", async () => {
  const { call } = harness("subs");
  const card = await call<any>("create_account", { type: "credit_card", name: "Millennia", openingBalanceMinor: 0, openingDate: "2026-01-01" });

  // Seed 3 monthly Netflix charges
  for (const d of ["2026-09-05", "2026-10-05", "2026-11-05"]) {
    await call("create_transaction", { transaction: { kind: "expense", accountId: card.id, amountMinor: 64_900, categoryId: "expense:Subscriptions", date: d, payee: "Netflix", note: "NETFLIX.COM" } });
  }
  // Seed 3 monthly Spotify charges (to dismiss)
  for (const d of ["2026-09-12", "2026-10-12", "2026-11-12"]) {
    await call("create_transaction", { transaction: { kind: "expense", accountId: card.id, amountMinor: 11_900, categoryId: "expense:Subscriptions", date: d, payee: "Spotify", note: "SPOTIFY" } });
  }

  let list = await call<any>("list_subscriptions", { asOf: "2026-11-20" });
  assert.equal(list.detected.length, 2);
  await call("dismiss_subscription_candidate", { merchantKey: "spotify" });
  list = await call<any>("list_subscriptions", { asOf: "2026-11-20" });
  assert.deepEqual(list.detected.map((c: any) => c.merchantKey), ["netflix"]);

  const sub = await call<any>("create_subscription", { name: "Netflix", accountId: card.id, amountMinor: 64_900, frequency: "monthly", nextBillingDate: "2026-12-05" });
  assert.equal(sub.status, "active");

  // Record a higher-priced charge (price hike)
  await call("record_subscription_charge", { id: sub.id, date: "2026-12-05", amountMinor: 79_900 });
  list = await call<any>("list_subscriptions", { asOf: "2026-12-10" });
  const tracked = list.items.find((i: any) => i.id === sub.id);
  assert.equal(tracked.health, "price_increased");
  assert.equal(tracked.priceDeltaMinor, 15_000);
  assert.equal(tracked.effectiveNextBillingDate, "2027-01-05");

  // Cancel and verify post-cancellation zombie charge
  await call("update_subscription", { id: sub.id, status: "cancelled" });
  await call("create_transaction", { transaction: { kind: "expense", accountId: card.id, amountMinor: 79_900, categoryId: "expense:Subscriptions", date: "2027-01-05", payee: "Netflix", note: "NETFLIX.COM" } });
  list = await call<any>("list_subscriptions", { asOf: "2027-01-10" });
  const cancelled = list.items.find((i: any) => i.id === sub.id);
  assert.equal(cancelled.health, "zombie");
  assert.ok(cancelled.zombieCharge);
});

test("reconciliation: diagnoses cross-account card payment, adjusts opening, posts non-P&L adjustment, and records checkpoints", async () => {
  const { call } = harness("reconcile");
  const bank = await call<any>("create_account", { type: "bank", name: "HDFC", openingBalanceMinor: 100_000, openingDate: "2026-01-01" });
  const card = await call<any>("create_account", { type: "credit_card", name: "Card", openingBalanceMinor: 20_000, openingDate: "2026-01-01" });
  const cash = await call<any>("create_account", { type: "cash", name: "Wallet" });
  await call("create_transaction", { transaction: { kind: "expense", accountId: cash.id, amountMinor: 3_000, date: "2026-11-10", note: "Snacks" } });

  // Diagnose: bank is 15k lower, card is 15k lower (missing card payment), cash is +2k with no opening balance
  const diag = await call<any>("diagnose_reconciliation", {
    asOf: "2026-12-01",
    balances: [
      { accountId: bank.id, actualBalanceMinor: 85_000 },
      { accountId: card.id, actualBalanceMinor: 5_000 },
      { accountId: cash.id, actualBalanceMinor: 2_000 },
    ],
  });
  assert.equal(diag.summary.discrepantCount, 3);
  assert.equal(diag.crossAccountSuggestions.length, 1);
  assert.equal(diag.crossAccountSuggestions[0].kind, "card_payment");
  assert.equal(diag.crossAccountSuggestions[0].amountMinor, 15_000);

  // Record the missing card payment
  await call("create_transaction", { transaction: { kind: "card_payment", fromAccountId: bank.id, toAccountId: card.id, amountMinor: 15_000, date: "2026-11-25" } });

  // Apply reconciliation: bank & card confirm matched, cash adjusts opening, and test a non-P&L adjustment on bank (say bank actually 84,500 -> -500 adj)
  const spendingBefore = await call<any>("get_spending_report", { from: "2026-12-01", to: "2026-12-31" });
  await call("apply_reconciliation", {
    asOf: "2026-12-01",
    items: [
      { accountId: card.id, actualBalanceMinor: 5_000, action: "confirm_matched" },
      { accountId: cash.id, actualBalanceMinor: 2_000, action: "adjust_opening" },
      { accountId: bank.id, actualBalanceMinor: 84_500, action: "post_adjustment", note: "Unexplained fee drift" },
    ],
  });

  const accts = await call<any>("list_accounts", { asOf: "2026-12-01" });
  assert.equal(accts.find((a: any) => a.id === bank.id).balanceMinor, 84_500);
  assert.equal(accts.find((a: any) => a.id === card.id).balanceMinor, 5_000);
  assert.equal(accts.find((a: any) => a.id === cash.id).balanceMinor, 2_000);

  // Non-P&L reconciliation adjustment must NOT distort December spending report
  const spendingAfter = await call<any>("get_spending_report", { from: "2026-12-01", to: "2026-12-31" });
  assert.equal(spendingAfter.expenseMinor, spendingBefore.expenseMinor);
  assert.equal(spendingAfter.incomeMinor, spendingBefore.incomeMinor);

  const checkpoints = await call<any>("list_reconciliations", {});
  assert.equal(checkpoints.items.length, 3);
  assert.equal(checkpoints.latestByAccount[bank.id].resolution, "adjustment_posted");
  assert.equal(checkpoints.latestByAccount[cash.id].resolution, "opening_adjusted");
  assert.equal(checkpoints.latestByAccount[card.id].resolution, "matched");
});
