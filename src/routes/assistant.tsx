import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Send, Sparkles, Trash2, Check, X, History } from "lucide-react";
import { aiRequest, useOp } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Panel, Button, Textarea, Spinner, Pill, Sheet } from "@/components/ui/primitives";
import { toast } from "sonner";

export const Route = createFileRoute("/assistant")({ component: AssistantPage });
const SUGGESTIONS = [
  "How much did I spend this month, and on what?",
  "Which subscriptions am I paying for?",
  "What's my net worth trend over the last 6 months?",
  "Record ₹450 lunch at Swiggy paid by card yesterday",
  "Which entries still need a category? Suggest categories.",
  "When is my next card bill due and how much?",
];

function AssistantPage() {
  const { currency } = usePrefs();
  const qc = useQueryClient();
  const settings = useOp<any>("get_settings", {});
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const convos = useQuery({ queryKey: ["ai", "conversations"], queryFn: () => aiRequest<any[]>("conversations") });
  const convo = useQuery({ queryKey: ["ai", "conversation", conversationId], queryFn: () => aiRequest<any>(`conversations/${conversationId}`), enabled: !!conversationId });
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState<any[]>([]);
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [convo.data?.messages?.length, pending, busy]);

  const send = async (text: string) => {
    if (!text.trim() || busy) return;
    setPending(text);
    setDraft("");
    setBusy(true);
    setSteps([]);
    try {
      const r = await aiRequest<any>("chat", { method: "POST", body: JSON.stringify({ conversationId: conversationId ?? undefined, message: text, currency }) });
      setConversationId(r.conversationId);
      setSteps(r.steps ?? []);
      await qc.invalidateQueries({ queryKey: ["ai"] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setPending(null);
      setBusy(false);
    }
  };

  const act = async (id: string, action: "apply" | "reject") => {
    try {
      const r = await aiRequest<any>(`proposals/${id}/${action}`, { method: "POST", body: "{}" });
      if (action === "apply") {
        const failed = r.results.filter((x: any) => !x.ok);
        if (failed.length) toast.error(failed.map((f: any) => f.error).join("; "));
        else toast.success("Applied");
      }
      await qc.invalidateQueries();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const deleteConvo = async (id: string) => {
    await aiRequest(`conversations/${id}`, { method: "DELETE" });
    if (conversationId === id) setConversationId(null);
    void qc.invalidateQueries({ queryKey: ["ai"] });
  };

  const startNewChat = () => {
    setConversationId(null);
    setSteps([]);
    setHistoryOpen(false);
  };

  const configured = settings.data?.ai?.hasKey;

  const threadList = (
    <ul className="flex flex-col gap-0.5 overflow-auto">
      {(convos.data ?? []).map((c) => (
        <li key={c.id} className="group flex items-center gap-1">
          <button
            type="button"
            className={`flex-1 truncate rounded-md px-2.5 py-2 text-left text-sm transition-colors ${c.id === conversationId ? "bg-accent-soft text-accent font-medium" : "hover:bg-surface-2"}`}
            onClick={() => {
              setConversationId(c.id);
              setHistoryOpen(false);
            }}
          >
            {c.title}
          </button>
          <button
            type="button"
            className="lg:opacity-0 lg:group-hover:opacity-100 p-1.5 text-faint hover:text-expense transition-opacity"
            aria-label="Delete"
            onClick={() => void deleteConvo(c.id)}
          >
            <Trash2 className="size-3.5" />
          </button>
        </li>
      ))}
      {!convos.data?.length ? <li className="px-2 py-3 text-xs text-muted">No past conversations yet.</li> : null}
    </ul>
  );

  return (
    <div className="grid gap-5 lg:grid-cols-[15rem_1fr] h-[calc(100dvh-11rem)] lg:h-[calc(100dvh-4.5rem)]">
      <aside className="hidden lg:flex flex-col gap-2.5 min-h-0 border-r border-line pr-4">
        <Button variant="outline" size="sm" onClick={startNewChat}>
          <Sparkles className="size-4" /> New chat
        </Button>
        <div className="flex-1 overflow-auto pr-1">{threadList}</div>
      </aside>
      <Panel className="flex flex-col min-h-0">
        <div className="flex lg:hidden items-center justify-between gap-2 pb-3 mb-3 border-b border-line">
          <Button size="sm" variant="outline" onClick={() => setHistoryOpen(true)}>
            <History className="size-4" /> Chats{convos.data?.length ? ` (${convos.data.length})` : ""}
          </Button>
          <Button size="sm" variant="outline" onClick={startNewChat}>
            <Sparkles className="size-4" /> New chat
          </Button>
        </div>
        {!configured && settings.data ? (
          <div
            className="mb-3 rounded-[var(--radius-lg)] border p-3.5 text-sm"
            style={{
              backgroundColor: "var(--accent-lock-container)",
              borderColor: "var(--accent-lock-border)",
            }}
          >
            No AI key yet. Add your DeepSeek (or any OpenAI-compatible) key in{" "}
            <Link to="/settings" search={{ tab: "assistant" }} className="underline text-accent">
              Settings → Assistant
            </Link>
            . Until then the assistant cannot answer.
          </div>
        ) : null}
        <div className="flex-1 overflow-auto flex flex-col gap-3 pr-1 min-h-0">
          {!conversationId && !pending ? (
            <div className="my-auto py-4 text-center">
              <Sparkles className="mx-auto size-8 text-faint" />
              <p className="mt-2 font-display text-xl">Ask anything about your money</p>
              <p className="text-sm text-muted max-w-lg mx-auto mt-1">
                The assistant reads your accounts, entries, cards, loans, investments and pay slips. Changes it suggests are applied only when you confirm.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" className="rounded-full border border-line-strong px-3 py-1.5 text-xs sm:text-sm hover:bg-surface-2 transition-colors" onClick={() => send(s)}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {convo.isLoading ? <Spinner /> : null}
          {(convo.data?.messages ?? []).map((m: any) => <Bubble key={m.id} role={m.role} content={m.content} />)}
          {(convo.data?.proposals ?? []).filter((p: any) => p.status === "pending").map((p: any) => <ProposalCard key={p.id} p={p} onAct={act} />)}
          {pending ? <Bubble role="user" content={pending} /> : null}
          {busy ? <div className="text-sm text-muted flex items-center gap-2"><Spinner label="" />{steps.length ? `Looked at ${steps.length} ${steps.length === 1 ? "item" : "items"}…` : "Thinking…"}</div> : null}
          {steps.length && !busy ? (
            <details className="text-xs text-faint">
              <summary className="cursor-pointer">Used {steps.length} tool call{steps.length > 1 ? "s" : ""}</summary>
              <ul className="mt-1 flex flex-col gap-0.5">
                {steps.map((s, i) => (
                  <li key={i}>
                    <code>{s.tool}</code> {s.ok ? "" : "✗"} <span className="text-faint">{JSON.stringify(s.args).slice(0, 100)}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          <div ref={endRef} />
        </div>
        <form className="mt-3 pt-3 border-t border-line flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void send(draft); }}>
          <Textarea
            rows={1}
            className="h-11 min-h-11 max-h-32 resize-none flex-1 py-2.5"
            placeholder={configured ? "Ask or tell Tally something…" : "Add an API key in Settings first"}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(draft); } }}
            disabled={!configured || busy}
          />
          <Button type="submit" variant="primary" size="icon" className="h-11 w-11 shrink-0" aria-label="Send" loading={busy} disabled={!configured || !draft.trim()}>
            <Send className="size-4" />
          </Button>
        </form>
      </Panel>
      <Sheet open={historyOpen} onOpenChange={setHistoryOpen} title="Conversations">
        <div className="flex flex-col gap-3">
          <Button variant="primary" size="sm" onClick={startNewChat}>
            <Sparkles className="size-4" /> Start new chat
          </Button>
          <div className="max-h-[55vh] overflow-auto">{threadList}</div>
        </div>
      </Sheet>
    </div>
  );
}

function Bubble({ role, content }: { role: string; content: string }) {
  return (
    <div
      className={`max-w-[88%] sm:max-w-[82%] rounded-2xl px-3.5 py-2.5 text-sm ${role === "user" ? "self-end bg-accent text-accent-fg" : "self-start bg-surface-2 border border-line prose-chat"}`}
      dangerouslySetInnerHTML={role === "user" ? undefined : { __html: renderMarkdown(content) }}
    >
      {role === "user" ? content : undefined}
    </div>
  );
}

function ProposalCard({ p, onAct }: { p: any; onAct: (id: string, a: "apply" | "reject") => void }) {
  return (
    <div className="self-start max-w-[92%] rounded-2xl border border-accent/40 bg-accent-soft/50 p-3.5 text-sm">
      <p className="font-medium flex items-center gap-2">
        <Sparkles className="size-4" /> Proposed change <Pill tone="accent">{p.changes.length} action{p.changes.length > 1 ? "s" : ""}</Pill>
      </p>
      <p className="mt-1">{p.summary}</p>
      <ul className="mt-2 flex flex-col gap-1 text-xs text-muted">
        {p.changes.map((c: any, i: number) => (
          <li key={i}>
            <code>{c.op}</code> {summarise(c.args)}
          </li>
        ))}
      </ul>
      <div className="mt-2.5 flex gap-2">
        <Button size="sm" variant="primary" onClick={() => onAct(p.id, "apply")}>
          <Check className="size-4" /> Apply
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onAct(p.id, "reject")}>
          <X className="size-4" /> Dismiss
        </Button>
      </div>
    </div>
  );
}

function summarise(args: any) {
  const t = args?.transaction ?? args;
  const parts: string[] = [];
  for (const [k, v] of Object.entries(t ?? {})) {
    if (v === undefined || v === null || k === "currency") continue;
    parts.push(`${k}: ${typeof v === "number" && /Minor$/.test(k) ? (v / 100).toLocaleString("en-IN") : typeof v === "object" ? JSON.stringify(v) : String(v)}`);
  }
  return parts.join(" · ").slice(0, 240);
}

/** Minimal safe markdown: escapes HTML, then supports **bold**, `code`, bullet lists, tables and paragraphs. */
function renderMarkdown(src: string) {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (s: string) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");
  const lines = src.split(/\r?\n/);
  let html = "",
    list: string | null = null,
    table: string[][] = [];
  const flushList = () => {
    if (list) {
      html += `</${list}>`;
      list = null;
    }
  };
  const flushTable = () => {
    if (table.length) {
      const [head, ...body] = table;
      html += `<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
      table = [];
    }
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line.trim().slice(1, -1).split("|").map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      table.push(cells);
      continue;
    } else flushTable();
    const bullet = /^\s*[-*•]\s+(.*)/.exec(line);
    const num = /^\s*\d+[.)]\s+(.*)/.exec(line);
    if (bullet || num) {
      const kind = bullet ? "ul" : "ol";
      if (list !== kind) {
        flushList();
        html += `<${kind}>`;
        list = kind;
      }
      html += `<li>${inline((bullet ?? num)![1])}</li>`;
      continue;
    }
    flushList();
    if (!line.trim()) continue;
    const h = /^#{1,3}\s+(.*)/.exec(line);
    html += h ? `<p><strong>${inline(h[1])}</strong></p>` : `<p>${inline(line)}</p>`;
  }
  flushList();
  flushTable();
  return html;
}
