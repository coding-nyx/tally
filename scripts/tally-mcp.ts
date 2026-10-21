// Thin stdio ↔ HTTP relay for MCP clients that cannot speak Streamable HTTP directly.
// The real MCP server lives inside the app at <TALLY_URL>/api/mcp; this process forwards tools verbatim.
import { McpServer, fromJsonSchema } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const base = (process.env.TALLY_URL ?? "").trim().replace(/\/+$/, "");
if (!base) { console.error("Set TALLY_URL to the app origin, e.g. https://hub.your-tailnet.ts.net/finance"); process.exit(2); }
const token = process.env.TALLY_ACCESS_TOKEN?.trim();
const endpoint = new URL(`${base}/api/mcp`);
const headers: Record<string, string> = { "x-tally-request": "1", ...(token ? { authorization: `Bearer ${token}` } : {}) };

async function upstream() {
  const client = new Client({ name: "tally-stdio-relay", version: "3.0.0" });
  await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers } }));
  return client;
}
const shared = await upstream().catch((error) => { console.error(`Cannot reach ${endpoint}: ${error instanceof Error ? error.message : error}`); process.exit(1); });
const tools = await shared.listTools();

serveStdio(() => {
  const server = new McpServer({ name: "tally", version: "3.0.0" }, { instructions: "Relay to the Tally finance server. Amounts are integer minor units (₹1 = 100)." });
  for (const tool of tools.tools) {
    server.registerTool(tool.name, { title: tool.title, description: tool.description, inputSchema: fromJsonSchema(tool.inputSchema as any) as any, annotations: tool.annotations }, async (args: unknown) => {
      const result = await shared.callTool({ name: tool.name, arguments: (args ?? {}) as Record<string, unknown> });
      return result as any;
    });
  }
  return server;
}, { onerror: (error) => console.error(error.message) });
