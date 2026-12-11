import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { z } from "zod";
import { Upload, FileText } from "lucide-react";
import { useOp, useAction, uploadFile } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Panel, Button, Field, Select, Textarea, Spinner, ErrorNote, Pill, Empty, PageHeader } from "@/components/ui/primitives";
import { fmtDate } from "@/components/format";
import type { AccountView } from "@/lib/core/ledger.server";
import { toast } from "sonner";

export const Route = createFileRoute("/import")({ validateSearch: z.object({ accountId: z.string().optional() }), component: ImportPage });
function ImportPage() {
  const { currency } = usePrefs();
  const s = Route.useSearch();
  const navigate = useNavigate();
  const accounts = useOp<AccountView[]>("list_accounts", { currency });
  const imports = useOp<any[]>("list_imports", { currency, limit: 30 });
  const [accountId, setAccountId] = useState(s.accountId ?? "");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const create = useAction<any, any>("create_import", { invalidate: true, onSuccess: (r) => navigate({ to: "/import/$id", params: { id: r.id } }) });
  const cancel = useAction("cancel_import", { success: "Import discarded" });
  const chosen = accountId || (accounts.data ?? []).find((a) => a.type === "bank")?.id || accounts.data?.[0]?.id || "";
  const start = async (file?: File) => {
    if (!chosen) return toast.error("Add an account first.");
    setBusy(true);
    try {
      if (file) { const up = await uploadFile(file, currency); await create.mutateAsync({ currency, accountId: chosen, fileId: up.id }); }
      else { if (!text.trim()) return toast.error("Paste statement rows first."); await create.mutateAsync({ currency, accountId: chosen, text, fileName: "pasted.csv" }); }
    } catch { /* toast shown by useAction */ } finally { setBusy(false); }
  };
  const drafts = (imports.data ?? []).filter((i) => i.status === "draft");
  const done = (imports.data ?? []).filter((i) => i.status !== "draft");
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Import statements"
        subtitle="Bank or card CSV, selectable-text PDF, or rows pasted from a spreadsheet. Tally detects the format, skips what is already recorded, and suggests categories."
      />
      <Panel>
        <div className="grid gap-3 md:grid-cols-[16rem_1fr]">
          <Field label="Into account"><Select value={chosen} onChange={(e) => setAccountId(e.target.value)}>{(accounts.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}{a.type === "credit_card" ? " (card)" : a.type === "loan" ? " (loan)" : ""}</option>)}</Select></Field>
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2 rounded-xl border-2 border-dashed border-line-strong p-5 justify-center" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) void start(f); }}>
              <Upload className="size-5 text-faint" />
              <span className="text-sm text-muted">Drop a CSV or PDF here, or</span>
              <Button size="sm" variant="primary" loading={busy} onClick={() => fileRef.current?.click()}>Choose file</Button>
              <input ref={fileRef} type="file" accept=".csv,.txt,.pdf,text/csv,application/pdf" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void start(f); e.target.value = ""; }} />
            </div>
            <details><summary className="text-sm text-muted cursor-pointer">Or paste rows</summary><Textarea className="mt-2 font-mono text-xs" rows={6} placeholder={"Date,Description,Debit,Credit,Balance\n01/04/2026,UPI-ZEPTO,450.00,,49550.00"} value={text} onChange={(e) => setText(e.target.value)} /><Button className="mt-2" size="sm" loading={busy} onClick={() => start()}>Parse pasted rows</Button></details>
          </div>
        </div>
      </Panel>
      {imports.isLoading ? <Spinner /> : imports.error ? <ErrorNote error={imports.error} /> : null}
      {drafts.length ? <Panel title="Waiting for review"><ul className="divide-y divide-line">{drafts.map((i) => <li key={i.id} className="flex flex-wrap sm:flex-nowrap items-center gap-3 py-2.5"><FileText className="size-4 text-faint shrink-0" /><div className="min-w-0 flex-1 basis-48"><Link to="/import/$id" params={{ id: i.id }} className="font-medium hover:underline block truncate">{i.fileName ?? "Pasted rows"}</Link><p className="text-xs text-muted">{i.accountName} · {i.rowCount} rows · {i.periodFrom ? `${fmtDate(i.periodFrom)} – ${fmtDate(i.periodTo)}` : "period unknown"} · {i.summary.new} new, {i.summary.duplicate} already recorded, {i.summary.matched} matched{i.summary.error ? `, ${i.summary.error} errors` : ""}</p></div><div className="flex items-center gap-1.5 ml-auto shrink-0"><Link to="/import/$id" params={{ id: i.id }} className="btn btn-primary btn-sm">Review</Link><Button size="sm" variant="ghost" onClick={() => cancel.mutate({ currency, importId: i.id })}>Discard</Button></div></li>)}</ul></Panel> : null}
      {done.length ? <Panel title="History"><ul className="divide-y divide-line">{done.map((i) => <li key={i.id} className="flex items-center gap-3 py-2 text-sm"><div className="min-w-0 flex-1"><Link to="/import/$id" params={{ id: i.id }} className="font-medium hover:underline">{i.fileName ?? "Pasted rows"}</Link><p className="text-xs text-muted">{i.accountName} · {i.periodFrom ? `${fmtDate(i.periodFrom)} – ${fmtDate(i.periodTo)}` : ""} · {i.summary.posted} posted · {i.committedAt ? new Date(i.committedAt).toLocaleDateString("en-IN") : ""}</p></div><Pill tone={i.status === "committed" ? "income" : "neutral"}>{i.status}</Pill>{i.reconciliation ? <Pill tone={i.reconciliation.differenceMinor === 0 ? "income" : "warn"}>{i.reconciliation.differenceMinor === 0 ? "reconciled" : "difference"}</Pill> : null}</li>)}</ul></Panel> : !drafts.length && !imports.isLoading ? <Empty title="No imports yet" hint="Supported: HDFC, ICICI, SBI, Axis, Kotak, Federal/Jupiter, Indian Bank, Amex and generic CSVs. Columns can be mapped by hand when detection fails." /> : null}
    </div>
  );
}
