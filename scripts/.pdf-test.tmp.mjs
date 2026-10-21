import { chromium } from "playwright";
import { readFileSync, writeFileSync } from "node:fs";
const html = `<html><body style="font-family:Arial;font-size:11px"><h2>HDFC BANK LTD</h2><p>Account No: XXXXXXXX4421 &nbsp; Statement Period: 01/10/2026 to 20/10/2026</p>
<table style="width:100%;border-collapse:collapse" border="1"><tr><th>Date</th><th>Narration</th><th>Chq./Ref.No.</th><th>Value Dt</th><th style="text-align:right">Withdrawal Amt.</th><th style="text-align:right">Deposit Amt.</th><th style="text-align:right">Closing Balance</th></tr>
<tr><td>01/10/26</td><td>NEFT CR-ZOHO CORP-SALARY OCT</td><td>N283123</td><td>01/10/26</td><td style="text-align:right"></td><td style="text-align:right">1,65,000.00</td><td style="text-align:right">8,94,221.88</td></tr>
<tr><td>03/10/26</td><td>UPI-ZEPTO MARKETPLACE-zepto@ybl</td><td>0000528</td><td>03/10/26</td><td style="text-align:right">1,245.50</td><td style="text-align:right"></td><td style="text-align:right">8,92,976.38</td></tr>
<tr><td>05/10/26</td><td>ACH D- AXIS BANK LOAN EMI</td><td>ACH772</td><td>05/10/26</td><td style="text-align:right">14,630.00</td><td style="text-align:right"></td><td style="text-align:right">8,78,346.38</td></tr>
<tr><td>12/10/26</td><td>POS 412345XXXXXX9012 DECATHLON</td><td>POS99</td><td>12/10/26</td><td style="text-align:right">3,499.00</td><td style="text-align:right"></td><td style="text-align:right">8,74,847.38</td></tr>
</table><p>Statement Summary: Opening Balance 7,29,221.88 Closing Balance 8,74,847.38</p></body></html>`;
const b = await chromium.launch(); const p = await b.newPage(); await p.setContent(html); const pdf = await p.pdf({ format: "A4" }); await b.close();
writeFileSync("/tmp/claude-1000/-home-pacman-Projects-tally/ce6a1fe9-7321-4a9a-a19b-75c2318e9a13/scratchpad/hdfc.pdf", pdf);
const up = await fetch("http://127.0.0.1:3001/finance/api/v3/files?currency=INR", { method: "POST", headers: { "content-type": "application/pdf", "x-file-name": "hdfc.pdf" }, body: pdf });
const file = (await up.json()).result;
const accounts = (await (await fetch("http://127.0.0.1:3001/finance/api/v3/op/list_accounts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ currency: "INR" }) })).json()).result;
const bank = accounts.find((a) => a.name === "HDFC Savings");
const imp = (await (await fetch("http://127.0.0.1:3001/finance/api/v3/op/create_import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ currency: "INR", accountId: bank.id, fileId: file.id }) })).json());
if (!imp.ok) { console.log("import failed", imp); process.exit(1); }
const d = imp.result;
console.log("profile", d.profile, "mapping", JSON.stringify(d.mapping), "period", d.periodFrom, d.periodTo, "opening", d.openingMinor, "closing", d.closingMinor);
console.log("summary", JSON.stringify(d.summary), "warnings", d.warnings);
const rows = (await (await fetch("http://127.0.0.1:3001/finance/api/v3/op/get_import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ currency: "INR", importId: d.id, includeRows: true }) })).json()).result.rows;
for (const r of rows) console.log(r.rowNumber, r.date, r.movementMinor, r.status, r.kind, r.categoryId, r.payeeName, r.matchConfidence, r.error ?? "");
