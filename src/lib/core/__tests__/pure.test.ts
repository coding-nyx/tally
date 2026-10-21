import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDate, parseAmount, inferDateOrder, looksLikeAmount } from "../import/values.ts";
import { tableFromText, sniffDelimiter } from "../import/csv.ts";
import { suggestMapping, detectProfile } from "../import/detect.ts";
import { buildRows, fingerprint, inferPeriod } from "../import/rows.ts";
import { tableFromPdfRuns } from "../import/pdf.ts";
import { estimateTax, compareRegimes } from "../tax.ts";
import { emiFor, amortisation, splitEmi } from "../loans.ts";
import { merchantKey, merchantTokens, tokenSimilarity } from "../text.ts";
import { formatMoney, parseMoneyInput } from "../money.ts";
import { addMonths, financialYear, financialYearRange, monthEnd } from "../dates.ts";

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
