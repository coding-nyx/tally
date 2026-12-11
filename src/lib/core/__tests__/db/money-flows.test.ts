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

test("money flows: investment split route, auto-detection, and period flow map", async () => {
  const { call } = harness("flows-inv");
  const hdfc = await call<any>("create_account", { type: "bank", name: "HDFC", openingBalanceMinor: 500_000, openingDate: "2026-01-01" });
  const icici = await call<any>("create_account", { type: "bank", name: "ICICI", openingBalanceMinor: 50_000, openingDate: "2026-01-01" });
  const zerodha = await call<any>("create_account", { type: "investment", name: "Zerodha", openingBalanceMinor: 0, openingDate: "2026-01-01" });
  const ppf = await call<any>("create_account", { type: "investment", name: "PPF", openingBalanceMinor: 0, openingDate: "2026-01-01" });

  const t1 = await call<any>("create_transaction", { transaction: { kind: "transfer", fromAccountId: hdfc.id, toAccountId: icici.id, amountMinor: 100_000, date: "2026-12-01", note: "Investment funding" } });
  const t2 = await call<any>("create_transaction", { transaction: { kind: "transfer", fromAccountId: icici.id, toAccountId: zerodha.id, amountMinor: 60_000, date: "2026-12-02", note: "Nifty 50" } });
  const t3 = await call<any>("create_transaction", { transaction: { kind: "transfer", fromAccountId: icici.id, toAccountId: ppf.id, amountMinor: 40_000, date: "2026-12-03", note: "PPF deposit" } });

  // Auto-detection suggests the 3-step investment split
  const before = await call<any>("list_money_flows", { asOf: "2026-12-10" });
  assert.equal(before.suggestions.length, 1);
  assert.equal(before.suggestions[0].kind, "investment_route");
  assert.equal(before.suggestions[0].links.length, 3);

  // Create the trail from the suggestion
  const trail = await call<any>("create_money_flow", {
    title: "Dec investment route",
    kind: "investment_route",
    links: [
      { eventId: t1.id, role: "source" },
      { eventId: t2.id, parentIndex: 0, role: "destination" },
      { eventId: t3.id, parentIndex: 0, role: "destination" },
    ],
  });
  assert.equal(trail.summary.sourceMinor, 100_000);
  assert.equal(trail.summary.destinationMinor, 100_000);
  assert.equal(trail.summary.remainingMinor, 0);
  assert.equal(trail.summary.settlementDirection, "settled");

  // Once linked, suggestion disappears
  const after = await call<any>("list_money_flows", { asOf: "2026-12-10" });
  assert.equal(after.suggestions.length, 0);

  // Period flow map routes internal transfer separately and investments to destination column
  const map = await call<any>("get_money_flow", { from: "2026-12-01", to: "2026-12-31" });
  assert.equal(map.totals.internalTransferMinor, 100_000);
  assert.equal(map.totals.investmentContributionMinor, 100_000);
  assert.equal(map.internalTransfers.length, 1);
  assert.equal(map.edges.length, 2);
});

test("money flows: Dad pass-through settlement, P&L exclusion without altering balances, allocation limits, update relinking, and reversal handling", async () => {
  const { call } = harness("flows-pt");
  const hdfc = await call<any>("create_account", { type: "bank", name: "HDFC", openingBalanceMinor: 200_000, openingDate: "2026-01-01" });

  // Regular income & expense alongside Dad pass-through
  await call("create_transaction", { transaction: { kind: "income", accountId: hdfc.id, amountMinor: 100_000, categoryId: "income:Pay", date: "2026-12-01", payee: "Employer" } });
  await call("create_transaction", { transaction: { kind: "expense", accountId: hdfc.id, amountMinor: 10_000, categoryId: "expense:Groceries", date: "2026-12-02", payee: "Zepto" } });

  const dadIn = await call<any>("create_transaction", { transaction: { kind: "income", accountId: hdfc.id, amountMinor: 50_000, categoryId: "income:Other", date: "2026-12-03", payee: "Dad", note: "Hold for Dad" } });
  const dadRet1 = await call<any>("create_transaction", { transaction: { kind: "expense", accountId: hdfc.id, amountMinor: 30_000, categoryId: "expense:Personal", date: "2026-12-05", payee: "Dad", note: "Returned part 1" } });
  const dadRet2 = await call<any>("create_transaction", { transaction: { kind: "expense", accountId: hdfc.id, amountMinor: 20_000, categoryId: "expense:Personal", date: "2026-12-08", payee: "Dad", note: "Returned part 2" } });

  // Create pass-through trail with partial return first
  let flow = await call<any>("create_money_flow", {
    title: "Dad transfer",
    kind: "pass_through",
    counterparty: "Dad",
    excludeFromPnl: true,
    links: [
      { eventId: dadIn.id, role: "source" },
      { eventId: dadRet1.id, parentIndex: 0, role: "return" },
    ],
  });
  assert.equal(flow.summary.remainingMinor, 20_000);
  assert.equal(flow.summary.settlementDirection, "to_return");

  // Add second return step
  const sourceLinkId = flow.links[0].id;
  flow = await call<any>("add_money_flow_link", {
    flowId: flow.id,
    eventId: dadRet2.id,
    parentLinkId: sourceLinkId,
    role: "return",
  });
  assert.equal(flow.summary.remainingMinor, 0);
  assert.equal(flow.summary.settlementDirection, "settled");

  // Account balance is unchanged by exclude_from_pnl: 200k + 100k - 10k + 50k - 30k - 20k = 290k
  const accounts = await call<any>("list_accounts", { asOf: "2026-12-31" });
  assert.equal(accounts.find((a: any) => a.id === hdfc.id).balanceMinor, 290_000);

  // Spending report excludes Dad's 50k income and 50k return expenses
  const report = await call<any>("get_spending_report", { from: "2026-12-01", to: "2026-12-31" });
  assert.equal(report.incomeMinor, 100_000);
  assert.equal(report.expenseMinor, 10_000);
  assert.equal(report.excludedPassThroughIncomeMinor, 50_000);
  assert.equal(report.excludedPassThroughExpenseMinor, 50_000);

  // Period flow map respects excludePassThrough: true vs false
  const mapExcl = await call<any>("get_money_flow", { from: "2026-12-01", to: "2026-12-31", excludePassThrough: true });
  assert.equal(mapExcl.totals.inflowMinor, 100_000);
  assert.equal(mapExcl.totals.outflowMinor, 10_000);
  const mapIncl = await call<any>("get_money_flow", { from: "2026-12-01", to: "2026-12-31", excludePassThrough: false });
  assert.equal(mapIncl.totals.inflowMinor, 150_000);
  assert.equal(mapIncl.totals.outflowMinor, 60_000);

  // Cross-trail over-allocation must be rejected (dadIn is already 100% allocated)
  await assert.rejects(
    () => call("create_money_flow", { title: "Duplicate claim", kind: "other", links: [{ eventId: dadIn.id, role: "source", allocatedMinor: 1_000 }] }),
    /unallocated/i,
  );

  // Partial allocation across two trails works up to the transaction amount
  const shared = await call<any>("create_transaction", { transaction: { kind: "expense", accountId: hdfc.id, amountMinor: 40_000, categoryId: "expense:Personal", date: "2026-12-09", payee: "Friend" } });
  const splitA = await call<any>("create_money_flow", { title: "Split A", kind: "reimbursement", links: [{ eventId: shared.id, role: "source", allocatedMinor: 25_000 }] });
  const splitB = await call<any>("create_money_flow", { title: "Split B", kind: "reimbursement", links: [{ eventId: shared.id, role: "source", allocatedMinor: 15_000 }] });
  assert.equal(splitA.summary.sourceMinor, 25_000);
  assert.equal(splitB.summary.sourceMinor, 15_000);
  // Adding 1 more minor unit fails
  await assert.rejects(
    () => call("create_money_flow", { title: "Split C", kind: "reimbursement", links: [{ eventId: shared.id, role: "source", allocatedMinor: 1 }] }),
    /unallocated/i,
  );

  // Foreign parentLinkId must be rejected
  const otherLinkId = splitA.links[0].id;
  const extraTx = await call<any>("create_transaction", { transaction: { kind: "income", accountId: hdfc.id, amountMinor: 5_000, categoryId: "income:Other", date: "2026-12-10", payee: "Friend" } });
  await assert.rejects(
    () => call("add_money_flow_link", { flowId: splitB.id, eventId: extraTx.id, parentLinkId: otherLinkId, role: "return" }),
    /same money flow/i,
  );

  // Editing a linked transaction (reversal+repost) automatically re-links the flow step and caps allocatedMinor
  const edited = await call<any>("update_transaction", { id: dadRet2.id, amountMinor: 15_000 });
  assert.notEqual(edited.id, dadRet2.id);
  const afterEdit = (await call<any>("list_money_flows", { includeSuggestions: false })).flows.find((f: any) => f.id === flow.id);
  assert.equal(afterEdit.summary.hasReversedLinks, false);
  assert.equal(afterEdit.summary.returnedMinor, 45_000);
  assert.equal(afterEdit.summary.remainingMinor, 5_000);
  assert.ok(afterEdit.links.some((l: any) => l.eventId === edited.id));

  // Deleting (reversing) a linked transaction flags hasReversedLinks and removes it from settled totals
  await call("delete_transaction", { id: edited.id });
  const afterDelete = (await call<any>("list_money_flows", { includeSuggestions: false })).flows.find((f: any) => f.id === flow.id);
  assert.equal(afterDelete.summary.hasReversedLinks, true);
  assert.equal(afterDelete.summary.returnedMinor, 30_000);
  assert.equal(afterDelete.summary.remainingMinor, 20_000);
});
