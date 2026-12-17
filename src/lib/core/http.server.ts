import { z } from "zod";
import { authenticate } from "./auth.server.ts";
import { AppError } from "./errors.ts";
import { ops, opList, runOp, jsonSchemaFor } from "./ops.ts";
import { withTx } from "./db.server.ts";
import { storeFile, getFile } from "./import/import.server.ts";
import { listTransactions } from "./ledger.server.ts";
import { perspectiveSignedAmount } from "./ledger-sign.ts";
import { mcpHandler } from "./mcp.server.ts";
import * as ai from "./ai.server.ts";
import { syncPull } from "./sync.server.ts";
import { formatMoney, type Currency } from "./money.ts";

const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { ...HEADERS, ...headers } });
async function readBody(request: Request, max: number) {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > max) throw new AppError("too_large", `Request body exceeds ${Math.round(max / 1048576)} MB.`, 413);
  const buffer = Buffer.from(await request.arrayBuffer());
  if (buffer.length > max) throw new AppError("too_large", `Request body exceeds ${Math.round(max / 1048576)} MB.`, 413);
  return buffer;
}
function errorResponse(error: unknown) {
  if (error instanceof AppError) return json({ ok: false, error: { code: error.code, message: error.message, details: error.details ?? null } }, error.status);
  if (error instanceof z.ZodError) return json({ ok: false, error: { code: "invalid_args", message: error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") } }, 400);
  const message = error instanceof Error ? error.message : String(error);
  console.error("[tally] request failed:", message);
  return json({ ok: false, error: { code: "internal", message: /relation|column|syntax|constraint|violates/i.test(message) ? "A storage error occurred. Check the server log." : message.slice(0, 300) } }, 500);
}
function csvCell(value: string) {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function parseExportCsvFilter(searchParams: URLSearchParams) {
  const from = searchParams.get("from") || undefined;
  const to = searchParams.get("to") || undefined;
  const accountId = searchParams.get("accountId") || undefined;
  const categoryId = searchParams.get("categoryId") || undefined;
  const kind = searchParams.get("kind") || undefined;
  const q = searchParams.get("q") || undefined;
  const rawUncat = searchParams.get("uncategorised");
  const uncategorised = rawUncat === "true" || rawUncat === "1" ? true : undefined;
  return { from, to, accountId, categoryId, kind, q, uncategorised };
}

export function formatTransactionsCsv(
  rows: Array<{
    id: string;
    date: string;
    kind: string;
    accountId: string | null;
    accountName?: string | null;
    accountType?: string | null;
    counterAccountName?: string | null;
    counterAccountType?: string | null;
    loanAccountId?: string | null;
    categoryName?: string | null;
    payee?: { name: string } | null;
    note: string;
    amountMinor: number;
    postings: Array<{ accountId?: string | null; side: "debit" | "credit"; amountMinor: number }>;
  }>,
  currency: Currency,
  accountId?: string,
): string {
  const lines = ["Date,Kind,Account,Counter account,Category,Payee,Note,Amount,Currency,Id"];
  for (const t of rows.slice().reverse()) {
    const signed = perspectiveSignedAmount(t as any, accountId).amountMinor;
    lines.push(
      [
        t.date,
        t.kind,
        t.accountName ?? "",
        t.counterAccountName ?? "",
        t.categoryName ?? "",
        t.payee?.name ?? "",
        t.note,
        signed / 100,
        currency,
        t.id,
      ]
        .map((v) => csvCell(String(v)))
        .join(","),
    );
  }
  return `${"\ufeff"}${lines.join("\r\n")}\r\n`;
}
/** Routes: /api/v3/ops (discovery), /api/v3/op/:name, /api/v3/files, /api/v3/files/:id, /api/v3/export.csv, /api/v3/ai/*, /api/mcp */
export async function handleApi(request: Request, env = process.env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const idx = path.indexOf("/api/");
  const route = idx >= 0 ? path.slice(idx + 5) : "";
  if (route === "v3/health" && request.method === "GET") return json({ ok: true, status: "ready", version: 3 });
  try {
    const principal = authenticate(request, env);
    const owner = principal.owner;
    const actor = principal.mode === "bearer" ? "api:token" : principal.mode === "dev" ? "ui" : "ui";
    if (route === "mcp" || route.startsWith("mcp/")) return mcpHandler(principal).fetch(request);
    if (route === "v3/ops" && request.method === "GET") return json({ ok: true, version: 3, ops: opList().map((o) => ({ name: o.name, title: o.title, description: o.description, effect: o.effect, destructive: !!o.destructive, inputSchema: jsonSchemaFor(o) })) });
    const opMatch = /^v3\/op\/([a-z_]+)$/.exec(route);
    if (opMatch) {
      const name = opMatch[1];
      const def = ops[name];
      if (!def) throw new AppError("unknown_op", `Unknown operation "${name}".`, 404);
      let args: unknown = {};
      if (request.method === "GET") { const raw = url.searchParams.get("args"); args = raw ? JSON.parse(raw) : Object.fromEntries(url.searchParams.entries()); }
      else if (request.method === "POST") { const body = await readBody(request, 6 * 1048576); args = body.length ? JSON.parse(body.toString("utf8")) : {}; }
      else return json({ ok: false, error: { code: "method", message: "Use GET or POST." } }, 405);
      if (def.effect === "write" && request.method !== "POST") throw new AppError("method", "Write operations require POST.", 405);
      const result = await runOp(name, args, { owner, actor, idempotencyKey: request.headers.get("idempotency-key") });
      return json({ ok: true, result });
    }
    if (route === "v3/files" && request.method === "POST") {
      const currency = (url.searchParams.get("currency") ?? "INR") as Currency;
      const name = decodeURIComponent(request.headers.get("x-file-name") ?? "upload").replace(/[^\w.() -]/g, "_").slice(0, 120);
      const mime = (request.headers.get("content-type") ?? "application/octet-stream").split(";")[0].trim();
      const bytes = await readBody(request, 10 * 1048576);
      const detected = bytes.subarray(0, 5).toString("latin1") === "%PDF-" ? "application/pdf" : /\.csv$/i.test(name) || mime === "text/csv" ? "text/csv" : /\.json$/i.test(name) ? "application/json" : "text/plain";
      const result = await withTx(owner, actor, (ctx) => storeFile(ctx, currency, name, detected, bytes));
      return json({ ok: true, result: { ...result, name, mime: detected, bytes: bytes.length } }, 201);
    }
    const fileMatch = /^v3\/files\/([0-9a-f-]{36})$/.exec(route);
    if (fileMatch && request.method === "GET") {
      const currency = (url.searchParams.get("currency") ?? "INR") as Currency;
      const file = await withTx(owner, actor, (ctx) => getFile(ctx, currency, fileMatch[1]), true);
      return new Response(new Uint8Array(file.bytes), { headers: { ...HEADERS, "content-type": file.mime, "content-disposition": `attachment; filename="${file.name.replace(/"/g, "")}"` } });
    }
    if (route === "v3/export.csv" && request.method === "GET") {
      const currency = (url.searchParams.get("currency") ?? "INR") as Currency;
      const filter = parseExportCsvFilter(url.searchParams);
      const { from, to, accountId } = filter;
      const rows = await withTx(owner, actor, (ctx) => listTransactions(ctx, currency, { ...filter, limit: 500, offset: 0 }).then(async (first) => { const all = [...first.items]; let offset = 500; while (offset < first.total && offset < 50000) { const page = await listTransactions(ctx, currency, { ...filter, limit: 500, offset }); all.push(...page.items); offset += 500; } return all; }), true);
      return new Response(formatTransactionsCsv(rows, currency, accountId), { headers: { ...HEADERS, "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="tally-${currency}-${from ?? "all"}-${to ?? "all"}.csv"` } });
    }
    if (route === "v3/ai/chat" && request.method === "POST") {
      const body = JSON.parse((await readBody(request, 256 * 1024)).toString("utf8") || "{}");
      const input = z.object({ conversationId: z.string().uuid().optional(), message: z.string().min(1).max(8000), currency: z.enum(["INR", "USD"]).optional(), mode: z.enum(["assist", "autopilot"]).optional() }).parse(body);
      return json({ ok: true, result: await ai.chat(owner, input, env) });
    }
    if (route === "v3/ai/conversations" && request.method === "GET") return json({ ok: true, result: await ai.listConversations(owner) });
    const convo = /^v3\/ai\/conversations\/([0-9a-f-]{36})$/.exec(route);
    if (convo && request.method === "GET") return json({ ok: true, result: await ai.getConversation(owner, convo[1]) });
    if (convo && request.method === "DELETE") return json({ ok: true, result: await ai.deleteConversation(owner, convo[1]) });
    const proposal = /^v3\/ai\/proposals\/([0-9a-f-]{36})\/(apply|reject)$/.exec(route);
    if (proposal && request.method === "POST") return json({ ok: true, result: proposal[2] === "apply" ? await ai.applyProposal(owner, proposal[1], "ui") : await ai.rejectProposal(owner, proposal[1]) });
    if (route === "v3/widget-summary" && request.method === "GET") {
      const currencyParam = url.searchParams.get("currency");
      const currency: Currency = currencyParam === "USD" ? "USD" : "INR";
      const ov: any = await runOp("get_overview", { currency }, { owner, actor });
      const nw = ov?.netWorth ?? {};
      const upcoming = Array.isArray(ov?.upcoming) ? ov.upcoming.slice(0, 4) : [];
      return json({
        ok: true,
        module: "tally",
        currency,
        netWorthMinor: nw.netMinor ?? 0,
        assetsMinor: nw.assetsMinor ?? 0,
        liabilitiesMinor: nw.liabilitiesMinor ?? 0,
        cashMinor: nw.cashMinor ?? 0,
        investmentsMinor: nw.investmentsMinor ?? 0,
        monthIncomeMinor: ov?.month?.incomeMinor ?? ov?.cashflow?.incomeMinor ?? 0,
        monthExpenseMinor: ov?.month?.expenseMinor ?? ov?.cashflow?.expenseMinor ?? 0,
        accountCount: Array.isArray(ov?.accounts) ? ov.accounts.filter((a: any) => !a.archived).length : 0,
        upcomingCount: Array.isArray(ov?.upcoming) ? ov.upcoming.length : 0,
        upcoming: upcoming.map((u: any) => ({
          title: u.title ?? u.name ?? "Bill",
          dueDate: u.dueDate ?? u.date ?? null,
          amountMinor: u.amountMinor ?? 0,
        })),
      });
    }
    if (route === "v3/sync/pull" && request.method === "GET") {
      const cursor = url.searchParams.get("cursor") ? Number(url.searchParams.get("cursor")) : 0;
      const limit = url.searchParams.get("limit") ? Number(url.searchParams.get("limit")) : 200;
      const currencyParam = url.searchParams.get("currency");
      const currency = currencyParam === "INR" || currencyParam === "USD" ? currencyParam : undefined;
      const result = await withTx(owner, actor, (ctx) => syncPull(ctx, { cursor, limit, currency }), true);
      return json(result);
    }
    if (route === "v3/health" && request.method === "GET") return json({ ok: true, status: "ready", version: 3 });
    return json({ ok: false, error: { code: "not_found", message: "No such API route." } }, 404);
  } catch (error) {
    return errorResponse(error);
  }
}
export { formatMoney };
