import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { shiftMonth, todayISO } from "../../dates.ts";

const testUrl = process.env.TEST_DATABASE_URL?.trim();
if (!testUrl) throw new Error("TEST_DATABASE_URL is required for database tests.");
const parsed = new URL(testUrl);
if (!new Set(["127.0.0.1", "localhost", "::1"]).has(parsed.hostname)) throw new Error("Database tests only run against a loopback PostgreSQL URL.");

// This marker must be provisioned outside the test process. Never let the suite create its own proof of disposability.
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
  const call = <T = any>(name: string, args: Record<string, unknown>) => runOp(name, { currency: "INR", ...args }, options) as Promise<T>;
  const account = (type: "bank" | "cash" | "loan", name: string, openingBalanceMinor = 0, openingDate = "2026-01-01") => call<any>("create_account", { type, name, openingBalanceMinor, openingDate });
  return { call, account };
}

const mapping = { dateColumn: 0, descriptionColumns: [1], referenceColumn: null, balanceColumn: null, dateOrder: "dmy", amount: { mode: "debit_credit", debitColumn: 2, creditColumn: 3 } };

test("exact EMI review enforces fee bounds, persisted components, and changed-balance rejection", async () => {
  const { call, account } = harness("loan-allocation");
  const bank = await account("bank", "Allocation bank", 2_000_000);
  const loan = await account("loan", "Allocation loan", 500_000);
  await call("set_loan_terms", { accountId: loan.id, principalMinor: 500_000, annualRateBps: 1200, tenureMonths: 12, emiMinor: 50_000, firstEmiDate: "2026-02-28" });
  const count = async () => (await call<any>("list_transactions", { kind: "loan_payment", limit: 100 })).total;

  assert.equal(await count(), 0);
  await assert.rejects(() => call("create_transaction", { transaction: { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, emiMinor: 10_000, feeMinor: 10_001, confirmedPrincipalMinor: 0, confirmedInterestMinor: 0, date: "2026-02-28" } }), /fees cannot exceed/i);
  await assert.rejects(() => call("create_transaction", { transaction: { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, emiMinor: 10_000, principalMinor: 10_000, confirmedPrincipalMinor: 10_000, confirmedInterestMinor: 0, date: "2026-02-28" } }), /either emiMinor or explicit/i);
  assert.equal(await count(), 0, "schema rejections must not persist anything");

  const feeOnly = await call<any>("create_transaction", { transaction: { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, emiMinor: 10_000, feeMinor: 10_000, confirmedPrincipalMinor: 0, confirmedInterestMinor: 0, date: "2026-02-28" } });
  assert.deepEqual(feeOnly.postings.map((p: any) => [p.component, p.accountId, p.amountMinor]), [["fee", null, 10_000], [null, bank.id, 10_000]]);

  const preview = await call<any>("preview_loan_payment", { accountId: loan.id, date: "2026-03-31", emiMinor: 50_000, feeMinor: 500 });
  const ordinary = await call<any>("create_transaction", { transaction: { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, date: "2026-03-31", emiMinor: 50_000, feeMinor: 500, confirmedPrincipalMinor: preview.principalMinor, confirmedInterestMinor: preview.interestMinor } });
  assert.deepEqual(ordinary.splits.map((s: any) => [s.component, s.amountMinor]), [["principal", preview.principalMinor], ["interest", preview.interestMinor], ["fee", 500]]);

  const stale = await call<any>("preview_loan_payment", { accountId: loan.id, date: "2026-05-31", emiMinor: 50_000, feeMinor: 0 });
  await call("create_transaction", { transaction: { kind: "transfer", fromAccountId: bank.id, toAccountId: loan.id, amountMinor: 100_000, date: "2026-05-01" } });
  const before = await call<any>("list_accounts", {});
  const beforeCount = await count();
  await assert.rejects(() => call("create_transaction", { transaction: { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, date: "2026-05-31", emiMinor: 50_000, confirmedPrincipalMinor: stale.principalMinor, confirmedInterestMinor: stale.interestMinor } }), /balance or terms changed/i);
  assert.equal(await count(), beforeCount);
  assert.deepEqual((await call<any>("list_accounts", {})).map((a: any) => [a.id, a.balanceMinor]), before.map((a: any) => [a.id, a.balanceMinor]));
});

test("an assistant cannot post an estimated loan allocation without human confirmation", async () => {
  const owner = `loan-ai-${randomUUID()}`;
  const options = { owner, actor: "test" };
  const call = <T = any>(name: string, args: Record<string, unknown>) => runOp(name, { currency: "INR", ...args }, options) as Promise<T>;
  const bank = await call("create_account", { type: "bank", name: "AI bank", openingBalanceMinor: 1_000_000, openingDate: "2026-01-01" });
  const loan = await call("create_account", { type: "loan", name: "AI loan", openingBalanceMinor: 500_000, openingDate: "2026-01-01" });
  await call("set_loan_terms", { accountId: loan.id, principalMinor: 500_000, annualRateBps: 1200, tenureMonths: 12, emiMinor: 50_000, firstEmiDate: "2026-02-28" });
  const preview = await call("preview_loan_payment", { accountId: loan.id, date: "2026-03-31", emiMinor: 50_000, feeMinor: 0 });
  const args = { currency: "INR", transaction: { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, date: "2026-03-31", emiMinor: 50_000, confirmedPrincipalMinor: preview.principalMinor, confirmedInterestMinor: preview.interestMinor } };
  await assert.rejects(() => runOp("create_transaction", args, { owner, actor: "ai" }), /manual|human|confirm/i);
});

test("concurrent postings cannot both use the same reviewed allocation", async () => {
  const { call, account } = harness("concurrent-loan");
  const bank = await account("bank", "Concurrent bank", 1_000_000);
  const loan = await account("loan", "Concurrent loan", 500_000);
  await call("set_loan_terms", { accountId: loan.id, principalMinor: 500_000, annualRateBps: 1200, tenureMonths: 12, emiMinor: 50_000, firstEmiDate: "2026-02-28" });
  const preview = await call<any>("preview_loan_payment", { accountId: loan.id, date: "2026-03-31", emiMinor: 50_000, feeMinor: 0 });
  const transaction = { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, date: "2026-03-31", emiMinor: 50_000, confirmedPrincipalMinor: preview.principalMinor, confirmedInterestMinor: preview.interestMinor };
  const results = await Promise.allSettled([call("create_transaction", { transaction }), call("create_transaction", { transaction })]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, "the second stale preview must fail");
});

test("interest-only payments retain loan association through edit, filter, and reversal", async () => {
  const { call, account } = harness("interest-only");
  const bank = await account("bank", "Interest bank", 1_000_000);
  const loan = await account("loan", "Interest loan", 500_000);
  await call("set_loan_terms", { accountId: loan.id, principalMinor: 500_000, annualRateBps: 1200, tenureMonths: 12, emiMinor: 50_000, firstEmiDate: "2026-02-28" });
  const created = await call<any>("create_transaction", { transaction: { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, interestMinor: 900, date: "2026-03-31" } });
  assert.equal(created.loanAccountId, loan.id);
  assert.equal((await call<any>("list_transactions", { accountId: loan.id })).items[0].id, created.id);
  const edited = await call<any>("update_transaction", { id: created.id, interestMinor: 1_100 });
  assert.equal(edited.loanAccountId, loan.id);
  assert.equal((await call<any>("get_loan_schedule", { accountId: loan.id })).status.paidInterestMinor, 1_100);
  const reversal = await call<any>("delete_transaction", { id: edited.id });
  assert.equal(reversal.loanAccountId, loan.id);
  assert.equal((await call<any>("list_transactions", { accountId: loan.id })).items.some((t: any) => t.id === edited.id), false);
  assert.equal((await call<any>("list_transactions", { accountId: loan.id, includeReversed: true })).items.some((t: any) => t.id === edited.id), true);
  assert.equal((await call<any>("get_loan_schedule", { accountId: loan.id })).status.paidInterestMinor, 0);
});

test("an EMI edit accepts a preview of the replacement allocation", async () => {
  const { call, account } = harness("loan-edit-preview");
  const bank = await account("bank", "Edit preview bank", 1_000_000);
  const loan = await account("loan", "Edit preview loan", 500_000);
  await call("set_loan_terms", { accountId: loan.id, principalMinor: 500_000, annualRateBps: 1200, tenureMonths: 12, emiMinor: 50_000, firstEmiDate: "2026-02-28" });
  const tx = await call<any>("create_transaction", { transaction: { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, principalMinor: 45_000, interestMinor: 5_000, date: "2026-03-31" } });
  const preview = await call<any>("preview_loan_payment", { accountId: loan.id, date: "2026-03-31", emiMinor: 60_000, feeMinor: 0, replacesEventId: tx.id });
  const updated = await call<any>("update_transaction", { id: tx.id, date: "2026-03-31", emiMinor: 60_000, confirmedPrincipalMinor: preview.principalMinor, confirmedInterestMinor: preview.interestMinor });
  assert.equal(updated.amountMinor, 60_000);
});

test("excluding an uncertain loan row cannot erase its review requirement", async () => {
  const { call, account } = harness("loan-exclusion");
  const bank = await account("bank", "Review bank", 1_000_000);
  await account("loan", "Home Loan", 500_000);
  const imp = await call<any>("create_import", { accountId: bank.id, text: "Date,Description,Debit,Credit\n28/02/2026,Home Loan EMI NACH,1000,", mapping });
  const row = (await call<any>("get_import", { importId: imp.id, includeRows: true })).rows[0];
  assert.equal(row.status, "error");
  await call("decide_import_rows", { importId: imp.id, decisions: [{ id: row.id, status: "excluded" }] });
  await assert.rejects(() => call("decide_import_rows", { importId: imp.id, decisions: [{ id: row.id, status: "new", kind: "expense" }] }), /loan|review/i);
});

test("loan imports remain unresolved until excluded or exactly matched, and commit is atomic", async () => {
  const { call, account } = harness("loan-import");
  const bank = await account("bank", "Import bank", 1_000_000);
  const loan = await account("loan", "Home Loan", 500_000);

  const unresolved = await call<any>("create_import", { accountId: bank.id, text: "Date,Description,Debit,Credit\n28/02/2026,Home Loan EMI NACH,1000,\n31/03/2026,Home Loan EMI NACH,1000,", mapping });
  let detail = await call<any>("get_import", { importId: unresolved.id, includeRows: true });
  assert.deepEqual(detail.rows.map((r: any) => r.status), ["error", "error"]);
  await assert.rejects(() => call("commit_import", { importId: unresolved.id }), /resolve every row/i);
  await assert.rejects(() => call("decide_import_rows", { importId: unresolved.id, decisions: [{ id: detail.rows[0].id, status: "new", kind: "expense" }] }), /cannot be reclassified/i);
  await assert.rejects(() => call("decide_similar_rows", { importId: unresolved.id, rowId: detail.rows[0].id, status: "new", kind: "expense" }), /cannot be reclassified/i);
  await call("decide_import_rows", { importId: unresolved.id, decisions: detail.rows.map((r: any) => ({ id: r.id, status: "excluded" })) });
  assert.equal((await call<any>("commit_import", { importId: unresolved.id })).skipped, 2);

  const manual = await call<any>("create_transaction", { transaction: { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, principalMinor: 90_000, interestMinor: 10_000, date: "2026-04-30", note: "Home Loan EMI NACH" } });
  const matched = await call<any>("create_import", { accountId: bank.id, text: "Date,Description,Debit,Credit\n30/04/2026,Home Loan EMI NACH,1000,", mapping });
  detail = await call<any>("get_import", { importId: matched.id, includeRows: true });
  assert.equal(detail.rows[0].status, "matched");
  assert.equal(detail.rows[0].matchEventId, manual.id);
  assert.equal((await call<any>("commit_import", { importId: matched.id })).linked, 1);

  const staleManual = await call<any>("create_transaction", { transaction: { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, principalMinor: 45_000, interestMinor: 5_000, date: "2026-05-15", note: "Home Loan EMI NACH" } });
  const staleMatch = await call<any>("create_import", { accountId: bank.id, text: "Date,Description,Debit,Credit\n15/05/2026,Home Loan EMI NACH,500,", mapping });
  assert.equal((await call<any>("get_import", { importId: staleMatch.id, includeRows: true })).rows[0].status, "matched");
  await call("delete_transaction", { id: staleManual.id });
  await assert.rejects(() => call("commit_import", { importId: staleMatch.id }), (error: any) => {
    assert.match(error.details?.errors?.[0]?.message ?? "", /edited, reversed, or no longer exactly matches/i);
    return true;
  });
  assert.equal((await call<any>("get_import", { importId: staleMatch.id, includeRows: true })).rows[0].status, "matched");

  const loanStatement = await call<any>("create_import", { accountId: loan.id, text: "Date,Description,Debit,Credit\n31/05/2026,Principal update,100,", mapping });
  const loanDetail = await call<any>("get_import", { importId: loanStatement.id, includeRows: true });
  assert.equal(loanDetail.rows[0].status, "error");
  await assert.rejects(() => call("decide_import_rows", { importId: loanStatement.id, decisions: [{ id: loanDetail.rows[0].id, status: "new", kind: "expense" }] }), /cannot be reclassified/i);

  const atomic = await call<any>("create_import", { accountId: bank.id, text: "Date,Description,Debit,Credit\n01/06/2026,Groceries,100,\n02/06/2026,Loan credit,,1000", mapping });
  detail = await call<any>("get_import", { importId: atomic.id, includeRows: true });
  await call("decide_import_rows", { importId: atomic.id, decisions: [{ id: detail.rows[1].id, status: "new", kind: "loan_payment", counterAccountId: loan.id }] });
  const balancesBefore = (await call<any>("list_accounts", {})).map((a: any) => [a.id, a.balanceMinor]);
  const txBefore = (await call<any>("list_transactions", { limit: 100 })).total;
  await assert.rejects(() => call("commit_import", { importId: atomic.id }), (error: any) => {
    assert.match(error.details?.errors?.[0]?.message ?? "", /bank inflow cannot be posted as a loan-payment outflow/i);
    return true;
  });
  assert.deepEqual((await call<any>("list_accounts", {})).map((a: any) => [a.id, a.balanceMinor]), balancesBefore);
  assert.equal((await call<any>("list_transactions", { limit: 100 })).total, txBefore);
  assert.deepEqual((await call<any>("get_import", { importId: atomic.id, includeRows: true })).rows.map((r: any) => r.status), ["new", "new"]);
});

test("recurring and loan schedules preserve original due-day anchors", async () => {
  const { call, account } = harness("anchors");
  const bank = await account("bank", "Anchor bank", 1_000_000);
  for (const [first, expected] of [
    ["2026-01-28", ["2026-02-28", "2026-03-28"]],
    ["2026-01-29", ["2026-02-28", "2026-03-29"]],
    ["2026-01-30", ["2026-02-28", "2026-03-30"]],
    ["2026-01-31", ["2026-02-28", "2026-03-31"]],
    ["2028-01-28", ["2028-02-28", "2028-03-28"]],
    ["2028-01-29", ["2028-02-29", "2028-03-29"]],
    ["2028-01-30", ["2028-02-29", "2028-03-30"]],
    ["2028-01-31", ["2028-02-29", "2028-03-31"]],
  ] as const) {
    const recurring = await call<any>("create_recurring", { name: `Due ${first}`, template: { kind: "expense", accountId: bank.id, amountMinor: 100, date: first }, frequency: "monthly", nextDate: first });
    const one = await call<any>("post_recurring", { id: recurring.id, skip: true });
    const two = await call<any>("post_recurring", { id: recurring.id, skip: true });
    assert.deepEqual([one.nextDate, two.nextDate], expected);
    const loan = await account("loan", `Loan ${first}`, 100_000, first);
    await call("set_loan_terms", { accountId: loan.id, principalMinor: 100_000, annualRateBps: 0, tenureMonths: 12, emiMinor: 10_000, firstEmiDate: first });
    const year = first.slice(0, 4);
    assert.equal((await call<any>("get_loan_schedule", { accountId: loan.id, asOf: `${year}-02-15` })).status.nextEmiDate, expected[0]);
    assert.equal((await call<any>("get_loan_schedule", { accountId: loan.id, asOf: `${year}-03-01` })).status.nextEmiDate, expected[1]);
  }
});

test("template edits preserve the existing month-end anchor", async () => {
  const { call, account } = harness("anchor-edit");
  const bank = await account("bank", "Anchor edit bank", 1_000_000);
  const recurring = await call<any>("create_recurring", { name: "Anchor edit", template: { kind: "expense", accountId: bank.id, amountMinor: 100, date: "2026-01-31" }, frequency: "monthly", nextDate: "2026-01-31" });
  await call("post_recurring", { id: recurring.id, skip: true });
  await call("update_recurring", { id: recurring.id, template: { kind: "expense", accountId: bank.id, amountMinor: 200, date: "2026-02-28" } });
  assert.equal((await call<any>("post_recurring", { id: recurring.id, skip: true })).nextDate, "2026-03-31");
});

test("historical loan schedules use the as-of balance", async () => {
  const { call, account } = harness("historical-loan");
  const bank = await account("bank", "Historical bank", 1_000_000);
  const loan = await account("loan", "Historical loan", 100_000);
  await call("set_loan_terms", { accountId: loan.id, principalMinor: 100_000, annualRateBps: 0, tenureMonths: 10, emiMinor: 10_000, firstEmiDate: "2026-02-28" });
  await call("create_transaction", { transaction: { kind: "transfer", fromAccountId: bank.id, toAccountId: loan.id, amountMinor: 100_000, date: "2026-10-31" } });
  const result = await call<any>("get_loan_schedule", { accountId: loan.id, asOf: "2026-03-01" });
  assert.equal(result.status.outstandingMinor, 100_000);
  assert.ok(result.remainingSchedule.length > 0);
});

test("DB-backed cash projection counts an EMI fee once and capped schedule claims no payoff", async () => {
  const { call, account } = harness("projection");
  const bank = await account("bank", "Projection bank", 1_000_000, todayISO());
  const loan = await account("loan", "Projection loan", 500_000, todayISO());
  const nextMonth = `${shiftMonth(todayISO().slice(0, 7), 1)}-15`;
  await call("set_loan_terms", { accountId: loan.id, principalMinor: 500_000, annualRateBps: 1200, tenureMonths: 12, emiMinor: 10_000, firstEmiDate: nextMonth });
  const preview = await call<any>("preview_loan_payment", { accountId: loan.id, date: nextMonth, emiMinor: 10_000, feeMinor: 500 });
  await call("create_recurring", { name: "Projected EMI", template: { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, date: nextMonth, emiMinor: 10_000, feeMinor: 500, confirmedPrincipalMinor: preview.principalMinor, confirmedInterestMinor: preview.interestMinor }, frequency: "monthly", nextDate: nextMonth });
  assert.equal((await call<any>("get_account", { accountId: bank.id, months: 2 })).projection.meta.monthlyNetScheduledMinor, -10_000);

  const slow = await account("loan", "Slow payoff", 100_000_000, todayISO());
  await call("set_loan_terms", { accountId: slow.id, principalMinor: 100_000_000, annualRateBps: 100, tenureMonths: 600, emiMinor: 90_000, firstEmiDate: nextMonth });
  const schedule = await call<any>("get_loan_schedule", { accountId: slow.id, asOf: todayISO() });
  assert.equal(schedule.status.underwater, false);
  assert.equal(schedule.status.projectedPayoffDate, null);
  assert.equal(schedule.status.remainingEmis, null);
  assert.equal(schedule.remainingSchedule.length, 1200);
  assert.ok(schedule.remainingSchedule.at(-1).closingMinor > 0);
});

test("EMI replacement preview enforces owner scoping, skips reversed entries, and exposes import match candidates", async () => {
  const { call, account } = harness("edge-checks");
  const bank = await account("bank", "Edge bank", 2_000_000);
  const loan = await account("loan", "Edge loan", 500_000);
  await call("set_loan_terms", { accountId: loan.id, principalMinor: 500_000, annualRateBps: 1200, tenureMonths: 12, emiMinor: 50_000, firstEmiDate: "2026-02-28" });
  const tx = await call<any>("create_transaction", { transaction: { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, principalMinor: 45_000, interestMinor: 5_000, date: "2026-04-30" } });

  const other = harness("other-owner");
  const otherLoan = await other.account("loan", "Other loan", 500_000);
  await other.call("set_loan_terms", { accountId: otherLoan.id, principalMinor: 500_000, annualRateBps: 1200, tenureMonths: 12, emiMinor: 50_000, firstEmiDate: "2026-02-28" });
  await assert.rejects(() => other.call("preview_loan_payment", { accountId: otherLoan.id, date: "2026-04-30", emiMinor: 50_000, replacesEventId: tx.id }), /not found/i);

  // Moving EMI date earlier than existing payment still computes against pre-existing balance (500,000)
  const earlierPreview = await call<any>("preview_loan_payment", { accountId: loan.id, date: "2026-03-31", emiMinor: 60_000, feeMinor: 0, replacesEventId: tx.id });
  assert.equal(earlierPreview.interestMinor, 5_000);
  const editedEarlier = await call<any>("update_transaction", { id: tx.id, date: "2026-03-31", emiMinor: 60_000, confirmedPrincipalMinor: earlierPreview.principalMinor, confirmedInterestMinor: earlierPreview.interestMinor });
  assert.equal(editedEarlier.date, "2026-03-31");

  // Import created first, then manual payment recorded: UI candidate list finds exact-date loan_payment only, and non-same-date is not auto-matched.
  const imp = await call<any>("create_import", { accountId: bank.id, text: "Date,Description,Debit,Credit\n15/06/2026,Home Loan EMI NACH,500,\n17/06/2026,Home Loan EMI NACH,500,", mapping });
  let detail = await call<any>("get_import", { importId: imp.id, includeRows: true });
  assert.deepEqual(detail.rows.map((r: any) => r.status), ["error", "error"]);
  await call("create_transaction", { transaction: { kind: "expense", accountId: bank.id, amountMinor: 50_000, date: "2026-06-15", note: "Noise expense" } });
  const manual = await call<any>("create_transaction", { transaction: { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, principalMinor: 45_000, interestMinor: 5_000, date: "2026-06-15", note: "Manual EMI" } });
  detail = await call<any>("get_import", { importId: imp.id, includeRows: true });
  assert.deepEqual(detail.matchCandidates[detail.rows[0].id], [manual.id]);
  assert.equal(detail.matchCandidates[detail.rows[1].id], undefined, "different date cannot appear as a valid match candidate");
  await call("decide_import_rows", { importId: imp.id, decisions: [{ id: detail.rows[0].id, status: "matched", matchEventId: manual.id }, { id: detail.rows[1].id, status: "excluded" }] });
  const committed = await call<any>("commit_import", { importId: imp.id });
  assert.equal(committed.linked, 1);
  assert.equal(committed.skipped, 1);
});

test("import loan_borrowing posts balanced disbursal, NACH bank prefix avoids false loan lock, and matches enforce 1-to-1", async () => {
  const { call, account } = harness("import-hardening");
  const bank = await account("bank", "HDFC Bank", 1_000_000);
  const loan = await account("loan", "HDFC Home Loan", 500_000);
  await call("set_loan_terms", { accountId: loan.id, principalMinor: 500_000, annualRateBps: 1200, tenureMonths: 12, emiMinor: 50_000, firstEmiDate: "2026-02-28" });

  // 1. Bank inflow marked loan_borrowing commits as loan_borrowing (increases loan liability, not income)
  const disbImp = await call<any>("create_import", { accountId: bank.id, text: "Date,Description,Debit,Credit\n01/07/2026,HDFC Mutual Fund NACH,500,\n02/07/2026,Loan Disbursal Credit,,2000", mapping });
  let detail = await call<any>("get_import", { importId: disbImp.id, includeRows: true });
  assert.equal(detail.rows[0].status, "new", "non-loan HDFC NACH mandate must not be locked as loan_payment");
  assert.equal(detail.rows[1].status, "new");
  await call("decide_import_rows", { importId: disbImp.id, decisions: [{ id: detail.rows[1].id, status: "new", kind: "loan_borrowing", counterAccountId: loan.id }] });
  const disbCommit = await call<any>("commit_import", { importId: disbImp.id });
  assert.equal(disbCommit.posted, 2);
  const acctsAfter = await call<any>("list_accounts", {});
  assert.equal(acctsAfter.find((a: any) => a.id === loan.id).balanceMinor, 700_000, "loan disbursal must increase loan liability");

  // 2. Fee-bearing EMI edited via update_transaction omitting feeMinor cleanly resets fee to 0 without validation conflict
  const withFee = await call<any>("create_transaction", { transaction: { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, principalMinor: 42_500, interestMinor: 7_000, feeMinor: 500, date: "2026-08-31" } });
  const prevNoFee = await call<any>("preview_loan_payment", { accountId: loan.id, date: "2026-08-31", emiMinor: 50_000, replacesEventId: withFee.id });
  const editedNoFee = await call<any>("update_transaction", { id: withFee.id, date: "2026-08-31", emiMinor: 50_000, confirmedPrincipalMinor: prevNoFee.principalMinor, confirmedInterestMinor: prevNoFee.interestMinor });
  assert.equal(editedNoFee.splits.some((s: any) => s.component === "fee"), false);

  // 3. 1-to-1 match enforcement: two identical-amount same-day rows cannot both match the same ledger event
  const singleTx = await call<any>("create_transaction", { transaction: { kind: "loan_payment", fromAccountId: bank.id, loanAccountId: loan.id, principalMinor: 40_000, interestMinor: 10_000, date: "2026-09-15", note: "HDFC Home Loan EMI" } });
  const dupImp = await call<any>("create_import", { accountId: bank.id, text: "Date,Description,Debit,Credit\n15/09/2026,HDFC Home Loan EMI,500,\n15/09/2026,HDFC Home Loan EMI,500,", mapping });
  detail = await call<any>("get_import", { importId: dupImp.id, includeRows: true });
  assert.equal(detail.rows[0].status, "matched");
  assert.equal(detail.rows[0].matchEventId, singleTx.id);
  assert.equal(detail.rows[1].status, "error");
  assert.equal(detail.matchCandidates[detail.rows[1].id], undefined, "already-claimed event must not appear as candidate for second row");
  await assert.rejects(
    () => call("decide_import_rows", { importId: dupImp.id, decisions: [{ id: detail.rows[1].id, status: "matched", matchEventId: singleTx.id }] }),
    /already matched/i,
  );
});
