import { randomUUID } from "node:crypto";
import { withTx } from "./db.server.ts";
import { AppError, fail } from "./errors.ts";
import { ops, opList, runOp, jsonSchemaFor } from "./ops.ts";
import { aiCredentials } from "./settings.server.ts";
import { formatMoney, type Currency } from "./money.ts";
import { todayISO, financialYear } from "./dates.ts";

type Message = { role: "system" | "user" | "assistant" | "tool"; content: string; tool_calls?: any[]; tool_call_id?: string; name?: string };
const MAX_STEPS = 10;
const STEP_TIMEOUT_MS = 60_000;

/** Tools exposed to the model: every op flagged ai=true, plus a proposal tool for writes that should be confirmed first. */
function toolDefinitions(mode: "assist" | "autopilot") {
  const list = opList({ ai: true }).filter((o) => mode === "autopilot" || o.effect === "read");
  const tools = list.map((o) => ({ type: "function", function: { name: o.name, description: o.description, parameters: jsonSchemaFor(o) } }));
  if (mode === "assist")
    tools.push({
      type: "function",
      function: {
        name: "propose_changes",
        description: "Propose one or more write operations (create_transaction, update_transaction, set_budget, record_card_bill, create_rule, bulk_categorise, create_recurring, create_subscription, update_subscription, record_subscription_charge, apply_reconciliation, create_money_flow, update_money_flow, add_money_flow_link, remove_money_flow_link, …) for the user to confirm. Use this instead of guessing; the user applies it with one click. Give a short human summary.",
        parameters: { type: "object", properties: { summary: { type: "string" }, changes: { type: "array", items: { type: "object", properties: { op: { type: "string" }, args: { type: "object", additionalProperties: true } }, required: ["op", "args"] } } }, required: ["summary", "changes"] },
      },
    });
  return tools;
}
async function systemPrompt(owner: string, currency: Currency) {
  const accounts: any = await runOp("list_accounts", { currency }, { owner, actor: "ai" });
  const categories: any = await runOp("list_categories", {}, { owner, actor: "ai" });
  const lines = accounts.map((a: any) => `- ${a.name} (${a.type}, id ${a.id}): ${formatMoney(a.balanceMinor, currency)}${a.type === "investment" && a.marketValueMinor !== null ? `, market ${formatMoney(a.marketValueMinor, currency)}` : ""}`);
  return [
    `You are Tally, the user's personal finance assistant. Today is ${todayISO()} (financial year ${financialYear(todayISO())}). Currency: ${currency}. All amounts in tool calls are integer minor units (₹1 = 100). Format money for the user in rupees/dollars, not minor units.`,
    "You have tools that read the user's full ledger: accounts, transactions, budgets, cards, loans, investments, imports, subscriptions, reconciliations, money flows, pay slips and tax. Use them rather than guessing. Prefer get_overview and get_spending_report for questions about totals; list_subscriptions for recurring subscription questions; get_money_flow and list_money_flows for tracing where funds moved or pass-through/reimbursement settlement; diagnose_reconciliation when comparing real-world balances; list_transactions with filters for specifics.",
    "Debt on cards and loans is shown as a positive balance. Transfers and card payments are not spending. Expenses are negative for the person; refunds reduce spending.",
    "When the user asks to record or change something, call propose_changes with exact arguments (account ids, category ids, dates, minor units) so they can confirm. Never fabricate ids: look them up first. For dates like 'yesterday' compute the real date.",
    "Be concise and concrete. Use short tables or bullet lists for breakdowns. When data is missing (e.g. no opening balance), say so.",
    `Accounts:\n${lines.join("\n") || "(none yet)"}`,
    `Categories: ${categories.filter((c: any) => !c.archived).map((c: any) => `${c.name} [${c.id}]`).join(", ")}`,
  ].join("\n\n");
}
async function callModel(creds: { apiKey: string; baseUrl: string; model: string }, messages: Message[], tools: any[], signal: AbortSignal) {
  const response = await fetch(`${creds.baseUrl}/chat/completions`, {
    method: "POST",
    signal,
    headers: { authorization: `Bearer ${creds.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: creds.model, messages, tools, tool_choice: "auto", temperature: 0.2, max_tokens: 2000 }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    if (response.status === 401) fail("ai_unauthorized", "The AI provider rejected the API key.", 502);
    if (response.status === 429) fail("ai_rate_limited", "The AI provider is rate limiting; try again shortly.", 502);
    fail("ai_error", `The AI provider returned ${response.status}: ${text.slice(0, 300)}`, 502);
  }
  const payload: any = await response.json();
  const message = payload?.choices?.[0]?.message;
  if (!message) fail("ai_error", "The AI provider returned no message.", 502);
  return message as { role: "assistant"; content: string | null; tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }> };
}
export type ChatResult = { conversationId: string; reply: string; steps: Array<{ tool: string; args: unknown; ok: boolean; summary: string }>; proposals: Array<{ id: string; summary: string; changes: Array<{ op: string; args: unknown }> }> };

export async function chat(owner: string, input: { conversationId?: string; message: string; currency?: Currency; mode?: "assist" | "autopilot" }, env = process.env): Promise<ChatResult> {
  const creds = await withTx(owner, "ai", (ctx) => aiCredentials(ctx, env), true);
  if (!creds.apiKey) fail("ai_unconfigured", "Add your DeepSeek (or OpenAI-compatible) API key in Settings → Assistant first.", 503);
  const currency = input.currency ?? ((await withTx(owner, "ai", async (ctx) => (await import("./settings.server.ts")).getSettings(ctx), true)).defaultCurrency as Currency);
  const mode = input.mode ?? "assist";
  const conversationId = input.conversationId ?? randomUUID();
  const history: Message[] = await withTx(owner, "ai", async (ctx) => {
    await ctx.db.query("INSERT INTO tally_ai_conversations(owner_id,id,title) VALUES($1,$2,$3) ON CONFLICT(owner_id,id) DO UPDATE SET updated_at=now()", [owner, conversationId, input.message.slice(0, 80)]);
    const r = await ctx.db.query("SELECT role, content, tool_calls, tool_call_id, name FROM (SELECT * FROM tally_ai_messages WHERE owner_id=$1 AND conversation_id=$2 ORDER BY seq DESC LIMIT 40) x ORDER BY seq", [owner, conversationId]);
    return r.rows.map((m) => ({ role: m.role, content: m.content, ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}), ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}), ...(m.name ? { name: m.name } : {}) }));
  });
  // Drop a dangling tool exchange at the start of the window.
  while (history.length && history[0].role === "tool") history.shift();
  const persist = async (msgs: Message[]) => withTx(owner, "ai", async (ctx) => {
    const seq = await ctx.db.query("SELECT coalesce(max(seq),0) AS s FROM tally_ai_messages WHERE owner_id=$1 AND conversation_id=$2", [owner, conversationId]);
    let n = Number(seq.rows[0].s);
    for (const m of msgs) await ctx.db.query("INSERT INTO tally_ai_messages(owner_id,id,conversation_id,seq,role,content,tool_calls,tool_call_id,name) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)", [owner, randomUUID(), conversationId, ++n, m.role, m.content ?? "", m.tool_calls ? JSON.stringify(m.tool_calls) : null, m.tool_call_id ?? null, m.name ?? null]);
    await ctx.db.query("UPDATE tally_ai_conversations SET updated_at=now() WHERE owner_id=$1 AND id=$2", [owner, conversationId]);
  });
  const userMessage: Message = { role: "user", content: input.message };
  await persist([userMessage]);
  const messages: Message[] = [{ role: "system", content: await systemPrompt(owner, currency) }, ...history, userMessage];
  const tools = toolDefinitions(mode);
  const steps: ChatResult["steps"] = [];
  const proposals: ChatResult["proposals"] = [];
  const newMessages: Message[] = [];
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const message = await callModel(creds, messages, tools, AbortSignal.timeout(STEP_TIMEOUT_MS));
    const assistant: Message = { role: "assistant", content: message.content ?? "", ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}) };
    messages.push(assistant);
    newMessages.push(assistant);
    if (!message.tool_calls?.length) {
      await persist(newMessages);
      return { conversationId, reply: message.content ?? "", steps, proposals };
    }
    for (const call of message.tool_calls) {
      let args: any = {};
      try { args = call.function.arguments ? JSON.parse(call.function.arguments) : {}; } catch { args = {}; }
      let result: unknown;
      let ok = true;
      try {
        if (call.function.name === "propose_changes") {
          const changes = Array.isArray(args.changes) ? args.changes.filter((c: any) => c && typeof c.op === "string" && ops[c.op] && ops[c.op].effect === "write") : [];
          const validated = changes.map((c: any) => {
            const parsed = ops[c.op].input.safeParse(c.args ?? {});
            if (!parsed.success) return { op: c.op, args: c.args, valid: false, error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
            const d: any = parsed.data;
            if ((c.op === "create_transaction" && d.transaction?.kind === "loan_payment" && d.transaction?.emiMinor !== undefined) || (c.op === "update_transaction" && d.emiMinor !== undefined)) {
              return { op: c.op, args: c.args, valid: false, error: "Estimated EMI auto-splits cannot be proposed by the assistant. Pass explicit principalMinor/interestMinor from the lender statement or ask the user to confirm in the EMI sheet." };
            }
            return { op: c.op, args: parsed.data, valid: true, error: null };
          });
          const invalid = validated.filter((v: any) => !v.valid);
          if (invalid.length) { result = { accepted: false, errors: invalid.map((v: any) => `${v.op}: ${v.error}`) }; ok = false; }
          else {
            const id = randomUUID();
            const summary = String(args.summary ?? "");
            const normalizedChanges = validated.map((v: any) => ({ op: v.op, args: v.args }));
            await withTx(owner, "ai", (ctx) =>
              ctx.db.query(
                "INSERT INTO tally_ai_proposals(owner_id,id,conversation_id,kind,payload,source,summary,changes) VALUES($1,$2,$3,'changes',$4,'assistant',$5,$6)",
                [owner, id, conversationId, JSON.stringify({ summary, changes: normalizedChanges }), summary, JSON.stringify(normalizedChanges)],
              ),
            );
            proposals.push({ id, summary, changes: normalizedChanges });
            result = { accepted: true, proposalId: id, note: "Shown to the user for confirmation. Tell them what it will do; do not claim it is done." };
          }
        } else {
          if (args && typeof args === "object" && !("currency" in args) && ops[call.function.name] && Object.hasOwn((ops[call.function.name].input as any).shape ?? {}, "currency")) args.currency = currency;
          result = await runOp(call.function.name, args, { owner, actor: "ai" });
        }
      } catch (error) {
        ok = false;
        result = { error: error instanceof AppError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error) };
      }
      const text = truncate(JSON.stringify(result ?? null));
      steps.push({ tool: call.function.name, args, ok, summary: text.slice(0, 160) });
      const toolMessage: Message = { role: "tool", tool_call_id: call.id, name: call.function.name, content: text };
      messages.push(toolMessage);
      newMessages.push(toolMessage);
    }
  }
  await persist(newMessages);
  return { conversationId, reply: "I ran out of steps before finishing. Ask a narrower question or try again.", steps, proposals };
}
function truncate(text: string, max = 24_000) {
  return text.length > max ? `${text.slice(0, max)}…[truncated ${text.length - max} chars]` : text;
}
export async function applyProposal(owner: string, id: string, actor = "ai") {
  const proposal = await withTx(owner, actor, async (ctx) => (await ctx.db.query("SELECT * FROM tally_ai_proposals WHERE owner_id=$1 AND id=$2", [owner, id])).rows[0], true);
  if (!proposal) fail("not_found", "Proposal not found.", 404);
  if (proposal.status !== "pending") fail("invalid_state", `This proposal is already ${proposal.status}.`, 409);
  const results: Array<{ op: string; ok: boolean; result?: unknown; error?: string }> = [];
  for (const change of proposal.payload.changes as Array<{ op: string; args: unknown }>) {
    try { results.push({ op: change.op, ok: true, result: await runOp(change.op, change.args, { owner, actor }) }); }
    catch (error) { results.push({ op: change.op, ok: false, error: error instanceof Error ? error.message : String(error) }); }
  }
  const status = results.every((r) => r.ok) ? "applied" : "pending";
  await withTx(owner, actor, (ctx) => ctx.db.query("UPDATE tally_ai_proposals SET status=$3, result=$4, updated_at=now() WHERE owner_id=$1 AND id=$2", [owner, id, status, JSON.stringify(results)]));
  return { id, status, results };
}
export async function rejectProposal(owner: string, id: string) {
  await withTx(owner, "ai", (ctx) => ctx.db.query("UPDATE tally_ai_proposals SET status='rejected', updated_at=now() WHERE owner_id=$1 AND id=$2 AND status='pending'", [owner, id]));
  return { id, status: "rejected" };
}
export async function listConversations(owner: string) {
  return withTx(owner, "ai", async (ctx) => (await ctx.db.query("SELECT id, title, created_at, updated_at FROM tally_ai_conversations WHERE owner_id=$1 ORDER BY updated_at DESC LIMIT 50", [owner])).rows.map((r) => ({ id: r.id, title: r.title, createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString() })), true);
}
export async function getConversation(owner: string, id: string) {
  return withTx(owner, "ai", async (ctx) => {
    const msgs = await ctx.db.query("SELECT id, seq, role, content, tool_calls, name, created_at FROM tally_ai_messages WHERE owner_id=$1 AND conversation_id=$2 ORDER BY seq", [owner, id]);
    const props = await ctx.db.query("SELECT id, payload, status, result, created_at FROM tally_ai_proposals WHERE owner_id=$1 AND conversation_id=$2 ORDER BY created_at", [owner, id]);
    return {
      id,
      messages: msgs.rows.filter((m) => m.role === "user" || (m.role === "assistant" && m.content)).map((m) => ({ id: m.id, role: m.role, content: m.content, createdAt: new Date(m.created_at).toISOString() })),
      toolCalls: msgs.rows.filter((m) => m.role === "assistant" && m.tool_calls).flatMap((m) => (m.tool_calls as any[]).map((c) => c.function?.name)).filter(Boolean),
      proposals: props.rows.map((p) => ({ id: p.id, summary: p.payload?.summary ?? "", changes: p.payload?.changes ?? [], status: p.status, result: p.result, createdAt: new Date(p.created_at).toISOString() })),
    };
  }, true);
}
export async function deleteConversation(owner: string, id: string) {
  await withTx(owner, "ai", (ctx) => ctx.db.query("DELETE FROM tally_ai_conversations WHERE owner_id=$1 AND id=$2", [owner, id]));
  return { deleted: true };
}
