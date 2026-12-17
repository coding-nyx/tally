import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDate, parseAmount, inferDateOrder, looksLikeAmount } from "../import/values.ts";
import { tableFromText, sniffDelimiter } from "../import/csv.ts";
import { suggestMapping, detectProfile } from "../import/detect.ts";
import { buildRows, fingerprint, inferPeriod } from "../import/rows.ts";
import { tableFromPdfRuns } from "../import/pdf.ts";
import { estimateTax, compareRegimes } from "../tax.ts";
import { emiFor, amortisation, splitEmi, remainingSchedule, simulatePrepayment, aggregateScheduleBars } from "../loans.ts";
import { buildLoanProjection, buildCashProjection, expandRecurringFlows, buildInvestmentProjection, buildCardProjection, recurringTemplateAmountMinor } from "../projections.ts";
import { detectSubscriptionCandidates, evaluateSubscriptionCycle, monthlyEquivalentMinor, annualEquivalentMinor } from "../subscriptions.ts";
import { diagnoseDiscrepancies, cashEffectForAccount } from "../reconciliation.ts";
import { evaluateMoneyFlow, buildMoneyFlowGraph, detectFlowSuggestions, type FlowEventSnapshot, type ResolvedFlowLink } from "../flows.ts";
import { merchantKey, merchantTokens, tokenSimilarity } from "../text.ts";
import { formatMoney, parseMoneyInput } from "../money.ts";
import { addMonths, financialYear, financialYearRange, monthEnd } from "../dates.ts";
import { ops } from "../ops.ts";
import { UNCATEGORISED_CATEGORY_IDS, UNCATEGORISED_EXPENSE, OTHER_INCOME } from "../defaults.ts";
import { countUncategorised, listTransactions } from "../ledger.server.ts";
import { buildAccountProjection, recurringDeltaForAccount } from "../projections.server.ts";
import { advance } from "../recurring.server.ts";
import { netWorthOf } from "../reports.server.ts";
import { financialYearOptions, perspectiveSignedAmount } from "../ledger-sign.ts";
import { formatTransactionsCsv, parseExportCsvFilter } from "../http.server.ts";

test("dates: common Indian bank formats", () => {
  assert.equal(parseDate("01/04/2026", "dmy"), "2026-04-01");
  assert.equal(parseDate("01/04/26", "dmy"), "2026-04-01");
  assert.equal(parseDate("13/04/2026"), "2026-04-13");
  assert.equal(parseDate("04/13/2026"), "2026-04-13");
  assert.equal(parseDate("05-Apr-2026"), "2026-04-05");
  assert.equal(parseDate("5 Apr 2026"), "2026-04-05");
  assert.equal(parseDate("Apr 5, 2026"), "2026-04-05");
  assert.equal(parseDate("2026-04-05 13:22:10"), "2026-04-05");
  assert.equal(parseDate("05.04.2026"), "2026-04-05");
  assert.equal(parseDate("31/02/2026"), null);
  assert.equal(parseDate("garbage"), null);
  assert.equal(inferDateOrder(["01/02/2026", "15/02/2026"]), "dmy");
  assert.equal(inferDateOrder(["01/02/2026", "02/15/2026"]), "mdy");
});
test("amounts: lakh grouping, symbols, Dr/Cr, parentheses", () => {
  assert.deepEqual(parseAmount("1,23,456.78"), { minor: 12345678, sign: 1, indicator: null });
  assert.deepEqual(parseAmount("₹ 1,234"), { minor: 123400, sign: 1, indicator: null });
  assert.deepEqual(parseAmount("Rs.500 Cr"), { minor: 50000, sign: 1, indicator: "cr" });
  assert.deepEqual(parseAmount("250.00 Dr"), { minor: 25000, sign: 1, indicator: "dr" });
  assert.deepEqual(parseAmount("(200.00)"), { minor: 20000, sign: -1, indicator: null });
  assert.deepEqual(parseAmount("-45.5"), { minor: 4550, sign: -1, indicator: null });
  assert.equal(parseAmount("-"), null);
  assert.equal(parseAmount("12/03/2026"), null);
  assert.equal(looksLikeAmount("12/03/2026"), false);
  assert.equal(looksLikeAmount("1,250.00"), true);
});
test("csv: preamble, footer, delimiter, header detection", () => {
  const text = "HDFC BANK\nAccount No : XXXX1234\nStatement for Apr 2026\n\nDate,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance\n01/04/26,UPI-ZEPTO-12345,0000123,01/04/26,450.00,,49550.00\n02/04/26,NEFT CR-ZOHO CORP-SALARY,N0001,02/04/26,,150000.00,199550.00\n\nStatement Summary\nOpening Balance,50000.00\n";
  const t = tableFromText(text);
  assert.equal(t.headers[0], "Date");
  assert.equal(t.rows.length, 2);
  assert.equal(t.preamble.length, 3);
  assert.equal(detectProfile(t.headers)?.id, "hdfc");
  const m = suggestMapping(t.headers, t.rows, "bank")!;
  assert.equal(m.dateColumn, 0);
  assert.deepEqual(m.amount, { mode: "debit_credit", debitColumn: 4, creditColumn: 5 });
  assert.equal(m.balanceColumn, 6);
  assert.equal(m.dateOrder, "dmy");
  const rows = buildRows(t, m, false);
  assert.equal(rows[0].movementMinor, -45000);
  assert.equal(rows[1].movementMinor, 15000000);
  const period = inferPeriod(rows);
  assert.equal(period.openingMinor, 5000000);
  assert.equal(period.closingMinor, 19955000);
  assert.equal(sniffDelimiter("a;b;c\n1;2;3\n"), ";");
  assert.equal(sniffDelimiter("a\tb\tc\n1\t2\t3\n"), "\t");
});
test("csv: Kotak-style Dr/Cr indicator and card signed amounts", () => {
  const kotak = tableFromText("Date,Transaction Details,Chq/Ref No,Amount,Dr/Cr,Balance\n05-04-2026,UPI/SWIGGY/1234,UPI1,320.00,DR,10000.00\n06-04-2026,INTEREST CREDIT,INT1,12.50,CR,10012.50\n");
  const m = suggestMapping(kotak.headers, kotak.rows, "bank")!;
  assert.equal(m.amount.mode, "indicator");
  const rows = buildRows(kotak, m, false);
  assert.equal(rows[0].movementMinor, -32000);
  assert.equal(rows[1].movementMinor, 1250);
  const card = tableFromText("Date,Description,Amount\n05/04/2026,AMAZON PAY INDIA,1,299.00\n10/04/2026,PAYMENT RECEIVED THANK YOU,-5,000.00\n");
  const cm = suggestMapping(card.headers, card.rows, "credit_card")!;
  assert.equal(cm.amount.mode, "signed");
  const crow = buildRows(card, cm, true);
  assert.equal(crow[0].movementMinor, 129900); // debt up
  assert.equal(crow[1].movementMinor, -500000); // payment reduces debt
});
test("fingerprint stable across files, sensitive to amount", () => {
  const a = fingerprint("acc", "2026-04-01", -45000, "UPI-ZEPTO-12345", "0000123");
  const b = fingerprint("acc", "2026-04-01", -45000, "UPI-ZEPTO-12345", "0000123");
  const c = fingerprint("acc", "2026-04-01", -45100, "UPI-ZEPTO-12345", "0000123");
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(fingerprint("acc", "2026-04-01", -45000, "UPI/ZEPTO/9988", null), fingerprint("acc", "2026-04-01", -45000, "UPI/ZEPTO/7766", null));
});
test("pdf: right-aligned amounts land in their columns; repeated headers skipped", () => {
  const runs = [
    { page: 1, x: 20, y: 700, width: 30, text: "Date" }, { page: 1, x: 80, y: 700, width: 60, text: "Narration" }, { page: 1, x: 300, y: 700, width: 60, text: "Withdrawal" }, { page: 1, x: 400, y: 700, width: 50, text: "Deposit" }, { page: 1, x: 500, y: 700, width: 50, text: "Balance" },
    { page: 1, x: 20, y: 680, width: 50, text: "01/04/2026" }, { page: 1, x: 80, y: 680, width: 120, text: "UPI ZEPTO ORDER" }, { page: 1, x: 318, y: 680, width: 42, text: "1,250.00" }, { page: 1, x: 505, y: 680, width: 45, text: "48,750.00" },
    { page: 2, x: 20, y: 700, width: 30, text: "Date" }, { page: 2, x: 80, y: 700, width: 60, text: "Narration" }, { page: 2, x: 300, y: 700, width: 60, text: "Withdrawal" }, { page: 2, x: 400, y: 700, width: 50, text: "Deposit" }, { page: 2, x: 500, y: 700, width: 50, text: "Balance" },
    { page: 2, x: 20, y: 680, width: 50, text: "02/04/2026" }, { page: 2, x: 80, y: 680, width: 120, text: "SALARY ZOHO" }, { page: 2, x: 395, y: 680, width: 55, text: "1,50,000.00" }, { page: 2, x: 495, y: 680, width: 55, text: "1,98,750.00" },
  ];
  const t = tableFromPdfRuns(runs);
  assert.deepEqual(t.headers, ["Date", "Narration", "Withdrawal", "Deposit", "Balance"]);
  assert.equal(t.rows.length, 2);
  assert.equal(t.rows[0][2], "1,250.00");
  assert.equal(t.rows[0][1], "UPI ZEPTO ORDER");
  assert.equal(t.rows[1][3], "1,50,000.00");
});
test("tax: new regime 2025-26 rebate and slabs", () => {
  const low = estimateTax({ fy: "2025-26", grossSalaryMinor: 1200000 * 100 }, "new");
  assert.equal(low.totalTaxMinor, 0);
  const mid = estimateTax({ fy: "2025-26", grossSalaryMinor: 2400000 * 100 }, "new");
  assert.equal(mid.totalTaxMinor, 292500 * 100);
  const cmp = compareRegimes({ fy: "2025-26", grossSalaryMinor: 1500000 * 100, deductionsOldRegimeMinor: 150000 * 100 });
  assert.equal(cmp.recommended, "new");
  assert.ok(cmp.old.totalTaxMinor > cmp.new.totalTaxMinor);
});
test("loans: emi and schedule", () => {
  const emi = emiFor(50000000, 900, 36);
  assert.ok(emi > 1580000 && emi < 1600000, String(emi));
  const rows = amortisation({ principalMinor: 50000000, annualRateBps: 900, tenureMonths: 36, firstEmiDate: "2026-02-05" }, addMonths);
  assert.equal(rows.length, 36);
  assert.equal(rows.at(-1)!.closingMinor, 0);
  assert.equal(rows[0].date, "2026-02-05");
  assert.equal(rows[1].date, "2026-03-05");
  const split = splitEmi(50000000, 900, emi);
  assert.equal(split.interestMinor, 375000);
});
test("text: merchant keys from UPI narrations", () => {
  assert.equal(merchantKey("UPIOUT/628273154714/amznlpa-vok95fuzol@apl/R/6540"), "amznlpa");
  assert.equal(merchantKey("NSPB0000011/Zepto/XXXX"), "zepto");
  assert.deepEqual(merchantTokens("NFT/NEOSIEXEDDD2026101204032956318 Digital Gold In GRAND TOTAL").slice(0, 2), ["digital", "gold"]);
  assert.ok(tokenSimilarity("UPI/SWIGGY/1234", "Swiggy order") > 0.4);
});
test("money and dates", () => {
  assert.equal(formatMoney(12345678, "INR"), "₹1,23,456.78");
  assert.equal(formatMoney(-5000, "INR"), "−₹50.00");
  assert.equal(parseMoneyInput("1,250.5"), 125050);
  assert.equal(parseMoneyInput("₹ 99"), 9900);
  assert.equal(monthEnd("2026-02"), "2026-02-28");
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(financialYear("2026-02-01"), "2025-26");
  assert.deepEqual(financialYearRange("2025-26"), { from: "2025-04-01", to: "2026-03-31" });
});

test("loans: remaining schedule, underwater detection, prepayment simulation", () => {
  assert.deepEqual(splitEmi(0, 900, 100000), { interestMinor: 0, principalMinor: 0 });
  assert.deepEqual(splitEmi(50000, 900, 0), { interestMinor: 0, principalMinor: 0 });
  const emi = emiFor(100000000, 900, 120); // ₹10L at 9% for 10y
  const sim = simulatePrepayment(100000000, { annualRateBps: 900, emiMinor: emi }, "2026-05-05", addMonths, 500000, 10000000);
  assert.equal(sim.baseline.underwater, false);
  assert.equal(sim.accelerated.underwater, false);
  assert.equal(sim.baseline.months, 120);
  assert.ok(sim.monthsSaved > 20, `expected >20 months saved, got ${sim.monthsSaved}`);
  assert.ok(sim.interestSavedMinor > 0);
  // Underwater check when EMI <= monthly interest
  const underwater = remainingSchedule(100000000, { annualRateBps: 1200, emiMinor: 500000 }, "2026-05-05", addMonths);
  assert.equal(underwater.underwater, true);
  assert.equal(underwater.months, 0);
  assert.equal(underwater.payoffDate, null);
  const bars = aggregateScheduleBars(sim.baseline.rows);
  assert.ok(bars.length > 0 && bars.length <= 12);
});

test("loan payment input rejects unsafe or ambiguous auto-splits", () => {
  const account = "11111111-1111-4111-8111-111111111111";
  const loan = "22222222-2222-4222-8222-222222222222";
  const parse = (transaction: Record<string, unknown>) => ops.create_transaction.input.safeParse({
    transaction: { kind: "loan_payment", fromAccountId: account, loanAccountId: loan, date: "2026-05-05", ...transaction },
  });

  assert.equal(parse({ emiMinor: 10000 }).success, false, "an estimate needs exact reviewed components");
  assert.equal(parse({ emiMinor: 10000, allocationConfirmed: true }).success, false, "a bare boolean never confirms an unknown split");
  assert.equal(parse({ emiMinor: 10000, confirmedPrincipalMinor: 6000, confirmedInterestMinor: 3500, feeMinor: 500 }).success, true);
  assert.equal(parse({ emiMinor: 10000, principalMinor: 5000, confirmedPrincipalMinor: 5000, confirmedInterestMinor: 5000 }).success, false, "EMI and explicit allocation are mutually exclusive");
  assert.equal(parse({ emiMinor: 10000, confirmedPrincipalMinor: 0, confirmedInterestMinor: 0, feeMinor: 10000 }).success, true, "fees may equal the total");
  assert.equal(parse({ emiMinor: 10000, confirmedPrincipalMinor: 0, confirmedInterestMinor: 0, feeMinor: 10001 }).success, false, "fees cannot exceed the total EMI");
  assert.equal(parse({ emiMinor: 10000, confirmedPrincipalMinor: 5000, confirmedInterestMinor: 4000 }).success, false, "reviewed components must add to the total");
});

test("loans: a capped schedule never claims a false payoff", () => {
  const capped = remainingSchedule(100_000_000, { annualRateBps: 100, emiMinor: 90_000 }, "2026-01-31", addMonths);
  assert.equal(capped.rows.length, 1200);
  assert.equal(capped.payoffDate, null);
  assert.equal(capped.truncated, true);
  assert.ok(capped.rows.at(-1)!.closingMinor > 0);
});

test("dates: addMonths remains unanchored while recurring schedules preserve their original due day", () => {
  const feb = addMonths("2026-01-31", 1);
  assert.equal(feb, "2026-02-28");
  assert.equal(addMonths(feb, 1), "2026-03-28");
  for (const [day, feb2026, mar2026, feb2028, mar2028] of [
    [28, "2026-02-28", "2026-03-28", "2028-02-28", "2028-03-28"],
    [29, "2026-02-28", "2026-03-29", "2028-02-29", "2028-03-29"],
    [30, "2026-02-28", "2026-03-30", "2028-02-29", "2028-03-30"],
    [31, "2026-02-28", "2026-03-31", "2028-02-29", "2028-03-31"],
  ] as const) {
    assert.equal(advance(`2026-01-${day}`, "monthly", day), feb2026);
    assert.equal(advance(feb2026, "monthly", day), mar2026);
    assert.equal(advance(`2028-01-${day}`, "monthly", day), feb2028);
    assert.equal(advance(feb2028, "monthly", day), mar2028);
  }
});

test("projections: an EMI total already includes its fee", () => {
  assert.equal(recurringDeltaForAccount({ kind: "loan_payment", fromAccountId: "bank", emiMinor: 10_000, feeMinor: 500 }, "bank"), -10_000);
});

test("projections: injected asOf controls the current projection month", async () => {
  const account = { id: "loan", type: "loan", balanceMinor: 1000 } as any;
  const projection = await buildAccountProjection({} as any, "INR", account, [{ month: "2031-07", balanceMinor: 1000 }], { loan: undefined }, "2031-07-15");
  assert.equal(projection.currentMonth, "2031-07");
});

test("projections: loan, cash, investment and card curves", () => {
  const hist = [
    { month: "2026-03", balanceMinor: 1000000 },
    { month: "2026-04", balanceMinor: 950000 },
    { month: "2026-05", balanceMinor: 900000 },
  ];
  const loanProj = buildLoanProjection("l1", hist, 900000, "2026-05", { annualRateBps: 900, emiMinor: 100000 }, "2026-06-05");
  assert.equal(loanProj.points[2].actualMinor, 900000);
  assert.equal(loanProj.points[2].projectedMinor, 900000);
  assert.ok(loanProj.points.at(-1)!.projectedMinor === 0);

  const flows = expandRecurringFlows([{ frequency: "monthly", nextDate: "2026-06-01", deltaMinor: 50000 }], "2026-05-15", "2026-08-31");
  assert.equal(flows.length, 3);
  const cashProj = buildCashProjection("b1", "bank", hist, 900000, "2026-05", flows, 3);
  assert.equal(cashProj.points.length, 6);
  assert.equal(cashProj.points[3].projectedMinor, 950000);
  assert.equal(cashProj.points[3].benchmarkMinor, 850000); // -50000/mo trailing trend

  const invProj = buildInvestmentProjection("i1", hist, 900000, 800000, "2026-05", 1200, 10000, 12);
  assert.equal(invProj.points.length, 15);
  assert.ok(invProj.points.at(-1)!.projectedMinor! > invProj.points.at(-1)!.benchmarkMinor!);

  const cardProj = buildCardProjection("c1", hist, 50000, "2026-05", 200000, 30000, 15000, 3);
  assert.equal(cardProj.points.length, 6);
  assert.equal(cardProj.points[3].projectedMinor, 35000);
  assert.equal(cardProj.points[3].benchmarkMinor, 200000);
});

test("netWorthOf: loans excluded by default, card debt & investments included by default, all separately toggleable", () => {
  const accounts = [
    { id: "b1", currency: "INR", type: "bank", name: "HDFC", archived: false, createdAt: 1, balanceMinor: 100_000, openingKnown: true, lastActivity: null, marketValueMinor: null, liability: false },
    { id: "c1", currency: "INR", type: "cash", name: "Wallet", archived: false, createdAt: 1, balanceMinor: 20_000, openingKnown: true, lastActivity: null, marketValueMinor: null, liability: false },
    { id: "i1", currency: "INR", type: "investment", name: "FD & Gold", archived: false, createdAt: 1, balanceMinor: 50_000, openingKnown: true, lastActivity: null, marketValueMinor: 80_000, liability: false },
    { id: "cc1", currency: "INR", type: "credit_card", name: "Card", archived: false, createdAt: 1, balanceMinor: 30_000, openingKnown: true, lastActivity: null, marketValueMinor: null, liability: true },
    { id: "l1", currency: "INR", type: "loan", name: "Home Loan", archived: false, createdAt: 1, balanceMinor: 500_000, openingKnown: true, lastActivity: null, marketValueMinor: null, liability: true },
    { id: "l2", currency: "INR", type: "loan", name: "Archived Loan", archived: true, createdAt: 1, balanceMinor: 999_000, openingKnown: true, lastActivity: null, marketValueMinor: null, liability: true },
    { id: "b2", currency: "INR", type: "bank", name: "Excluded Bank", archived: false, createdAt: 1, balanceMinor: 999_000, includeInNetWorth: false, openingKnown: true, lastActivity: null, marketValueMinor: null, liability: false },
  ] as any[];

  const def = netWorthOf(accounts);
  assert.equal(def.includeLoans, false);
  assert.equal(def.includeCreditCards, true);
  assert.equal(def.includeInvestments, true);
  assert.equal(def.investmentsMinor, 80_000);
  assert.equal(def.includedInvestmentsMinor, 80_000);
  assert.equal(def.assetsMinor, 200_000);
  assert.equal(def.cardsMinor, 30_000);
  assert.equal(def.loansMinor, 500_000);
  assert.equal(def.liabilitiesMinor, 30_000);
  assert.equal(def.netMinor, 170_000);

  const noInvestments = netWorthOf(accounts, { includeInvestments: false });
  assert.equal(noInvestments.includeInvestments, false);
  assert.equal(noInvestments.investmentsMinor, 80_000);
  assert.equal(noInvestments.includedInvestmentsMinor, 0);
  assert.equal(noInvestments.assetsMinor, 120_000);
  assert.equal(noInvestments.liabilitiesMinor, 30_000);
  assert.equal(noInvestments.netMinor, 90_000);

  const bothOn = netWorthOf(accounts, { includeLoans: true, includeCreditCards: true });
  assert.equal(bothOn.liabilitiesMinor, 530_000);
  assert.equal(bothOn.netMinor, -330_000);

  const bothOff = netWorthOf(accounts, { includeLoans: false, includeCreditCards: false });
  assert.equal(bothOff.liabilitiesMinor, 0);
  assert.equal(bothOff.netMinor, 200_000);

  const cashOnly = netWorthOf(accounts, { includeLoans: false, includeCreditCards: false, includeInvestments: false });
  assert.equal(cashOnly.assetsMinor, 120_000);
  assert.equal(cashOnly.liabilitiesMinor, 0);
  assert.equal(cashOnly.netMinor, 120_000);

  const loansOnly = netWorthOf(accounts, { includeLoans: true, includeCreditCards: false });
  assert.equal(loansOnly.liabilitiesMinor, 500_000);
  assert.equal(loansOnly.netMinor, -300_000);
});

test("ops schemas: netWorth settings and replacement-aware EMI preview", () => {
  assert.equal(ops.update_settings.input.safeParse({ netWorth: { includeLoans: true } }).success, true);
  assert.equal(ops.update_settings.input.safeParse({ netWorth: { includeCreditCards: false } }).success, true);
  assert.equal(ops.update_settings.input.safeParse({ netWorth: { includeInvestments: false } }).success, true);
  assert.equal(ops.get_overview.input.safeParse({ currency: "INR", includeInvestments: false }).success, true);
  assert.equal(ops.get_net_worth_series.input.safeParse({ currency: "INR", includeInvestments: false }).success, true);
  assert.equal(ops.preview_loan_payment.input.safeParse({ accountId: "11111111-1111-4111-8111-111111111111", date: "2026-03-31", emiMinor: 10000, replacesEventId: "22222222-2222-4222-8222-222222222222" }).success, true);
  assert.equal(ops.create_subscription.input.safeParse({ name: "Netflix", amountMinor: 64900, frequency: "monthly", nextBillingDate: "2026-12-15" }).success, true);
  assert.equal(ops.diagnose_reconciliation.input.safeParse({ balances: [{ accountId: "11111111-1111-4111-8111-111111111111", actualBalanceMinor: 50000 }] }).success, true);
});

test("projections: empty history does not double-count currentMonth scheduled flows", () => {
  const res = buildCashProjection("b1", "bank", [], 100_000, "2026-05", [
    { date: "2026-05-25", deltaMinor: -10_000 },
    { date: "2026-06-25", deltaMinor: -10_000 },
  ], 2);
  assert.equal(res.points[0].projectedMinor, 80_000);
  assert.equal(res.points[1].projectedMinor, 80_000);
});

test("loans: simulatePrepayment marks truncated and underwater-rescue schedules as non-comparable", () => {
  const trunc = simulatePrepayment(100_000_000, { annualRateBps: 100, emiMinor: 90_000 }, "2026-01-31", addMonths, 50_000, 0);
  assert.equal(trunc.baseline.truncated, true);
  assert.equal(trunc.comparable, false);
  assert.equal(trunc.monthsSaved, 0);
  assert.equal(trunc.interestSavedMinor, 0);

  const rescue = simulatePrepayment(100_000_000, { annualRateBps: 1200, emiMinor: 900_000 }, "2026-05-05", addMonths, 500_000, 0);
  assert.equal(rescue.baseline.underwater, true);
  assert.equal(rescue.accelerated.underwater, false);
  assert.equal(rescue.comparable, false);
  assert.ok(rescue.accelerated.months > 0);
});

test("recurringTemplateAmountMinor: handles emiMinor, amountMinor, splits, and explicit loan parts", () => {
  assert.equal(recurringTemplateAmountMinor({ kind: "loan_payment", emiMinor: 50_000, feeMinor: 500 }), 50_000);
  assert.equal(recurringTemplateAmountMinor({ kind: "loan_payment", principalMinor: 40_000, interestMinor: 9_500, feeMinor: 500 }), 50_000);
  assert.equal(recurringTemplateAmountMinor({ kind: "expense", amountMinor: 12_000 }), 12_000);
  assert.equal(recurringTemplateAmountMinor({ kind: "expense", splits: [{ amountMinor: 4_000 }, { amountMinor: 6_000 }] }), 10_000);
});

test("subscriptions: detects recurring plans, tolerates FX drift, rejects variable spend, and flags price hikes/zombies", () => {
  assert.equal(monthlyEquivalentMinor(120_000, "yearly"), 10_000);
  assert.equal(annualEquivalentMinor(10_000, "monthly"), 120_000);

  const charges = [
    // Monthly subscription with slight FX drift (Claude)
    { id: "c1", date: "2026-09-10", amountMinor: 172_000, accountId: "card1", categoryId: "expense:Subscriptions", payeeName: "Claude AI", note: "CLAUDE.AI" },
    { id: "c2", date: "2026-10-10", amountMinor: 174_500, accountId: "card1", categoryId: "expense:Subscriptions", payeeName: "Claude AI", note: "CLAUDE.AI" },
    { id: "c3", date: "2026-11-10", amountMinor: 176_000, accountId: "card1", categoryId: "expense:Subscriptions", payeeName: "Claude AI", note: "CLAUDE.AI" },
    // Variable grocery spend (Swiggy) - must NOT be detected
    { id: "s1", date: "2026-11-01", amountMinor: 25_000, accountId: "bank1", categoryId: "expense:Dining", payeeName: "Swiggy", note: "SWIGGY" },
    { id: "s2", date: "2026-11-03", amountMinor: 110_000, accountId: "bank1", categoryId: "expense:Dining", payeeName: "Swiggy", note: "SWIGGY" },
    { id: "s3", date: "2026-11-05", amountMinor: 42_000, accountId: "bank1", categoryId: "expense:Dining", payeeName: "Swiggy", note: "SWIGGY" },
    { id: "s4", date: "2026-11-07", amountMinor: 89_000, accountId: "bank1", categoryId: "expense:Dining", payeeName: "Swiggy", note: "SWIGGY" },
  ];

  const detected = detectSubscriptionCandidates(charges, new Set(), new Set(), "2026-11-20");
  assert.equal(detected.length, 1);
  assert.equal(detected[0].merchantKey, "claude");
  assert.equal(detected[0].frequency, "monthly");
  assert.equal(detected[0].nextDate, "2026-12-10");

  // Live cycle evaluation: paid this cycle + price increase
  const priceHike = evaluateSubscriptionCycle(
    { amountMinor: 64_900, frequency: "monthly", anchorDay: 5, nextBillingDate: "2026-12-05", lastBilledDate: "2026-11-05", status: "active", updatedAt: "2026-11-05T00:00:00Z" },
    [{ id: "n1", date: "2026-12-05", amountMinor: 79_900, accountId: "card1", categoryId: "expense:Subscriptions", payeeName: "Netflix", note: "Netflix" }],
    "2026-12-10",
  );
  assert.equal(priceHike.paidCurrentCycle, true);
  assert.equal(priceHike.effectiveNextBillingDate, "2027-01-05");
  assert.equal(priceHike.priceDeltaMinor, 15_000);
  assert.equal(priceHike.health, "price_increased");

  // Zombie charge after cancellation
  const zombie = evaluateSubscriptionCycle(
    { amountMinor: 64_900, frequency: "monthly", anchorDay: 5, nextBillingDate: "2026-12-05", lastBilledDate: "2026-11-05", status: "cancelled", updatedAt: "2026-11-20T00:00:00Z" },
    [{ id: "z1", date: "2026-12-05", amountMinor: 64_900, accountId: "card1", categoryId: "expense:Subscriptions", payeeName: "Netflix", note: "Netflix" }],
    "2026-12-10",
  );
  assert.equal(zombie.health, "zombie");
  assert.equal(zombie.zombieCharge?.eventId, "z1");
});

test("reconciliation: detects cross-account card payment, bank->loan EMI, missing opening, and duplicates", () => {
  assert.equal(cashEffectForAccount(false, -15_000), -15_000);
  assert.equal(cashEffectForAccount(true, -15_000), 15_000);

  const diag = diagnoseDiscrepancies({
    asOf: "2026-12-10",
    accounts: [
      { accountId: "bank1", name: "HDFC", type: "bank", liability: false, ledgerMinor: 100_000, actualMinor: 85_000, marketValueMinor: null, holdingsCount: 0, opening: { date: "2026-01-01", balanceMinor: 50_000 }, earliestTxDate: "2026-01-05", loanEmiMinor: null },
      { accountId: "card1", name: "Millennia", type: "credit_card", liability: true, ledgerMinor: 20_000, actualMinor: 5_000, marketValueMinor: null, holdingsCount: 0, opening: { date: "2026-01-01", balanceMinor: 0 }, earliestTxDate: "2026-02-01", loanEmiMinor: null },
      { accountId: "cash1", name: "Wallet", type: "cash", liability: false, ledgerMinor: -5_000, actualMinor: 2_000, marketValueMinor: null, holdingsCount: 0, opening: null, earliestTxDate: "2026-11-01", loanEmiMinor: null },
      { accountId: "bank2", name: "ICICI", type: "bank", liability: false, ledgerMinor: 200_000, actualMinor: 150_000, marketValueMinor: null, holdingsCount: 0, opening: { date: "2026-01-01", balanceMinor: 200_000 }, earliestTxDate: null, loanEmiMinor: null },
      { accountId: "loan1", name: "Home Loan", type: "loan", liability: true, ledgerMinor: 500_000, actualMinor: 458_000, marketValueMinor: null, holdingsCount: 0, opening: { date: "2026-01-01", balanceMinor: 500_000 }, earliestTxDate: null, loanEmiMinor: 50_000 },
    ],
    recentTransactions: [
      { id: "d1", date: "2026-12-01", kind: "expense", accountId: "cash1", amountMinor: 7_000, signedEffectMinor: -7_000, label: "Coffee" },
      { id: "d2", date: "2026-12-02", kind: "expense", accountId: "cash1", amountMinor: 7_000, signedEffectMinor: -7_000, label: "Coffee" },
    ],
    draftImports: [],
  });

  assert.equal(diag.summary.discrepantCount, 5);
  assert.ok(diag.crossAccountSuggestions.some((s) => s.kind === "card_payment" && s.fromAccountId === "bank1" && s.toAccountId === "card1" && s.amountMinor === 15_000));
  assert.ok(diag.crossAccountSuggestions.some((s) => s.kind === "loan_payment" && s.fromAccountId === "bank2" && s.toAccountId === "loan1" && s.amountMinor === 50_000 && s.principalMinor === 42_000 && s.interestMinor === 8_000));
  const cashDiag = diag.accounts.find((a) => a.accountId === "cash1")!;
  assert.equal(cashDiag.suggestedOpeningMinor, 7_000);
  assert.ok(cashDiag.findings.some((f) => f.kind === "missing_opening"));
  assert.ok(cashDiag.findings.some((f) => f.kind === "possible_duplicate"));
});

test("uncategorised defaults: includes expense:Uncategorised and income:Other, excludes expense:Personal", async () => {
  assert.deepEqual([...UNCATEGORISED_CATEGORY_IDS], [UNCATEGORISED_EXPENSE, OTHER_INCOME]);
  assert.equal((UNCATEGORISED_CATEGORY_IDS as readonly string[]).includes("expense:Personal"), false);

  const parsedTrue = ops.list_transactions.input.parse({ currency: "INR", uncategorised: true }) as { uncategorised?: boolean };
  const parsedFalse = ops.list_transactions.input.parse({ currency: "INR", uncategorised: false }) as { uncategorised?: boolean };
  assert.equal(parsedTrue.uncategorised, true);
  assert.equal(parsedFalse.uncategorised, false);

  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const mockCtx = {
    owner: "test-owner",
    actor: "test",
    db: {
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        if (sql.includes("SELECT count(*)")) return { rows: [{ n: "3", income: "100000", expense: "100000" }] };
        return { rows: [] };
      },
    },
  } as any;

  // uncategorised: true applies identical parameterized predicate to count and paged ids queries
  const resTrue = await listTransactions(mockCtx, "INR", { uncategorised: true, limit: 2, offset: 2 });
  assert.equal(resTrue.total, 3);
  assert.equal(resTrue.limit, 2);
  assert.equal(resTrue.offset, 2);
  assert.equal(calls.length, 2);
  const [countCall, idsCall] = calls;
  assert.deepEqual(countCall.params, ["test-owner", "INR", [UNCATEGORISED_EXPENSE, OTHER_INCOME]]);
  assert.deepEqual(idsCall.params, countCall.params);
  assert.match(countCall.sql, /p\.category_id = ANY\(\$3::text\[\]\)/);
  assert.match(idsCall.sql, /p\.category_id = ANY\(\$3::text\[\]\)/);
  assert.doesNotMatch(countCall.sql, /expense:Personal/);
  assert.doesNotMatch(countCall.sql, /LIMIT|OFFSET/);
  assert.match(idsCall.sql, /LIMIT 2 OFFSET 2$/);

  // uncategorised: false disables the filter
  calls.length = 0;
  await listTransactions(mockCtx, "INR", { uncategorised: false, limit: 50, offset: 0 });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].params, ["test-owner", "INR"]);
  assert.doesNotMatch(calls[0].sql, /p\.category_id = ANY/);

  // countUncategorised uses the same live-event + uncategorised predicate without restricting event_kind to ('expense','income')
  calls.length = 0;
  const n = await countUncategorised(mockCtx, "INR");
  assert.equal(n, 3);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, ["test-owner", "INR", [UNCATEGORISED_EXPENSE, OTHER_INCOME]]);
  assert.match(calls[0].sql, /e\.event_kind<>'reversal'/);
  assert.match(calls[0].sql, /p\.category_id = ANY\(\$3::text\[\]\)/);
  assert.doesNotMatch(calls[0].sql, /event_kind IN/);
  assert.doesNotMatch(calls[0].sql, /expense:Personal/);
});

function snap(overrides: Partial<FlowEventSnapshot> & { id: string; date: string; kind: string; amountMinor: number }): FlowEventSnapshot {
  return {
    note: "",
    reversed: false,
    payeeName: null,
    accountId: null,
    accountName: null,
    accountType: null,
    counterAccountId: null,
    counterAccountName: null,
    counterAccountType: null,
    categoryId: null,
    categoryName: null,
    splits: [],
    ...overrides,
  };
}

function linkOf(
  id: string,
  role: ResolvedFlowLink["role"],
  event: FlowEventSnapshot,
  allocatedMinor: number | null = null,
  parentLinkId: string | null = null,
): ResolvedFlowLink {
  return {
    id,
    flowId: "f1",
    eventId: event.id,
    parentLinkId,
    role,
    allocatedMinor,
    effectiveMinor: allocatedMinor ?? event.amountMinor,
    stepOrder: 0,
    note: "",
    event,
  };
}

test("money flows: evaluateMoneyFlow handles investment splits, pass-through settlement, reimbursement, and reversals", () => {
  // Multi-hop investment split: HDFC -> ICICI ₹1,00,000 -> Zerodha ₹60,000 + PPF ₹40,000
  const invSrc = snap({ id: "e1", date: "2026-12-01", kind: "transfer", amountMinor: 100_000 });
  const invDst1 = snap({ id: "e2", date: "2026-12-02", kind: "transfer", amountMinor: 60_000 });
  const invDst2 = snap({ id: "e3", date: "2026-12-03", kind: "transfer", amountMinor: 40_000 });
  const invSummary = evaluateMoneyFlow(
    { kind: "investment_route", status: "open" },
    [linkOf("l1", "source", invSrc), linkOf("l2", "destination", invDst1, null, "l1"), linkOf("l3", "destination", invDst2, null, "l1")],
  );
  assert.equal(invSummary.sourceMinor, 100_000);
  assert.equal(invSummary.destinationMinor, 100_000);
  assert.equal(invSummary.remainingMinor, 0);
  assert.equal(invSummary.progressPct, 100);
  assert.equal(invSummary.settlementDirection, "settled");
  assert.equal(invSummary.hasReversedLinks, false);

  // Dad pass-through partial return: +₹50k -> -₹30k => ₹20k to_return
  const dadIn = snap({ id: "d1", date: "2026-12-01", kind: "income", amountMinor: 50_000, payeeName: "Dad" });
  const dadRet1 = snap({ id: "d2", date: "2026-12-05", kind: "expense", amountMinor: 30_000, payeeName: "Dad" });
  const dadRet2 = snap({ id: "d3", date: "2026-12-08", kind: "expense", amountMinor: 20_000, payeeName: "Dad" });
  const partial = evaluateMoneyFlow(
    { kind: "pass_through", status: "open" },
    [linkOf("dl1", "source", dadIn), linkOf("dl2", "return", dadRet1, null, "dl1")],
  );
  assert.equal(partial.remainingMinor, 20_000);
  assert.equal(partial.progressPct, 60);
  assert.equal(partial.settlementDirection, "to_return");

  const settled = evaluateMoneyFlow(
    { kind: "pass_through", status: "settled" },
    [linkOf("dl1", "source", dadIn), linkOf("dl2", "return", dadRet1, null, "dl1"), linkOf("dl3", "return", dadRet2, null, "dl1")],
  );
  assert.equal(settled.remainingMinor, 0);
  assert.equal(settled.settlementDirection, "settled");

  // Reimbursement: paid ₹12k upfront, got ₹4k back => ₹8k to_receive
  const reimb = evaluateMoneyFlow(
    { kind: "reimbursement", status: "open" },
    [
      linkOf("r1", "source", snap({ id: "re1", date: "2026-12-01", kind: "expense", amountMinor: 12_000 })),
      linkOf("r2", "return", snap({ id: "re2", date: "2026-12-04", kind: "income", amountMinor: 4_000 }), null, "r1"),
    ],
  );
  assert.equal(reimb.remainingMinor, 8_000);
  assert.equal(reimb.settlementDirection, "to_receive");

  // Reversed link is excluded from totals and flagged
  const reversedEv = snap({ id: "rv1", date: "2026-12-05", kind: "expense", amountMinor: 30_000, reversed: true });
  const withRev = evaluateMoneyFlow(
    { kind: "pass_through", status: "open" },
    [linkOf("dl1", "source", dadIn), linkOf("dl2", "return", reversedEv, null, "dl1")],
  );
  assert.equal(withRev.hasReversedLinks, true);
  assert.equal(withRev.returnedMinor, 0);
  assert.equal(withRev.remainingMinor, 50_000);
  assert.equal(withRev.stepCount, 1);
});

test("money flows: buildMoneyFlowGraph routes inflows, expenses, investments, loan splits, and bi-directional internal transfers", () => {
  const accounts = [
    { id: "hdfc", name: "HDFC", type: "bank" },
    { id: "icici", name: "ICICI", type: "bank" },
    { id: "zerodha", name: "Zerodha", type: "investment" },
    { id: "loan1", name: "Home Loan", type: "loan" },
  ];
  const categories = new Map([
    ["income:Pay", { name: "Salary" }],
    ["expense:Rent", { name: "Rent" }],
    ["expense:Loan Interest", { name: "Loan Interest" }],
  ]);
  const events: FlowEventSnapshot[] = [
    snap({ id: "ev1", date: "2026-12-01", kind: "income", amountMinor: 200_000, accountId: "hdfc", accountName: "HDFC", accountType: "bank", categoryId: "income:Pay", categoryName: "Salary" }),
    snap({ id: "ev2", date: "2026-12-02", kind: "expense", amountMinor: 40_000, accountId: "hdfc", accountName: "HDFC", accountType: "bank", categoryId: "expense:Rent", categoryName: "Rent" }),
    // Bi-directional internal transfers between HDFC and ICICI must not cycle or corrupt outer edges
    snap({ id: "ev3", date: "2026-12-03", kind: "transfer", amountMinor: 100_000, accountId: "hdfc", accountName: "HDFC", accountType: "bank", counterAccountId: "icici", counterAccountName: "ICICI", counterAccountType: "bank" }),
    snap({ id: "ev4", date: "2026-12-04", kind: "transfer", amountMinor: 20_000, accountId: "icici", accountName: "ICICI", accountType: "bank", counterAccountId: "hdfc", counterAccountName: "HDFC", counterAccountType: "bank" }),
    // Investment transfer goes into Destination column
    snap({ id: "ev5", date: "2026-12-05", kind: "transfer", amountMinor: 60_000, accountId: "icici", accountName: "ICICI", accountType: "bank", counterAccountId: "zerodha", counterAccountName: "Zerodha", counterAccountType: "investment" }),
    // Loan payment splits principal to loan destination and interest to expense category
    snap({
      id: "ev6",
      date: "2026-12-06",
      kind: "loan_payment",
      amountMinor: 30_000,
      accountId: "hdfc",
      accountName: "HDFC",
      accountType: "bank",
      counterAccountId: "loan1",
      counterAccountName: "Home Loan",
      counterAccountType: "loan",
      splits: [
        { categoryId: "loan:principal", amountMinor: 22_000, component: "principal" },
        { categoryId: "expense:Loan Interest", categoryName: "Loan Interest", amountMinor: 8_000, component: "interest" },
      ],
    }),
  ];

  const graph = buildMoneyFlowGraph(events, accounts, categories, "2026-12-01", "2026-12-31");
  assert.equal(graph.totals.inflowMinor, 200_000);
  assert.equal(graph.totals.outflowMinor, 48_000); // 40k rent + 8k interest
  assert.equal(graph.totals.internalTransferMinor, 120_000); // 100k + 20k
  assert.equal(graph.totals.investmentContributionMinor, 60_000);
  assert.equal(graph.totals.debtPaymentMinor, 22_000);
  assert.equal(graph.totals.netRetainedMinor, 152_000);
  assert.equal(graph.internalTransfers.length, 2);
  assert.ok(graph.edges.some((e) => e.fromId === "acct:icici" && e.toId === "dst:acct:zerodha" && e.amountMinor === 60_000));
  assert.ok(graph.edges.some((e) => e.fromId === "acct:hdfc" && e.toId === "dst:acct:loan1" && e.amountMinor === 22_000));
  assert.ok(graph.edges.some((e) => e.fromId === "acct:hdfc" && e.toId === "dst:expense:Loan Interest" && e.amountMinor === 8_000));
  const hdfcSum = graph.accountSummaries.find((a) => a.accountId === "hdfc")!;
  // HDFC net: +200k inflow +20k internalIn -48k outflow -122k internalOut (100k + 22k loan principal) = +50k
  assert.equal(hdfcSum.netMinor, 50_000);
});

test("money flows: detectFlowSuggestions finds investment splits, pass-throughs, reimbursements, and respects dismissals", () => {
  const events: FlowEventSnapshot[] = [
    // Multi-hop split investment route: HDFC -> ICICI ₹1L -> Zerodha ₹60k + PPF ₹40k
    snap({ id: "t1", date: "2026-12-01", kind: "transfer", amountMinor: 100_000, accountId: "hdfc", accountName: "HDFC", accountType: "bank", counterAccountId: "icici", counterAccountName: "ICICI", counterAccountType: "bank" }),
    snap({ id: "t2", date: "2026-12-02", kind: "transfer", amountMinor: 60_000, accountId: "icici", accountName: "ICICI", accountType: "bank", counterAccountId: "zerodha", counterAccountName: "Zerodha", counterAccountType: "investment" }),
    snap({ id: "t3", date: "2026-12-03", kind: "transfer", amountMinor: 40_000, accountId: "icici", accountName: "ICICI", accountType: "bank", counterAccountId: "ppf", counterAccountName: "PPF", counterAccountType: "investment" }),
    // Dad pass-through: +₹50k then -₹30k and -₹20k
    snap({ id: "p1", date: "2026-12-02", kind: "income", amountMinor: 50_000, accountId: "hdfc", accountName: "HDFC", payeeName: "Dad", categoryId: "income:Other" }),
    snap({ id: "p2", date: "2026-12-06", kind: "expense", amountMinor: 30_000, accountId: "hdfc", accountName: "HDFC", payeeName: "Dad", categoryId: "expense:Personal" }),
    snap({ id: "p3", date: "2026-12-10", kind: "expense", amountMinor: 20_000, accountId: "hdfc", accountName: "HDFC", payeeName: "Dad", categoryId: "expense:Personal" }),
    // Reimbursement: paid Office Travel ₹15k, got ₹15k back
    snap({ id: "r1", date: "2026-12-01", kind: "expense", amountMinor: 15_000, accountId: "hdfc", accountName: "HDFC", payeeName: "Acme Travel", categoryId: "expense:Travel" }),
    snap({ id: "r2", date: "2026-12-09", kind: "income", amountMinor: 15_000, accountId: "hdfc", accountName: "HDFC", payeeName: "Acme Travel", categoryId: "income:Other" }),
  ];

  const found = detectFlowSuggestions(events, new Set(), new Set());
  assert.equal(found.length, 3);
  const inv = found.find((s) => s.kind === "investment_route")!;
  assert.ok(inv);
  assert.equal(inv.links.length, 3);
  assert.equal(inv.remainingMinor, 0);

  const pt = found.find((s) => s.kind === "pass_through")!;
  assert.ok(pt);
  assert.equal(pt.counterparty, "Dad");
  assert.equal(pt.excludeFromPnl, true);
  assert.equal(pt.remainingMinor, 0);

  const reimb = found.find((s) => s.kind === "reimbursement")!;
  assert.ok(reimb);
  assert.equal(reimb.counterparty, "Acme Travel");

  // Dismissed suggestion and already-linked events are skipped
  const filtered = detectFlowSuggestions(events, new Set(["t1"]), new Set([pt.key]));
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].kind, "reimbursement");
});

test("ops schemas: money flow inputs validate cleanly", () => {
  const id1 = "11111111-1111-4111-8111-111111111111";
  const id2 = "22222222-2222-4222-8222-222222222222";
  assert.equal(ops.get_money_flow.input.safeParse({ from: "2026-12-01", to: "2026-12-31", excludePassThrough: true }).success, true);
  assert.equal(ops.create_money_flow.input.safeParse({ title: "Dad transfer", kind: "pass_through", counterparty: "Dad", excludeFromPnl: true, links: [{ eventId: id1, role: "source" }, { eventId: id2, parentIndex: 0, role: "return", allocatedMinor: 30_000 }] }).success, true);
  assert.equal(ops.add_money_flow_link.input.safeParse({ flowId: id1, eventId: id2, role: "destination", allocatedMinor: 0 }).success, false, "allocatedMinor must be positive");
});

test("ledger-sign: transfer signs match account perspective consistently across account detail, transactions list, and CSV export", () => {
  const bankTransfer = {
    kind: "transfer",
    accountId: "bank-a",
    accountType: "bank" as const,
    counterAccountType: "bank" as const,
    loanAccountId: null,
    amountMinor: 250_000,
    postings: [
      { accountId: "bank-a", side: "credit" as const, amountMinor: 250_000 },
      { accountId: "bank-b", side: "debit" as const, amountMinor: 250_000 },
    ],
  };
  // Outbound from bank-a is negative; inbound into bank-b is positive; unfiltered is negative transfer
  assert.deepEqual(perspectiveSignedAmount(bankTransfer, "bank-a"), { amountMinor: -250_000, neutralPerspective: false });
  assert.deepEqual(perspectiveSignedAmount(bankTransfer, "bank-b"), { amountMinor: 250_000, neutralPerspective: false });
  assert.deepEqual(perspectiveSignedAmount(bankTransfer, undefined), { amountMinor: -250_000, neutralPerspective: false });

  // Card payment leaves bank-a (-), reduces debt on card-1 (+payment / debt down from card cash perspective)
  const cardPay = {
    kind: "card_payment",
    accountId: "bank-a",
    accountType: "bank" as const,
    counterAccountType: "credit_card" as const,
    loanAccountId: null,
    amountMinor: 40_000,
    postings: [
      { accountId: "bank-a", side: "credit" as const, amountMinor: 40_000 },
      { accountId: "card-1", side: "debit" as const, amountMinor: 40_000 },
    ],
  };
  assert.deepEqual(perspectiveSignedAmount(cardPay, "bank-a"), { amountMinor: -40_000, neutralPerspective: false });
  assert.deepEqual(perspectiveSignedAmount(cardPay, "card-1"), { amountMinor: 40_000, neutralPerspective: false });

  // Loan borrowing increases loan-1 liability (-) and credits bank-a (+)
  const borrowing = {
    kind: "loan_borrowing",
    accountId: "loan-1",
    accountType: "loan" as const,
    counterAccountType: "bank" as const,
    loanAccountId: "loan-1",
    amountMinor: 1_000_000,
    postings: [
      { accountId: "loan-1", side: "credit" as const, amountMinor: 1_000_000 },
      { accountId: "bank-a", side: "debit" as const, amountMinor: 1_000_000 },
    ],
  };
  assert.deepEqual(perspectiveSignedAmount(borrowing, "bank-a"), { amountMinor: 1_000_000, neutralPerspective: false });
  assert.deepEqual(perspectiveSignedAmount(borrowing, "loan-1"), { amountMinor: -1_000_000, neutralPerspective: false });
});

test("ledger-sign: financialYearOptions keeps current FY selectable even when viewing an older FY", () => {
  assert.deepEqual(financialYearOptions("2026-27", "2026-27"), ["2026-27", "2025-26", "2024-25", "2023-24"]);
  assert.deepEqual(financialYearOptions("2026-27", "2025-26"), ["2026-27", "2025-26", "2024-25", "2023-24"]);
  assert.deepEqual(financialYearOptions("2026-27", "2022-23"), ["2026-27", "2025-26", "2024-25", "2023-24", "2022-23"]);
});

test("export.csv: parseExportCsvFilter preserves all active list filters and formatTransactionsCsv uses account-perspective signs", () => {
  const sp = new URLSearchParams({
    currency: "INR",
    from: "2026-04-01",
    to: "2026-04-30",
    accountId: "bank-b",
    categoryId: "expense:Food",
    kind: "transfer",
    q: "rent, april",
    uncategorised: "1",
  });
  assert.deepEqual(parseExportCsvFilter(sp), {
    from: "2026-04-01",
    to: "2026-04-30",
    accountId: "bank-b",
    categoryId: "expense:Food",
    kind: "transfer",
    q: "rent, april",
    uncategorised: true,
  });

  const rows = [
    {
      id: "tx-1",
      date: "2026-04-10",
      kind: "transfer",
      accountId: "bank-a",
      accountName: "Bank A",
      accountType: "bank",
      counterAccountName: "Bank B",
      counterAccountType: "bank",
      loanAccountId: null,
      categoryName: null,
      payee: null,
      note: 'Transfer, "internal"',
      amountMinor: 125_000,
      postings: [
        { accountId: "bank-a", side: "credit" as const, amountMinor: 125_000 },
        { accountId: "bank-b", side: "debit" as const, amountMinor: 125_000 },
      ],
    },
  ];
  const csvInbound = formatTransactionsCsv(rows, "INR", "bank-b");
  assert.match(csvInbound, /2026-04-10,transfer,Bank A,Bank B,,,"Transfer, ""internal""",1250,INR,tx-1/);

  const csvOutbound = formatTransactionsCsv(rows, "INR", "bank-a");
  assert.match(csvOutbound, /2026-04-10,transfer,Bank A,Bank B,,,"Transfer, ""internal""",-1250,INR,tx-1/);
});
