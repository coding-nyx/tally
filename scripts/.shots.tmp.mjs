import { chromium } from "playwright";
const base = "http://127.0.0.1:8080";
const out = process.argv[2] ?? "/tmp/claude-1000/-home-pacman-Projects-tally/ce6a1fe9-7321-4a9a-a19b-75c2318e9a13/scratchpad/shots";
const pages = process.argv[3] ? process.argv[3].split(",") : ["/", "/transactions", "/accounts", "/investments", "/import", "/salary", "/assistant", "/settings", "/settings?tab=budgets", "/settings?tab=rules", "/settings?tab=connect"];
const browser = await chromium.launch();
const problems = [];
for (const [name, viewport] of [["desktop", { width: 1366, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, colorScheme: process.env.DARK ? "dark" : "light" });
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error") problems.push(`${name} console: ${m.text().slice(0, 200)}`); });
  page.on("pageerror", (e) => problems.push(`${name} pageerror: ${e.message.slice(0, 200)}`));
  page.on("response", (r) => { if (r.status() >= 400 && !r.url().includes("favicon")) problems.push(`${name} ${r.status()} ${r.url()}`); });
  for (const p of pages) {
    await page.goto(base + p, { waitUntil: "networkidle" });
    await page.waitForTimeout(600);
    const file = `${out}/${name}-${p.replace(/[/?=&]/g, "_") || "home"}.png`;
    await page.screenshot({ path: file, fullPage: true });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    if (overflow) problems.push(`${name} horizontal overflow on ${p}`);
  }
  // dynamic flows
  if (name === "desktop") {
    await page.goto(base + "/accounts", { waitUntil: "networkidle" });
    const first = page.locator("a[href^='/accounts/']").first();
    await first.click(); await page.waitForURL(/\/accounts\/[0-9a-f-]+/); await page.waitForLoadState("networkidle"); await page.waitForTimeout(700);
    await page.screenshot({ path: `${out}/${name}-account-detail.png`, fullPage: true });
    await page.goto(base + "/accounts", { waitUntil: "networkidle" }); await page.locator("a[href^='/accounts/']", { hasText: "Regalia" }).first().click(); await page.waitForURL(/\/accounts\/[0-9a-f-]+/); await page.waitForLoadState("networkidle"); await page.waitForTimeout(700);
    await page.screenshot({ path: `${out}/${name}-card-detail.png`, fullPage: true });
    await page.goto(base + "/accounts", { waitUntil: "networkidle" }); await page.locator("a[href^='/accounts/']", { hasText: "Car loan" }).first().click(); await page.waitForURL(/\/accounts\/[0-9a-f-]+/); await page.waitForLoadState("networkidle"); await page.waitForTimeout(700);
    await page.screenshot({ path: `${out}/${name}-loan-detail.png`, fullPage: true });
    await page.goto(base + "/import", { waitUntil: "networkidle" });
    const review = page.locator("a:has-text('Review')").first();
    if (await review.count()) { await review.click(); await page.waitForURL(/\/import\/[0-9a-f-]+/); await page.waitForLoadState("networkidle"); await page.waitForTimeout(800); await page.screenshot({ path: `${out}/${name}-import-review.png`, fullPage: true }); }
    await page.goto(base + "/", { waitUntil: "networkidle" });
    await page.keyboard.press("a"); await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/${name}-add-entry.png` });
  } else {
    await page.goto(base + "/", { waitUntil: "networkidle" });
    await page.locator("button[aria-label='Add entry']").click(); await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/${name}-add-entry.png` });
  }
  await ctx.close();
}
await browser.close();
console.log(problems.length ? problems.join("\n") : "no problems");
