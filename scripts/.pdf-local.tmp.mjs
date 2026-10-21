import { readFileSync } from "node:fs";
import { tableFromPdfRuns } from "../src/lib/core/import/pdf.ts";
await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
const pdf = await getDocument({ data: new Uint8Array(readFileSync(process.argv[2])) }).promise;
const runs = [];
for (let n = 1; n <= pdf.numPages; n += 1) { const page = await pdf.getPage(n); const t = await page.getTextContent(); for (const i of t.items) if ("str" in i && i.str.trim()) runs.push({ page: n, x: i.transform[4], y: i.transform[5], width: i.width, text: i.str }); }
const table = tableFromPdfRuns(runs);
console.log(table.headers); for (const r of table.rows) console.log(r);
