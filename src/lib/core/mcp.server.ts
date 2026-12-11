import { McpServer, createMcpHandler, type McpHttpHandler } from "@modelcontextprotocol/server";
import { opList, runOp } from "./ops.ts";
import { AppError } from "./errors.ts";
import type { Principal } from "./auth.server.ts";

const INSTRUCTIONS = `Tally is a personal finance ledger (INR and USD books kept separately). Amounts are integer minor units: ₹1 = 100. Debt on cards and loans is a positive balance. Transfers and card payments are not spending.
Start with tally_get_overview or tally_list_accounts to learn account ids and categories (tally_list_categories). Record money with tally_create_transaction. Before recording, tally_find_duplicates avoids double entry. Import statements with tally_create_import (pass CSV text), review with tally_get_import includeRows=true, adjust with tally_decide_import_rows, then tally_commit_import.
Track recurring bills with tally_list_subscriptions / tally_create_subscription / tally_record_subscription_charge, reconcile real-world balances with tally_diagnose_reconciliation / tally_apply_reconciliation, and trace multi-hop fund movements or pass-through/family repayments with tally_get_money_flow, tally_list_money_flows, tally_create_money_flow, tally_add_money_flow_link, and tally_update_money_flow.`;

function buildServer(principal: Principal) {
  const server = new McpServer({ name: "tally", version: "3.0.0" }, { instructions: INSTRUCTIONS });
  for (const o of opList()) {
    server.registerTool(
      `tally_${o.name}`,
      {
        title: o.title,
        description: o.description,
        inputSchema: o.input as any,
        annotations: { readOnlyHint: o.effect === "read", destructiveHint: !!o.destructive, idempotentHint: o.effect === "read", openWorldHint: false },
      },
      async (args: unknown) => {
        try {
          const result = await runOp(o.name, args ?? {}, { owner: principal.owner, actor: `mcp:${principal.actor}` });
          const text = JSON.stringify(result ?? null);
          return { content: [{ type: "text" as const, text: text.length > 60_000 ? `${text.slice(0, 60_000)}…[truncated]` : text }], structuredContent: result && typeof result === "object" && !Array.isArray(result) ? (result as Record<string, unknown>) : { result } };
        } catch (error) {
          const message = error instanceof AppError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error);
          return { content: [{ type: "text" as const, text: message }], isError: true };
        }
      },
    );
  }
  return server;
}
const handlers = new Map<string, McpHttpHandler>();
/** One stateless handler per principal identity; each HTTP request gets a fresh server from the factory. */
export function mcpHandler(principal: Principal) {
  const key = `${principal.owner}:${principal.actor}`;
  let handler = handlers.get(key);
  if (!handler) {
    handler = createMcpHandler(() => buildServer(principal), { legacy: "stateless", responseMode: "auto" });
    handlers.set(key, handler);
    if (handlers.size > 64) { const first = handlers.keys().next().value!; handlers.get(first)?.close(); handlers.delete(first); }
  }
  return handler;
}
