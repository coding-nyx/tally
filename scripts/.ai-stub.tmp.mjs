// Fake OpenAI-compatible server: first turn requests a tool call, second turn answers.
import http from "node:http";
let calls = 0;
http.createServer((req, res) => {
  let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => {
    const payload = JSON.parse(body); calls += 1;
    const hasToolResult = payload.messages.some((m) => m.role === "tool");
    const toolNames = (payload.tools ?? []).map((t) => t.function.name);
    const reply = !hasToolResult
      ? { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "get_overview", arguments: JSON.stringify({ currency: "INR" }) } }] }
      : payload.messages.filter((m) => m.role === "tool").length === 1
        ? { role: "assistant", content: null, tool_calls: [{ id: "call_2", type: "function", function: { name: "propose_changes", arguments: JSON.stringify({ summary: "Set a dining budget of ₹6,000", changes: [{ op: "set_budget", args: { currency: "INR", month: "*", categoryId: "expense:Dining", limitMinor: 600000 } }] }) } }] }
        : { role: "assistant", content: `Net worth looked up via tools (${toolNames.length} tools available, call #${calls}). **Proposal created.**\n\n- item one\n- item two` };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: reply }] }));
  });
}).listen(8099, "127.0.0.1", () => console.log("stub up"));
