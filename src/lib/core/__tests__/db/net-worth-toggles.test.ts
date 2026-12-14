import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { shiftMonth, todayISO } from "../../dates.ts";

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

test("net worth settings default to loans off and card debt & investments on, toggle independently, and drive overview & history", async () => {
  const owner = `nw-toggles-${randomUUID()}`;
  const call = <T = any>(name: string, args: Record<string, unknown> = {}) => runOp(name, { currency: "INR", ...args }, { owner, actor: "test" }) as Promise<T>;

  const curMonth = todayISO().slice(0, 7);
  const prevMonth = shiftMonth(curMonth, -1);
  const openDate = `${prevMonth}-01`;

  await call("create_account", { type: "bank", name: "Savings", openingBalanceMinor: 200_000, openingDate: openDate });
  const inv = await call<any>("create_account", { type: "investment", name: "FD & Gold", openingBalanceMinor: 100_000, openingDate: openDate });
  await call("create_holding", { accountId: inv.id, type: "fixed_deposit", name: "HDFC FD", initial: { date: openDate, costMinor: 100_000, valueMinor: 150_000 } });
  await call("create_account", { type: "credit_card", name: "Card", openingBalanceMinor: 30_000, openingDate: openDate });
  await call("create_account", { type: "loan", name: "Home Loan", openingBalanceMinor: 500_000, openingDate: openDate });

  const initialSettings = await call<any>("get_settings");
  assert.deepEqual(initialSettings.netWorth, { includeLoans: false, includeCreditCards: true, includeInvestments: true });

  // Default: loans OFF, card debt ON, investments ON -> assets = 350,000, liabilities = 30,000, net = 320,000
  let ov = await call<any>("get_overview", { month: curMonth });
  assert.equal(ov.netWorth.includeLoans, false);
  assert.equal(ov.netWorth.includeCreditCards, true);
  assert.equal(ov.netWorth.includeInvestments, true);
  assert.equal(ov.netWorth.investmentsMinor, 150_000);
  assert.equal(ov.netWorth.assetsMinor, 350_000);
  assert.equal(ov.netWorth.cardsMinor, 30_000);
  assert.equal(ov.netWorth.loansMinor, 500_000);
  assert.equal(ov.netWorth.liabilitiesMinor, 30_000);
  assert.equal(ov.netWorth.netMinor, 320_000);
  assert.equal(ov.series.at(-1).netMinor, 320_000);
  assert.equal(ov.series.at(-2).netMinor, 320_000);
  assert.equal(ov.netWorth.changeMinor, 0);

  // Toggle investments OFF -> excludes FD & Gold from assets, net worth, and history series while preserving raw investmentsMinor
  const afterInvOff = await call<any>("update_settings", { netWorth: { includeInvestments: false } });
  assert.deepEqual(afterInvOff.netWorth, { includeLoans: false, includeCreditCards: true, includeInvestments: false });
  ov = await call<any>("get_overview", { month: curMonth });
  assert.equal(ov.netWorth.includeInvestments, false);
  assert.equal(ov.netWorth.investmentsMinor, 150_000);
  assert.equal(ov.netWorth.includedInvestmentsMinor, 0);
  assert.equal(ov.netWorth.assetsMinor, 200_000);
  assert.equal(ov.netWorth.netMinor, 170_000);
  assert.equal(ov.series.at(-1).assetsMinor, 200_000);
  assert.equal(ov.series.at(-1).investmentsMinor, 150_000);
  assert.equal(ov.series.at(-1).netMinor, 170_000);
  assert.equal(ov.series.at(-2).netMinor, 170_000);

  // Toggle card debt OFF while keeping loans OFF and investments OFF
  const afterCardOff = await call<any>("update_settings", { netWorth: { includeCreditCards: false } });
  assert.deepEqual(afterCardOff.netWorth, { includeLoans: false, includeCreditCards: false, includeInvestments: false });
  ov = await call<any>("get_overview", { month: curMonth });
  assert.equal(ov.netWorth.liabilitiesMinor, 0);
  assert.equal(ov.netWorth.netMinor, 200_000);
  assert.equal(ov.series.at(-1).netMinor, 200_000);
  assert.equal(ov.series.at(-2).liabilitiesMinor, 0);

  // Toggle loans ON while card debt & investments stay OFF
  const afterLoanOn = await call<any>("update_settings", { netWorth: { includeLoans: true } });
  assert.deepEqual(afterLoanOn.netWorth, { includeLoans: true, includeCreditCards: false, includeInvestments: false });
  ov = await call<any>("get_overview", { month: curMonth });
  assert.equal(ov.netWorth.liabilitiesMinor, 500_000);
  assert.equal(ov.netWorth.netMinor, -300_000);
  assert.equal(ov.series.at(-1).netMinor, -300_000);

  // Toggle card debt & investments ON while loans stays ON
  const afterAllOn = await call<any>("update_settings", { netWorth: { includeCreditCards: true, includeInvestments: true } });
  assert.deepEqual(afterAllOn.netWorth, { includeLoans: true, includeCreditCards: true, includeInvestments: true });
  ov = await call<any>("get_overview", { month: curMonth });
  assert.equal(ov.netWorth.assetsMinor, 350_000);
  assert.equal(ov.netWorth.liabilitiesMinor, 530_000);
  assert.equal(ov.netWorth.netMinor, -180_000);
  assert.equal(ov.series.at(-1).netMinor, -180_000);

  // Series respects overrides without mutating saved settings
  const seriesOverride = await call<any>("get_net_worth_series", { months: 3, includeLoans: false, includeCreditCards: false, includeInvestments: false });
  assert.equal(seriesOverride.at(-1).netMinor, 200_000);
  assert.deepEqual((await call<any>("get_settings")).netWorth, { includeLoans: true, includeCreditCards: true, includeInvestments: true });
});
