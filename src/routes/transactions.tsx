import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { z } from "zod";
import { Download, Filter, Trash2 } from "lucide-react";
import { useOp, useAction, apiBase } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Panel, Button, Input, Select, Spinner, ErrorNote, Empty, Money, Field } from "@/components/ui/primitives";
import { TransactionRow } from "@/components/transaction-row";
import { TransactionSheet } from "@/components/transaction-sheet";
import { KIND_LABEL } from "@/components/format";
import type { TransactionView, AccountView } from "@/lib/core/ledger.server";
import type { Category } from "@/lib/core/categories.server";

const search = z.object({ accountId: z.string().optional(), categoryId: z.string().optional(), kind: z.string().optional(), from: z.string().optional(), to: z.string().optional(), q: z.string().optional(), uncategorised: z.coerce.boolean().optional(), page: z.coerce.number().int().min(0).optional() });
export const Route = createFileRoute("/transactions")({ validateSearch: search, component: TransactionsPage });

function TransactionsPage() {
  const { currency } = usePrefs();
  const s = Route.useSearch();
  const navigate = useNavigate({ from: "/transactions" });
  const set = (patch: Partial<z.infer<typeof search>>) => navigate({ search: (prev: Record<string, unknown>) => ({ ...prev, page: 0, ...patch }), replace: true });
  const limit = 50;
  const args = { currency, accountId: s.accountId || undefined, categoryId: s.categoryId || undefined, kind: s.kind || undefined, from: s.from || undefined, to: s.to || undefined, q: s.q || undefined, uncategorised: s.uncategorised || undefined, limit, offset: (s.page ?? 0) * limit };
  const list = useOp<{ items: TransactionView[]; total: number; incomeMinor: number; expenseMinor: number }>("list_transactions", args);
  const accounts = useOp<AccountView[]>("list_accounts", { currency, includeArchived: true });
  const categories = useOp<Category[]>("list_categories", {});
  const [editing, setEditing] = useState<TransactionView | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkCategory, setBulkCategory] = useState("");
  const bulk = useAction("bulk_categorise", { success: "Categories updated", onSuccess: () => setSelected(new Set()) });
  const del = useAction("delete_transaction", { success: "Entry reversed" });
  const [q, setQ] = useState(s.q ?? "");
  const groups = useMemo(() => {
    const map = new Map<string, TransactionView[]>();
    for (const t of list.data?.items ?? []) { const k = t.date; if (!map.has(k)) map.set(k, []); map.get(k)!.push(t); }
    return [...map.entries()];
  }, [list.data]);
  const pages = Math.ceil((list.data?.total ?? 0) / limit);
  const exportHref = `${apiBase()}/export.csv?currency=${currency}${s.from ? `&from=${s.from}` : ""}${s.to ? `&to=${s.to}` : ""}${s.accountId ? `&accountId=${s.accountId}` : ""}`;
  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="font-display text-3xl font-semibold">Transactions</h1>{list.data ? <p className="text-sm text-muted">{list.data.total} entries · in <Money minor={list.data.incomeMinor} currency={currency} tone="none" /> · out <Money minor={list.data.expenseMinor} currency={currency} tone="none" /></p> : null}</div>
        <a href={exportHref} className="btn btn-outline btn-sm"><Download className="size-4" /> Export CSV</a>
      </header>
      <Panel>
        <form className="grid grid-cols-2 gap-2 md:grid-cols-6" onSubmit={(e) => { e.preventDefault(); set({ q }); }}>
          <Field label="Search" className="col-span-2"><Input placeholder="Payee or note" value={q} onChange={(e) => setQ(e.target.value)} onBlur={() => q !== (s.q ?? "") && set({ q })} /></Field>
          <Field label="Account"><Select value={s.accountId ?? ""} onChange={(e) => set({ accountId: e.target.value || undefined })}><option value="">All</option>{(accounts.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
          <Field label="Category"><Select value={s.categoryId ?? ""} onChange={(e) => set({ categoryId: e.target.value || undefined })}><option value="">All</option>{(categories.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.kind === "income" ? "↑ " : ""}{c.name}</option>)}</Select></Field>
          <Field label="From"><Input type="date" value={s.from ?? ""} onChange={(e) => set({ from: e.target.value || undefined })} /></Field>
          <Field label="To"><Input type="date" value={s.to ?? ""} onChange={(e) => set({ to: e.target.value || undefined })} /></Field>
          <div className="col-span-2 md:col-span-6 flex flex-wrap items-center gap-2 text-sm">
            <Filter className="size-4 text-faint" />
            {Object.entries(KIND_LABEL).filter(([k]) => ["expense", "income", "transfer", "card_payment", "loan_payment", "refund"].includes(k)).map(([k, label]) => <button key={k} type="button" className={`rounded-full border px-2.5 py-0.5 text-xs ${s.kind === k ? "border-accent bg-accent text-accent-fg" : "border-line-strong text-muted"}`} onClick={() => set({ kind: s.kind === k ? undefined : k })}>{label}</button>)}
            <button type="button" className={`rounded-full border px-2.5 py-0.5 text-xs ${s.uncategorised ? "border-accent bg-accent text-accent-fg" : "border-line-strong text-muted"}`} onClick={() => set({ uncategorised: s.uncategorised ? undefined : true })}>Needs category</button>
            {(s.accountId || s.categoryId || s.kind || s.from || s.to || s.q || s.uncategorised) ? <button type="button" className="text-xs text-muted underline ml-auto" onClick={() => { setQ(""); navigate({ search: {}, replace: true }); }}>Clear filters</button> : null}
          </div>
        </form>
      </Panel>
      {selected.size ? (
        <div className="sticky top-14 lg:top-2 z-20 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 shadow-lg">
          <span className="text-sm font-medium">{selected.size} selected</span>
          <Select value={bulkCategory} onChange={(e) => setBulkCategory(e.target.value)} className="max-w-56"><option value="">Set category…</option>{(categories.data ?? []).filter((c) => !c.archived).map((c) => <option key={c.id} value={c.id}>{c.kind === "income" ? "↑ " : ""}{c.name}</option>)}</Select>
          <Button size="sm" variant="primary" disabled={!bulkCategory} loading={bulk.isPending} onClick={() => bulk.mutate({ currency, ids: [...selected], categoryId: bulkCategory, learn: true })}>Apply & remember</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
        </div>
      ) : null}
      {list.isLoading ? <Spinner /> : list.error ? <ErrorNote error={list.error} /> : !groups.length ? <Empty title="No entries match" hint="Adjust the filters or add an entry with A." /> : (
        <Panel className="!p-2 sm:!p-4">
          {groups.map(([date, items]) => (
            <div key={date} className="mb-2">
              <p className="sticky top-0 bg-surface/95 px-2 py-1 text-xs font-medium uppercase tracking-wide text-muted">{new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}</p>
              <ul className="divide-y divide-line px-2">{items.map((t) => <TransactionRow key={t.id} t={t} currency={currency} onClick={() => setEditing(t)} selected={selected.has(t.id)} onSelect={(v) => setSelected((prev) => { const n = new Set(prev); if (v) n.add(t.id); else n.delete(t.id); return n; })} />)}</ul>
            </div>
          ))}
          {pages > 1 ? <div className="flex items-center justify-between px-2 pt-2 text-sm"><Button size="sm" variant="ghost" disabled={(s.page ?? 0) === 0} onClick={() => navigate({ search: (p: any) => ({ ...p, page: (p.page ?? 0) - 1 }) })}>Previous</Button><span className="text-muted">Page {(s.page ?? 0) + 1} of {pages}</span><Button size="sm" variant="ghost" disabled={(s.page ?? 0) + 1 >= pages} onClick={() => navigate({ search: (p: any) => ({ ...p, page: (p.page ?? 0) + 1 }) })}>Next</Button></div> : null}
        </Panel>
      )}
      <TransactionSheet open={!!editing} onOpenChange={(v) => !v && setEditing(null)} edit={editing} />
      {editing && !editing.reversed && editing.kind !== "reversal" ? (
        <div className="fixed bottom-20 right-4 z-[60] lg:bottom-6">
          <Button variant="danger" size="sm" loading={del.isPending} onClick={() => { if (confirm("Reverse this entry? History is kept.")) del.mutate({ currency, id: editing.id }, { onSuccess: () => setEditing(null) }); }}><Trash2 className="size-4" /> Delete entry</Button>
        </div>
      ) : null}
    </div>
  );
}
