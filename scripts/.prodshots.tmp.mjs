import { chromium } from "playwright";
const base = "http://127.0.0.1:3001/finance";
const out = "/tmp/claude-1000/-home-pacman-Projects-tally/ce6a1fe9-7321-4a9a-a19b-75c2318e9a13/scratchpad/shots";
const browser = await chromium.launch();
const problems = [];
for (const [name, viewport, dark] of [["prod-desktop", { width: 1366, height: 900 }, false], ["prod-phone-dark", { width: 390, height: 844 }, true]]) {
  const ctx = await browser.newContext({ viewport, colorScheme: dark ? "dark" : "light" });
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error") problems.push(`${name} console: ${m.text().slice(0, 300)}`); });
  page.on("pageerror", (e) => problems.push(`${name} pageerror: ${e.message.slice(0, 300)}`));
  page.on("response", (r) => { if (r.status() >= 400) problems.push(`${name} ${r.status()} ${r.url()}`); });
  for (const p of ["/", "/transactions", "/accounts", "/assistant", "/settings?tab=connect"]) {
    await page.goto(base + p, { waitUntil: "networkidle" }); await page.waitForTimeout(800);
    await page.screenshot({ path: `${out}/${name}-${p.replace(/[/?=&]/g, "_") || "home"}.png`, fullPage: p === "/" });
    if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)) problems.push(`${name} overflow ${p}`);
  }
  // open the add-entry sheet, type an amount, check duplicate detection fires
  await page.goto(base + "/", { waitUntil: "networkidle" });
  await page.keyboard.press("a"); await page.waitForTimeout(400);
  await page.getByPlaceholder("0.00").first().fill("28000");
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${out}/${name}-add-dup.png` });
  await ctx.close();
}
await browser.close();
console.log(problems.length ? problems.join("\n") : "no problems");
