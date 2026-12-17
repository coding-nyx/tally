import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { z } from "zod";
import { AlertTriangle, Download, Filter, X } from "lucide-react";
import { useOp, useAction, apiBase } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Panel, Button, Input, Select, Spinner, ErrorNote, Empty, Money, Field, PageHeader } from "@/components/ui/primitives";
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
  const invalidDateRange = Boolean(s.from && s.to && s.from > s.to);
  const limit = 50;
  const args = { currency, accountId: s.accountId || undefined, categoryId: s.categoryId || undefined, kind: s.kind || undefined, from: s.from || undefined, to: s.to || undefined, q: s.q || undefined, uncategorised: s.uncategorised || undefined, limit, offset: (s.page ?? 0) * limit };
  const list = useOp<{ items: TransactionView[]; total: number; incomeMinor: number; expenseMinor: number }>("list_transactions", args, { enabled: !invalidDateRange });
  const accounts = useOp<AccountView[]>("list_accounts", { currency, includeArchived: true });
  const categories = useOp<Category[]>("list_categories", {});
  const [editing, setEditing] = useState<TransactionView | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkCategory, setBulkCategory] = useState("");
  const bulk = useAction("bulk_categorise", { success: "Categories updated", onSuccess: () => setSelected(new Set()) });
  const [q, setQ] = useState(s.q ?? "");

  useEffect(() => {
    setQ(s.q ?? "");
  }, [s.q]);

  useEffect(() => {
    const trimmed = q.trim();
    const cur = (s.q ?? "").trim();
    if (trimmed === cur) return;
    const t = setTimeout(() => {
      void set({ q: trimmed || undefined });
    }, 300);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => {
    const map = new Map<string, TransactionView[]>();
    for (const t of list.data?.items ?? []) { const k = t.date; if (!map.has(k)) map.set(k, []); map.get(k)!.push(t); }
    return [...map.entries()];
  }, [list.data]);
  const pages = Math.ceil((list.data?.total ?? 0) / limit);
  const hasFilters = Boolean(s.accountId || s.categoryId || s.kind || s.from || s.to || s.q || s.uncategorised);
  const exportParams = new URLSearchParams({ currency });
  if (s.from) exportParams.set("from", s.from);
  if (s.to) exportParams.set("to", s.to);
  if (s.accountId) exportParams.set("accountId", s.accountId);
  if (s.categoryId) exportParams.set("categoryId", s.categoryId);
  if (s.kind) exportParams.set("kind", s.kind);
  if (s.q?.trim()) exportParams.set("q", s.q.trim());
  if (s.uncategorised) exportParams.set("uncategorised", "true");
  const exportHref = `${apiBase()}/export.csv?${exportParams.toString()}`;
  const exportLabel =
    hasFilters && list.data
      ? `Export CSV (${list.data.total} matching)`
      : list.data
        ? `Export CSV (${list.data.total} all)`
        : "Export CSV";
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Transactions"
        subtitle={
          list.data ? (
            <>
              {list.data.total} {list.data.total === 1 ? "entry" : "entries"} · income <Money minor={list.data.incomeMinor} currency={currency} tone="none" className="font-medium text-income" /> · spending <Money minor={list.data.expenseMinor} currency={currency} tone="none" className="font-medium text-ink" />{" "}
              <span className="text-xs text-faint">(excl. transfers)</span>
            </>
          ) : undefined
        }
        actions={
          invalidDateRange ? (
            <Button size="sm" variant="outline" disabled title="Fix the invalid date range before exporting">
              <Download className="size-4" /> Export CSV
            </Button>
          ) : (
            <a
              href={exportHref}
              className="btn btn-outline btn-sm"
              title={
                hasFilters
                  ? "Downloads all entries matching your current filters (including search, account, category, kind, and date range)"
                  : `Downloads all ${currency} entries`
              }
            >
              <Download className="size-4" /> {exportLabel}
            </a>
          )
        }
      />
      <Panel compact>
        <form className="grid grid-cols-2 gap-2.5 md:grid-cols-6" onSubmit={(e) => { e.preventDefault(); set({ q: q.trim() || undefined }); }}>
          <Field label="Search" className="col-span-2">
            <div className="relative">
              <Input
                placeholder="Payee or note (auto-searches or press Enter)"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onBlur={() => {
                  const trimmed = q.trim();
                  if (trimmed !== (s.q ?? "").trim()) void set({ q: trimmed || undefined });
                }}
                className={q ? "pr-8" : ""}
              />
              {q ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => {
                    setQ("");
                    void set({ q: undefined });
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-faint hover:text-ink"
                >
                  <X className="size-3.5" />
                </button>
              ) : null}
            </div>
          </Field>
          <Field label="Account"><Select value={s.accountId ?? ""} onChange={(e) => set({ accountId: e.target.value || undefined })}><option value="">All</option>{(accounts.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
          <Field label="Category"><Select value={s.categoryId ?? ""} onChange={(e) => set({ categoryId: e.target.value || undefined })}><option value="">All</option>{(categories.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.kind === "income" ? "↑ " : ""}{c.name}</option>)}</Select></Field>
          <Field label="From"><Input type="date" value={s.from ?? ""} max={s.to || undefined} onChange={(e) => set({ from: e.target.value || undefined })} /></Field>
          <Field label="To"><Input type="date" value={s.to ?? ""} min={s.from || undefined} onChange={(e) => set({ to: e.target.value || undefined })} /></Field>
          {invalidDateRange ? (
            <div className="col-span-2 md:col-span-6 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-expense/35 bg-expense/8 px-3 py-2 text-xs text-expense">
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="size-3.5 shrink-0" />
                From date ({s.from}) is after To date ({s.to}). Choose a valid range to view results.
              </span>
              <Button size="sm" variant="outline" type="button" onClick={() => set({ from: s.to, to: s.from })}>
                Swap dates
              </Button>
            </div>
          ) : null}
          <div className="col-span-2 md:col-span-6 flex flex-wrap items-center gap-1.5 pt-1 text-sm">
            <Filter className="size-3.5 text-faint mr-1" />
            {Object.entries(KIND_LABEL).filter(([k]) => ["expense", "income", "transfer", "card_payment", "loan_payment", "refund"].includes(k)).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors ${s.kind === k ? "border-accent bg-accent text-accent-fg" : "border-line-strong text-muted hover:text-ink"}`}
                onClick={() => set({ kind: s.kind === k ? undefined : k })}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              className={`rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors ${s.uncategorised ? "border-accent bg-accent text-accent-fg" : "border-line-strong text-muted hover:text-ink"}`}
              onClick={() => set({ uncategorised: s.uncategorised ? undefined : true })}
            >
              Uncategorised
            </button>
            {hasFilters ? (
              <button type="button" className="text-xs text-muted underline ml-auto" onClick={() => { setQ(""); navigate({ search: {}, replace: true }); }}>Clear filters</button>
            ) : null}
          </div>
        </form>
      </Panel>
      {selected.size ? (
        <div className="sticky top-14 lg:top-2 z-20 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-3.5 py-2.5 shadow-lg">
          <span className="text-sm font-medium">{selected.size} selected</span>
          <Select value={bulkCategory} onChange={(e) => setBulkCategory(e.target.value)} className="max-w-56"><option value="">Set category…</option>{(categories.data ?? []).filter((c) => !c.archived).map((c) => <option key={c.id} value={c.id}>{c.kind === "income" ? "↑ " : ""}{c.name}</option>)}</Select>
          <Button size="sm" variant="primary" disabled={!bulkCategory} loading={bulk.isPending} onClick={() => bulk.mutate({ currency, ids: [...selected], categoryId: bulkCategory, learn: true })}>Apply &amp; remember</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
        </div>
      ) : null}
      {invalidDateRange ? (
        <Empty
          title="Invalid date range"
          hint="The From date is later than the To date. Swap or adjust the dates above to see matching entries."
          action={<Button variant="outline" onClick={() => set({ from: s.to, to: s.from })}>Swap dates</Button>}
        />
      ) : list.isLoading ? <Spinner /> : list.error ? <ErrorNote error={list.error} /> : !groups.length ? <Empty title="No entries match" hint="Adjust the filters or add an entry with A." /> : (
        <Panel className="!p-2 sm:!p-4">
          {groups.map(([date, items]) => (
            <div key={date} className="mb-3 last:mb-0">
              <p className="sticky top-0 bg-surface/95 backdrop-blur-xs px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted border-b border-line/60">
                {new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}
              </p>
              <ul className="divide-y divide-line px-2">
                {items.map((t) => (
                  <TransactionRow
                    key={t.id}
                    t={t}
                    currency={currency}
                    perspectiveAccountId={s.accountId || undefined}
                    onClick={() => setEditing(t)}
                    selected={selected.has(t.id)}
                    onSelect={(v) => setSelected((prev) => { const n = new Set(prev); if (v) n.add(t.id); else n.delete(t.id); return n; })}
                  />
                ))}
              </ul>
            </div>
          ))}
          {pages > 1 ? (
            <div className="flex items-center justify-between px-2 pt-3 border-t border-line text-sm">
              <Button size="sm" variant="ghost" disabled={(s.page ?? 0) === 0} onClick={() => navigate({ search: (p: any) => ({ ...p, page: (p.page ?? 0) - 1 }) })}>Previous</Button>
              <span className="text-muted text-xs">Page {(s.page ?? 0) + 1} of {pages}</span>
              <Button size="sm" variant="ghost" disabled={(s.page ?? 0) + 1 >= pages} onClick={() => navigate({ search: (p: any) => ({ ...p, page: (p.page ?? 0) + 1 }) })}>Next</Button>
            </div>
          ) : null}
        </Panel>
      )}
      <TransactionSheet open={!!editing} onOpenChange={(v) => !v && setEditing(null)} edit={editing} />
    </div>
  );
}
