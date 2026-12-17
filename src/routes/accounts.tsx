import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { Plus, ChevronRight, Scale } from "lucide-react";
import { useOp } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Panel, Button, Spinner, ErrorNote, Money, Pill, Empty, Stat, PageHeader, Progress } from "@/components/ui/primitives";
import { AccountSheet } from "@/components/account-sheet";
import { TYPE_LABEL, fmtDate } from "@/components/format";
import type { AccountView } from "@/lib/core/ledger.server";
import { formatMoney } from "@/lib/core/money";

export const Route = createFileRoute("/accounts")({ component: AccountsPage });
const GROUPS: Array<{ title: string; types: string[] }> = [
  { title: "Bank & cash", types: ["bank", "cash"] },
  { title: "Investments", types: ["investment"] },
  { title: "Credit cards", types: ["credit_card"] },
  { title: "Loans", types: ["loan"] },
];

function AccountsPage() {
  const { currency } = usePrefs();
  const accounts = useOp<AccountView[]>("list_accounts", { currency, includeArchived: true });
  const [open, setOpen] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  if (accounts.isLoading) return <Spinner />;
  if (accounts.error) return <ErrorNote error={accounts.error} />;
  const all = accounts.data ?? [];
  const live = all.filter((a) => !a.archived);
  const assets = live.filter((a) => !a.liability).reduce((s, a) => s + (a.type === "investment" && a.marketValueMinor !== null ? a.marketValueMinor : a.balanceMinor), 0);
  const debts = live.filter((a) => a.liability).reduce((s, a) => s + a.balanceMinor, 0);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Accounts"
        subtitle={`${live.length} active account${live.length === 1 ? "" : "s"} · click any account for balance history & forward projections`}
        actions={
          <>
            <Link to="/reconcile" className="btn btn-outline btn-sm"><Scale className="size-4" /> Reconcile balances</Link>
            <Button variant="primary" onClick={() => setOpen(true)}><Plus className="size-4" /> Add account</Button>
          </>
        }
      />
      {live.length ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <Stat label="Total assets" value={formatMoney(assets, currency, { compact: true })} tone="income" sub="Bank, cash & investments" />
          <Stat label="Total liabilities" value={formatMoney(debts, currency, { compact: true })} tone={debts > 0 ? "expense" : "neutral"} sub="Cards + loans (all active)" />
          <div className="col-span-2 sm:col-span-1">
            <Stat label="Net position" value={formatMoney(assets - debts, currency, { compact: true })} sub="All active accounts" />
          </div>
        </div>
      ) : null}
      {!live.length ? <Empty title="No accounts yet" hint="Add your bank accounts, credit cards, loans and investment accounts." action={<Button variant="primary" onClick={() => setOpen(true)}>Add account</Button>} /> : null}
      {GROUPS.map((g) => {
        const items = all.filter((a) => g.types.includes(a.type) && (showArchived || !a.archived));
        if (!items.length) return null;
        const total = items.filter((a) => !a.archived).reduce((s, a) => s + (a.type === "investment" && a.marketValueMinor !== null ? a.marketValueMinor : a.balanceMinor), 0);
        return (
          <Panel key={g.title} title={g.title} action={<Money minor={total} currency={currency} tone="none" className="font-display text-lg font-semibold" />}>
            <ul className="divide-y divide-line">
              {items.map((a) => {
                const displayMinor = a.type === "investment" && a.marketValueMinor !== null ? a.marketValueMinor : a.balanceMinor;
                const utilPct = a.type === "credit_card" && a.cardTerms?.creditLimitMinor ? Math.round((a.balanceMinor / a.cardTerms.creditLimitMinor) * 100) : null;
                const invGain = a.type === "investment" && a.marketValueMinor !== null ? a.marketValueMinor - a.balanceMinor : null;
                return (
                  <li key={a.id}>
                    <Link to="/accounts/$id" params={{ id: a.id }} className="flex items-center gap-3.5 py-3 row-hover -mx-2.5 px-2.5 rounded-xl">
                      <span className="grid size-9 shrink-0 place-items-center rounded-lg text-sm font-semibold text-accent-fg shadow-xs" style={{ background: a.color ?? "var(--accent)" }}>
                        {a.name.slice(0, 1)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="font-medium truncate">
                          {a.name}
                          {a.archived ? <Pill className="ml-2">archived</Pill> : null}
                          {!a.openingKnown ? <Pill tone="warn" className="ml-2">no opening balance</Pill> : null}
                        </p>
                        <p className="text-xs text-muted">
                          {TYPE_LABEL[a.type]}
                          {a.institution ? ` · ${a.institution}` : ""}
                          {a.lastFour ? ` ••${a.lastFour}` : ""}
                          {a.lastActivity ? ` · last ${fmtDate(a.lastActivity)}` : ""}
                        </p>
                        {utilPct !== null && a.cardTerms?.creditLimitMinor ? (
                          <div className="mt-1.5 max-w-52">
                            <div className="flex items-center justify-between gap-2 text-[11px] text-muted tabular-nums mb-1">
                              <span>Credit limit usage</span>
                              <span>{utilPct}% of {formatMoney(a.cardTerms.creditLimitMinor, currency, { compact: true })}</span>
                            </div>
                            <Progress value={a.balanceMinor} max={a.cardTerms.creditLimitMinor} tone={utilPct >= 75 ? "expense" : utilPct >= 40 ? "warn" : "accent"} />
                          </div>
                        ) : null}
                      </div>
                      <div className="text-right shrink-0">
                        <Money minor={displayMinor} currency={currency} tone="none" className={`font-semibold ${a.liability && a.balanceMinor > 0 ? "text-expense" : ""}`} />
                        {invGain !== null ? (
                          <p className={`text-xs tabular-nums whitespace-nowrap ${invGain >= 0 ? "text-income" : "text-expense"}`}>
                            {invGain >= 0 ? "+" : ""}{formatMoney(invGain, currency, { compact: true })} vs cost
                          </p>
                        ) : null}
                        {utilPct !== null ? <p className="text-xs text-muted tabular-nums whitespace-nowrap">{utilPct}% limit used</p> : null}
                        {a.type === "loan" ? <p className="text-xs text-muted whitespace-nowrap">Projection &amp; schedule</p> : null}
                      </div>
                      <ChevronRight className="size-4 text-faint shrink-0" />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </Panel>
        );
      })}
      {all.some((a) => a.archived) ? <button className="text-sm text-muted underline self-start" onClick={() => setShowArchived((v) => !v)}>{showArchived ? "Hide" : "Show"} archived accounts</button> : null}
      <AccountSheet open={open} onOpenChange={setOpen} />
    </div>
  );
}
