import { readFileSync } from "node:fs";
await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
const bytes = readFileSync("/tmp/claude-1000/-home-pacman-Projects-tally/ce6a1fe9-7321-4a9a-a19b-75c2318e9a13/scratchpad/hdfc.pdf");
const pdf = await getDocument({ data: new Uint8Array(bytes) }).promise;
const page = await pdf.getPage(1);
const text = await page.getTextContent();
const runs = text.items.filter((i) => "str" in i && i.str.trim()).map((i) => ({ x: Math.round(i.transform[4]), y: Math.round(i.transform[5] * 10) / 10, w: Math.round(i.width), t: i.str }));
for (const r of runs.slice(0, 40)) console.log(r.y, r.x, r.w, JSON.stringify(r.t));
