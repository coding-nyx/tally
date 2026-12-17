import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { Check, Copy, Trash2, Plus, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { useOp, useAction, apiBase } from "@/lib/api";
import { usePrefs, setPrefs } from "@/lib/prefs";
import { Panel, Button, Field, Input, Select, Spinner, Pill, Segmented, Progress, PageHeader, Switch } from "@/components/ui/primitives";
import { formatMoney, parseMoneyInput, minorToInput } from "@/lib/core/money";
import { recurringTemplateAmountMinor } from "@/lib/core/projections";
import { monthKey, shiftMonth } from "@/lib/core/dates";
import { fmtMonth, fmtDate, KIND_LABEL } from "@/components/format";
import type { Category, Rule } from "@/lib/core/categories.server";
import type { AccountView } from "@/lib/core/ledger.server";

const TABS = ["general", "categories", "budgets", "rules", "recurring", "assistant", "connect", "data"] as const;
type Tab = (typeof TABS)[number];
export const Route = createFileRoute("/settings")({ validateSearch: z.object({ tab: z.enum(TABS).optional() }), component: SettingsPage });
const LABEL: Record<Tab, string> = { general: "General", categories: "Categories", budgets: "Budgets", rules: "Rules & payees", recurring: "Recurring", assistant: "Assistant", connect: "MCP & API", data: "Data" };

function SettingsPage() {
  const s = Route.useSearch();
  const navigate = useNavigate({ from: "/settings" });
  const tab: Tab = s.tab ?? "general";
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Settings" subtitle="Display preferences, categories, monthly budgets, rules, recurring schedules and integrations." />
      <div role="tablist" aria-label="Tally settings sections" className="flex overflow-x-auto no-scrollbar whitespace-nowrap gap-1 border-b border-line -mx-1 px-1">{TABS.map((t) => <button key={t} type="button" role="tab" aria-selected={tab === t} className={`px-3 py-2 text-sm font-medium border-b-2 -mb-px shrink-0 transition-colors ${tab === t ? "border-accent text-ink" : "border-transparent text-muted hover:text-ink"}`} onClick={() => navigate({ search: { tab: t }, replace: true })}>{LABEL[t]}</button>)}</div>
      {tab === "general" ? <General /> : tab === "categories" ? <Categories /> : tab === "budgets" ? <Budgets /> : tab === "rules" ? <Rules /> : tab === "recurring" ? <Recurring /> : tab === "assistant" ? <Assistant /> : tab === "connect" ? <Connect /> : <Data />}
    </div>
  );
}
function CopyCodeBlock({ label, value, pre }: { label: string; value: string; pre?: boolean }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success(`Copied ${label}`);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Unable to copy to clipboard");
    }
  };
  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <p className="font-mono-label text-[11px] font-medium text-muted">{label}</p>
        <Button size="sm" variant="ghost" className="!min-h-6 !px-2 text-xs" onClick={() => void handleCopy()}>
          {copied ? <Check className="size-3 text-income" /> : <Copy className="size-3" />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      {pre ? (
        <pre className="rounded-md border border-line bg-subtle p-3 font-mono text-xs whitespace-pre-wrap break-all leading-relaxed">
          {value}
        </pre>
      ) : (
        <code className="block rounded-md border border-line bg-subtle px-3 py-2 font-mono text-xs break-all">
          {value}
        </code>
      )}
    </div>
  );
}

function General() {
  const { currency, theme } = usePrefs();
  const settings = useOp<any>("get_settings", {});
  const save = useAction("update_settings", { success: "Saved" });
  const goal = useAction("set_savings_goal", { success: "Goal saved" });
  const [goalName, setGoalName] = useState<string | null>(null); const [goalTarget, setGoalTarget] = useState<string | null>(null);
  if (settings.isLoading) return <Spinner />;
  const g = settings.data?.savingsGoal?.[currency];
  const includeLoans = settings.data?.netWorth?.includeLoans ?? false;
  const includeCreditCards = settings.data?.netWorth?.includeCreditCards ?? true;
  const includeInvestments = settings.data?.netWorth?.includeInvestments ?? true;
  return (
    <div className="grid gap-4 md:grid-cols-2 items-start">
      <Panel title="Display">
        <Field label="Appearance">
          <Segmented
            value={theme}
            onChange={(v) => setPrefs({ theme: v })}
            options={[
              { value: "system", label: "System" },
              { value: "light", label: "Paper" },
              { value: "dark", label: "Obsidian" },
              { value: "oled", label: "OLED" },
            ]}
          />
        </Field>
        <Field label="Default currency" className="mt-4" hint="Each currency keeps its own accounts and entries.">
          <Segmented
            value={settings.data?.defaultCurrency ?? "INR"}
            onChange={(v) => {
              save.mutate({ defaultCurrency: v });
              setPrefs({ currency: v });
            }}
            options={[
              { value: "INR", label: "INR ₹" },
              { value: "USD", label: "USD $" },
            ]}
          />
        </Field>
      </Panel>
      <Panel title={`Monthly savings goal (${currency})`} subtitle="Shown on the home page against this month's net.">
        <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); goal.mutate({ currency, name: goalName ?? g?.name ?? "Savings", targetMinor: parseMoneyInput(goalTarget ?? (g ? minorToInput(g.targetMinor) : "0")) ?? 0 }); }}>
          <Field label="Name"><Input value={goalName ?? g?.name ?? ""} onChange={(e) => setGoalName(e.target.value)} placeholder="Emergency fund" /></Field>
          <Field label="Target per month"><Input inputMode="decimal" value={goalTarget ?? (g ? minorToInput(g.targetMinor) : "")} onChange={(e) => setGoalTarget(e.target.value)} /></Field>
          <div className="col-span-2"><Button type="submit" variant="primary" size="sm" loading={goal.isPending}>Save goal</Button></div>
        </form>
      </Panel>
      <Panel title="Net worth" subtitle="Choose which investments and debts are included in your displayed net worth and net worth history." className="md:col-span-2">
        <div className="divide-y divide-line">
          <div className="flex items-center justify-between gap-4 py-3 first:pt-0">
            <div>
              <p className="text-sm font-medium text-ink">Include investments</p>
              <p className="text-xs text-muted">Include investment accounts (FD, gold, mutual funds, stocks, etc.) in net worth and total assets (on by default).</p>
            </div>
            <Switch
              label="Include investments in net worth"
              checked={includeInvestments}
              disabled={save.isPending}
              onCheckedChange={(v) => save.mutate({ netWorth: { includeInvestments: v } })}
            />
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <div>
              <p className="text-sm font-medium text-ink">Include loans</p>
              <p className="text-xs text-muted">Subtract outstanding loan balances from net worth and liabilities (off by default).</p>
            </div>
            <Switch
              label="Include loans in net worth"
              checked={includeLoans}
              disabled={save.isPending}
              onCheckedChange={(v) => save.mutate({ netWorth: { includeLoans: v } })}
            />
          </div>
          <div className="flex items-center justify-between gap-4 py-3 last:pb-0">
            <div>
              <p className="text-sm font-medium text-ink">Include credit card debt</p>
              <p className="text-xs text-muted">Subtract credit card balances from net worth and liabilities (on by default).</p>
            </div>
            <Switch
              label="Include credit card debt in net worth"
              checked={includeCreditCards}
              disabled={save.isPending}
              onCheckedChange={(v) => save.mutate({ netWorth: { includeCreditCards: v } })}
            />
          </div>
        </div>
      </Panel>
    </div>
  );
}
function Categories() {
  const cats = useOp<Category[]>("list_categories", { includeArchived: true });
  const create = useAction("create_category", { success: "Category added" });
  const update = useAction("update_category", { success: "Saved" });
  const merge = useAction("merge_category", { success: "Merged" });
  const [name, setName] = useState(""); const [kind, setKind] = useState<"expense" | "income">("expense"); const [mergeFrom, setMergeFrom] = useState(""); const [mergeInto, setMergeInto] = useState(""); const [confirmMerge, setConfirmMerge] = useState(false);
  if (cats.isLoading) return <Spinner />;
  const list = cats.data ?? [];
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {(["expense", "income"] as const).map((k) => (
        <Panel key={k} title={k === "expense" ? "Expense categories" : "Income categories"}>
          <ul className="divide-y divide-line">{list.filter((c) => c.kind === k).map((c) => <li key={c.id} className="flex items-center gap-2 py-1.5 text-sm"><span className="size-3 shrink-0 rounded-sm" style={{ background: c.color ?? "var(--chart-8)" }} /><input className="flex-1 min-w-0 bg-transparent outline-none" defaultValue={c.name} onBlur={(e) => e.target.value.trim() && e.target.value !== c.name && update.mutate({ id: c.id, name: e.target.value.trim() })} aria-label={`Rename ${c.name}`} />{c.archived ? <Pill>archived</Pill> : null}<Button size="sm" variant="ghost" onClick={() => update.mutate({ id: c.id, archived: !c.archived })}>{c.archived ? "Restore" : "Archive"}</Button></li>)}</ul>
        </Panel>
      ))}
      <Panel title="Add category"><form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { create.mutate({ kind, name: name.trim() }); setName(""); } }}><Field label="Kind"><Select value={kind} onChange={(e) => setKind(e.target.value as any)}><option value="expense">Expense</option><option value="income">Income</option></Select></Field><Field label="Name" className="flex-1 min-w-40"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field><Button type="submit" variant="primary"><Plus className="size-4" /> Add</Button></form></Panel>
      <Panel title="Merge categories" subtitle="Moves every entry, rule and budget, then archives the source."><div className="flex flex-wrap items-end gap-2"><Field label="Merge" className="flex-1 min-w-36"><Select value={mergeFrom} onChange={(e) => { setMergeFrom(e.target.value); setConfirmMerge(false); }}><option value="">Choose…</option>{list.map((c) => <option key={c.id} value={c.id}>{c.kind === "income" ? "↑ " : ""}{c.name}</option>)}</Select></Field><Field label="Into" className="flex-1 min-w-36"><Select value={mergeInto} onChange={(e) => { setMergeInto(e.target.value); setConfirmMerge(false); }}><option value="">Choose…</option>{list.filter((c) => c.id !== mergeFrom && (!mergeFrom || c.kind === list.find((x) => x.id === mergeFrom)?.kind)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>{confirmMerge ? (<div className="flex gap-1.5"><Button variant="danger" loading={merge.isPending} onClick={() => merge.mutate({ fromId: mergeFrom, intoId: mergeInto }, { onSuccess: () => { setMergeFrom(""); setMergeInto(""); setConfirmMerge(false); } })}>Confirm merge</Button><Button variant="ghost" onClick={() => setConfirmMerge(false)}>Cancel</Button></div>) : (<Button variant="danger" disabled={!mergeFrom || !mergeInto} onClick={() => setConfirmMerge(true)}>Merge</Button>)}</div></Panel>
    </div>
  );
}
function Budgets() {
  const { currency } = usePrefs();
  const [month, setMonth] = useState(monthKey());
  const budgets = useOp<any[]>("get_budgets", { currency, month });
  const cats = useOp<Category[]>("list_categories", {});
  const set = useAction("set_budget", { success: "Budget saved" });
  const [adding, setAdding] = useState(""); const [limit, setLimit] = useState(""); const [scope, setScope] = useState<"*" | "month">("*");
  if (budgets.isLoading || cats.isLoading) return <Spinner />;
  const withLimit = (budgets.data ?? []).filter((b) => b.limitMinor);
  const totalLimit = withLimit.reduce((s, b) => s + b.limitMinor, 0), totalSpent = withLimit.reduce((s, b) => s + b.spentMinor, 0);
  return (
    <div className="grid gap-4 md:grid-cols-[1fr_20rem]">
      <Panel title="Budgets" subtitle={`${formatMoney(totalSpent, currency, { compact: true })} of ${formatMoney(totalLimit, currency, { compact: true })} used`} action={<div className="flex items-center gap-1"><Button size="sm" variant="ghost" onClick={() => setMonth(shiftMonth(month, -1))}>‹</Button><span className="text-sm min-w-24 text-center">{fmtMonth(month, "long")}</span><Button size="sm" variant="ghost" onClick={() => setMonth(shiftMonth(month, 1))}>›</Button></div>}>
        {withLimit.length ? <ul className="flex flex-col gap-3">{withLimit.map((b) => <li key={b.categoryId}><div className="flex items-center justify-between gap-2 text-sm mb-1"><span>{b.categoryName}{b.inherited ? <Pill className="ml-2">every month</Pill> : null}</span><span className="flex items-center gap-2 tabular-nums text-muted">{formatMoney(b.spentMinor, currency, { compact: true })} / <input className="w-24 bg-transparent text-right outline-none border-b border-line" defaultValue={minorToInput(b.limitMinor)} onBlur={(e) => { const v = parseMoneyInput(e.target.value); if (v !== null && v !== b.limitMinor) set.mutate({ currency, month: b.inherited ? "*" : month, categoryId: b.categoryId, limitMinor: v }); }} aria-label="Limit" /><Button size="sm" variant="ghost" aria-label="Remove" onClick={() => set.mutate({ currency, month: b.inherited ? "*" : month, categoryId: b.categoryId, limitMinor: null })}><Trash2 className="size-3.5" /></Button></span></div><Progress value={b.spentMinor} max={b.limitMinor} tone={b.spentMinor > b.limitMinor ? "expense" : b.spentMinor >= b.limitMinor * 0.8 ? "warn" : "accent"} /></li>)}</ul> : <p className="text-sm text-muted">No budgets yet.</p>}
        {(budgets.data ?? []).filter((b) => !b.limitMinor).length ? <details className="mt-4"><summary className="text-sm text-muted cursor-pointer">Spending without a budget</summary><ul className="mt-2 text-sm text-muted">{(budgets.data ?? []).filter((b) => !b.limitMinor).map((b) => <li key={b.categoryId} className="flex justify-between"><span>{b.categoryName}</span><span className="tabular-nums">{formatMoney(b.spentMinor, currency)}</span></li>)}</ul></details> : null}
      </Panel>
      <Panel title="Add budget"><form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (adding && parseMoneyInput(limit)) { set.mutate({ currency, month: scope === "*" ? "*" : month, categoryId: adding, limitMinor: parseMoneyInput(limit) }); setLimit(""); } }}><Field label="Category"><Select value={adding} onChange={(e) => setAdding(e.target.value)}><option value="">Choose…</option>{(cats.data ?? []).filter((c) => c.kind === "expense").map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field><Field label="Monthly limit"><Input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} /></Field><Field label="Applies to"><Segmented value={scope} onChange={setScope} options={[{ value: "*", label: "Every month" }, { value: "month", label: fmtMonth(month) }]} /></Field><Button type="submit" variant="primary" loading={set.isPending}>Save</Button></form></Panel>
    </div>
  );
}
function Rules() {
  const { currency } = usePrefs();
  const rules = useOp<Rule[]>("list_rules", { currency });
  const cats = useOp<Category[]>("list_categories", {});
  const accounts = useOp<AccountView[]>("list_accounts", { currency });
  const payees = useOp<any[]>("search_payees", { currency, q: "", limit: 50 });
  const create = useAction("create_rule", { success: "Rule added" });
  const del = useAction("delete_rule", { success: "Rule removed" });
  const apply = useAction<any, any>("apply_rules", { success: (r) => `Re-categorised ${r.changed} of ${r.scanned} ${r.scanned === 1 ? "entry" : "entries"}` });
  const updPayee = useAction("update_payee", { success: "Payee updated" });
  const [pattern, setPattern] = useState(""); const [categoryId, setCategoryId] = useState(""); const [payeeName, setPayeeName] = useState(""); const [transfer, setTransfer] = useState("");
  if (rules.isLoading) return <Spinner />;
  const catName = (id: string | null) => (cats.data ?? []).find((c) => c.id === id)?.name ?? "";
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Panel title="Rules" subtitle="Applied to imports and to the assistant's suggestions. Learned rules are created when you fix a category." action={<Button size="sm" variant="ghost" loading={apply.isPending} onClick={() => apply.mutate({ currency })}><Wand2 className="size-4" /> Apply to uncategorised</Button>}>
        {rules.data?.length ? <ul className="divide-y divide-line text-sm">{rules.data.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-2 py-2"><code className="rounded bg-surface-2 px-1.5 py-0.5 text-xs break-all">{r.pattern}</code><span className="text-muted">→</span><span className="min-w-0 flex-1">{r.categoryId ? catName(r.categoryId) : r.transferAccountId ? `transfer to ${(accounts.data ?? []).find((a) => a.id === r.transferAccountId)?.name ?? "account"}` : ""}{r.payeeName ? ` · ${r.payeeName}` : ""}</span><Pill>{r.source}</Pill><Button size="sm" variant="ghost" aria-label="Delete" onClick={() => del.mutate({ currency, id: r.id })}><Trash2 className="size-3.5" /></Button></li>)}</ul> : <p className="text-sm text-muted">No rules yet. They are learned as you categorise imports.</p>}
        <form className="mt-4 grid grid-cols-2 gap-2" onSubmit={(e) => { e.preventDefault(); if (pattern.trim()) { create.mutate({ currency, pattern: pattern.trim(), categoryId: categoryId || null, payeeName: payeeName || null, transferAccountId: transfer || null }); setPattern(""); setPayeeName(""); } }}>
          <Field label="When description contains" className="col-span-2"><Input value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="swiggy" /></Field>
          <Field label="Category"><Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}><option value="">—</option>{(cats.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.kind === "income" ? "↑ " : ""}{c.name}</option>)}</Select></Field>
          <Field label="Payee name"><Input value={payeeName} onChange={(e) => setPayeeName(e.target.value)} placeholder="Swiggy" /></Field>
          <Field label="Or treat as transfer to" className="col-span-2"><Select value={transfer} onChange={(e) => setTransfer(e.target.value)}><option value="">—</option>{(accounts.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
          <div className="col-span-2"><Button type="submit" variant="primary" size="sm" loading={create.isPending}>Add rule</Button></div>
        </form>
      </Panel>
      <Panel title="Payees" subtitle="Remembered from your entries; defaults pre-fill the entry form.">
        {payees.data?.length ? <ul className="divide-y divide-line text-sm max-h-[32rem] overflow-auto">{payees.data.map((p) => <li key={p.id} className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2 py-2"><span className="flex-1 min-w-0 truncate">{p.name} <span className="text-xs text-faint">×{p.useCount}</span></span><Select value={p.defaultCategoryId ?? ""} onChange={(e) => updPayee.mutate({ currency, id: p.id, defaultCategoryId: e.target.value || null })} className="w-full sm:w-44 !min-h-8 py-1 text-xs"><option value="">No default</option>{(cats.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></li>)}</ul> : <p className="text-sm text-muted">Payees appear as you add entries.</p>}
      </Panel>
    </div>
  );
}
function Recurring() {
  const { currency } = usePrefs();
  const list = useOp<any[]>("list_recurring", { currency, includeInactive: true });
  const accounts = useOp<AccountView[]>("list_accounts", { currency });
  const cats = useOp<Category[]>("list_categories", {});
  const create = useAction("create_recurring", { success: "Scheduled" });
  const update = useAction("update_recurring", { success: "Saved" });
  const del = useAction("delete_recurring", { success: "Removed" });
  const post = useAction("post_recurring", { success: "Posted" });
  const [name, setName] = useState(""); const [kind, setKind] = useState<"expense" | "income" | "transfer">("expense"); const [accountId, setAccountId] = useState(""); const [toId, setToId] = useState(""); const [amount, setAmount] = useState(""); const [categoryId, setCategoryId] = useState(""); const [frequency, setFrequency] = useState("monthly"); const [next, setNext] = useState("");
  if (list.isLoading) return <Spinner />;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Panel title="Recurring entries" subtitle="Rent, SIPs, subscriptions. Due items appear on Home; nothing posts without you.">
        {list.data?.length ? <ul className="divide-y divide-line text-sm">{list.data.map((r) => <li key={r.id} className="flex flex-col gap-2 py-2.5"><div className="min-w-0"><p className="font-medium break-words">{r.name}{!r.active ? <Pill className="ml-2">paused</Pill> : null}</p><p className="text-xs text-muted">{KIND_LABEL[r.template.kind]} · {formatMoney(recurringTemplateAmountMinor(r.template), currency)} · {r.frequency} · next {fmtDate(r.nextDate, true)}</p></div><div className="flex flex-wrap items-center gap-1"><Button size="sm" variant="ghost" onClick={() => post.mutate({ currency, id: r.id })}>Post now</Button><Button size="sm" variant="ghost" onClick={() => post.mutate({ currency, id: r.id, skip: true })}>Skip</Button><Button size="sm" variant="ghost" onClick={() => update.mutate({ currency, id: r.id, active: !r.active })}>{r.active ? "Pause" : "Resume"}</Button><Button size="sm" variant="ghost" aria-label="Delete" onClick={() => del.mutate({ currency, id: r.id })}><Trash2 className="size-3.5" /></Button></div></li>)}</ul> : <p className="text-sm text-muted">Nothing scheduled.</p>}
      </Panel>
      <Panel title="Schedule a new entry"><form className="grid grid-cols-2 gap-2" onSubmit={(e) => { e.preventDefault(); const amountMinor = parseMoneyInput(amount) ?? 0; const template = kind === "transfer" ? { kind, fromAccountId: accountId, toAccountId: toId, amountMinor, date: next, note: name } : { kind, accountId, amountMinor, categoryId: categoryId || undefined, date: next, note: name, payee: name }; create.mutate({ currency, name, template, frequency, nextDate: next }); }}>
        <Field label="Name" className="col-span-2"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Rent" required /></Field>
        <Field label="Kind"><Select value={kind} onChange={(e) => setKind(e.target.value as any)}><option value="expense">Expense</option><option value="income">Income</option><option value="transfer">Transfer</option></Select></Field>
        <Field label="Amount"><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
        <Field label={kind === "transfer" ? "From" : "Account"}><Select value={accountId} onChange={(e) => setAccountId(e.target.value)} required><option value="">Choose…</option>{(accounts.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
        {kind === "transfer" ? <Field label="To"><Select value={toId} onChange={(e) => setToId(e.target.value)} required><option value="">Choose…</option>{(accounts.data ?? []).filter((a) => a.id !== accountId).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field> : <Field label="Category"><Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}><option value="">Default</option>{(cats.data ?? []).filter((c) => c.kind === (kind === "income" ? "income" : "expense")).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>}
        <Field label="Every"><Select value={frequency} onChange={(e) => setFrequency(e.target.value)}><option value="weekly">Week</option><option value="monthly">Month</option><option value="quarterly">Quarter</option><option value="yearly">Year</option></Select></Field>
        <Field label="Starting"><Input type="date" value={next} onChange={(e) => setNext(e.target.value)} required /></Field>
        <div className="col-span-2"><Button type="submit" variant="primary" size="sm" loading={create.isPending}>Schedule</Button></div>
      </form></Panel>
    </div>
  );
}
function Assistant() {
  const settings = useOp<any>("get_settings", {});
  const save = useAction("update_settings", { success: "Saved" });
  const [key, setKey] = useState(""); const [model, setModel] = useState<string | null>(null); const [baseUrl, setBaseUrl] = useState<string | null>(null); const [provider, setProvider] = useState<string | null>(null);
  if (settings.isLoading) return <Spinner />;
  const ai = settings.data.ai;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Panel title="AI provider" subtitle="DeepSeek or any OpenAI-compatible chat completions API. The key is stored on the server, never in the browser.">
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate({ ai: { provider: (provider ?? ai.provider) as any, baseUrl: (baseUrl ?? ai.baseUrl) || undefined, model: (model ?? ai.model) || undefined, ...(key ? { apiKey: key } : {}) } }); setKey(""); }}>
          <Field label="Provider"><Select value={provider ?? ai.provider} onChange={(e) => { setProvider(e.target.value); if (e.target.value === "deepseek") { setBaseUrl("https://api.deepseek.com"); setModel("deepseek-chat"); } }}><option value="deepseek">DeepSeek</option><option value="openai-compatible">OpenAI-compatible</option></Select></Field>
          <Field label="Base URL"><Input value={baseUrl ?? ai.baseUrl} onChange={(e) => setBaseUrl(e.target.value)} /></Field>
          <Field label="Model" hint="DeepSeek: deepseek-chat (fast) or deepseek-reasoner"><Input value={model ?? ai.model} onChange={(e) => setModel(e.target.value)} /></Field>
          <Field label="API key" hint={ai.hasKey ? "A key is saved. Paste a new one to replace it." : "No key saved yet."}><Input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={ai.hasKey ? "••••••••••••" : "sk-…"} autoComplete="off" /></Field>
          <div className="flex gap-2"><Button type="submit" variant="primary" loading={save.isPending}>Save</Button>{ai.hasKey ? <Button type="button" variant="ghost" onClick={() => save.mutate({ ai: { apiKey: null } })}>Remove key</Button> : null}</div>
        </form>
      </Panel>
      <Panel title="What the assistant can see and do"><ul className="list-disc pl-5 text-sm text-muted flex flex-col gap-1"><li>Reads accounts, entries, budgets, cards, loans, investments, imports and pay slips through the same operations the app uses.</li><li>Proposes writes (record an entry, set a budget, fix categories…) as cards you confirm; nothing changes without your click.</li><li>Your ledger data is sent to the configured provider for each question. Use a provider you trust.</li><li>You can also set the key via the TALLY_AI_API_KEY environment variable on the server.</li></ul></Panel>
    </div>
  );
}
function Connect() {
  const [origin, setOrigin] = useState("");
  useEffect(() => { setOrigin(window.location.origin); }, []);
  const base = `${origin || "https://<host>"}${import.meta.env.BASE_URL}`.replace(/\/+$/, "");
  const stdioJson = JSON.stringify(
    {
      mcpServers: {
        tally: {
          command: "node",
          args: ["--experimental-strip-types", "/path/to/tally/scripts/tally-mcp.ts"],
          env: { TALLY_URL: base },
        },
      },
    },
    null,
    2,
  );
  const restExamples = `GET  ${base}/api/v3/ops            # discovery with JSON schemas\nPOST ${base}/api/v3/op/<name>      # body = arguments\nGET  ${base}/api/v3/sync/pull?cursor=0&currency=INR   # incremental sync_seq delta feed\nPOST ${base}/api/v3/files?currency=INR   # raw upload → fileId\nGET  ${base}/api/v3/export.csv?currency=INR&from=2026-01-01`;
  return (
    <div className="grid gap-4 md:grid-cols-2 items-start">
      <Panel title="Tally-only MCP server" subtitle="Isolated Streamable HTTP endpoint for finances only. Keep separate from general coding agents unless explicitly needed.">
        <div className="flex flex-col gap-3.5 text-sm">
          <CopyCodeBlock label="Endpoint" value={`${base}/api/mcp`} />
          <CopyCodeBlock label="Claude Code (Tally only)" value={`claude mcp add --transport http tally ${base}/api/mcp`} pre />
          <CopyCodeBlock label="Standalone Tally stdio relay" value={stdioJson} pre />
          <p className="text-xs text-muted">
            Need opt-in multi-app MCP with an explicit allowlist? Configure <code className="font-mono">hub-mcp</code> on{" "}
            <a href="/almanac/connect" className="text-accent underline">
              /almanac/connect
            </a>
            .
          </p>
          <p className="text-xs text-muted">
            Every operation in the app is a tool (prefixed <code className="font-mono">tally_</code>). Outside the tailnet, set <code className="font-mono">TALLY_ACCESS_TOKENS</code> on the server and send <code className="font-mono">Authorization: Bearer …</code>.
          </p>
        </div>
      </Panel>
      <Panel title="REST API" subtitle="Same operations over JSON.">
        <div className="flex flex-col gap-3">
          <CopyCodeBlock label="Endpoints" value={restExamples} pre />
          <p className="text-xs text-muted">
            Send <code className="font-mono">x-tally-request: 1</code> on writes from a browser; an <code className="font-mono">Idempotency-Key</code> header makes retries safe.
          </p>
        </div>
      </Panel>
    </div>
  );
}
function Data() {
  const { currency } = usePrefs();
  const audit = useOp<any[]>("list_audit", { limit: 100 });
  const status = useOp<any>("get_status", {});
  return (
    <div className="grid gap-4 md:grid-cols-2 items-start">
      <Panel title="Export" subtitle="CSV export for the active currency.">
        <p className="text-sm text-muted mb-3">All entries for the selected currency as CSV. PostgreSQL backups remain the full-fidelity copy (see <code className="font-mono text-xs">deploy/hub/backup-database.sh</code>).</p>
        <a className="btn btn-primary btn-sm" href={`${apiBase()}/export.csv?currency=${currency}`}>Download {currency} CSV</a>
        {status.data ? <p className="mt-3 font-mono-tabular text-xs text-muted">{status.data.accounts} accounts · {status.data.events} journal events · {status.data.imports} imports</p> : null}
      </Panel>
      <Panel title="Recent activity" subtitle="Audit log">
        {audit.isLoading ? (
          <Spinner />
        ) : (
          <ul className="divide-y divide-line text-xs max-h-[28rem] overflow-auto">
            {(audit.data ?? []).map((a) => (
              <li key={a.id} className="grid grid-cols-[1fr_auto_auto] items-center gap-3 py-1.5">
                <span className="font-medium text-ink truncate">{a.action}</span>
                <span className="text-muted truncate max-w-28">{a.actor}</span>
                <span className="font-mono-tabular text-faint whitespace-nowrap">
                  {new Date(a.at).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
