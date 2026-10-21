import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { Plus } from "lucide-react";
import { useOp } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Panel, Button, Spinner, ErrorNote, Money, Pill, Empty } from "@/components/ui/primitives";
import { AccountSheet } from "@/components/account-sheet";
import { TYPE_LABEL, fmtDate } from "@/components/format";
import type { AccountView } from "@/lib/core/ledger.server";
import { formatMoney } from "@/lib/core/money";

export const Route = createFileRoute("/accounts")({ component: AccountsPage });
const GROUPS: Array<{ title: string; types: string[] }> = [{ title: "Bank & cash", types: ["bank", "cash"] }, { title: "Investments", types: ["investment"] }, { title: "Credit cards", types: ["credit_card"] }, { title: "Loans", types: ["loan"] }];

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
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="font-display text-3xl font-semibold">Accounts</h1><p className="text-sm text-muted">Assets {formatMoney(assets, currency, { compact: true })} · Debts {formatMoney(debts, currency, { compact: true })} · Net {formatMoney(assets - debts, currency, { compact: true })}</p></div>
        <Button variant="primary" onClick={() => setOpen(true)}><Plus className="size-4" /> Add account</Button>
      </header>
      {!live.length ? <Empty title="No accounts yet" hint="Add your bank accounts, credit cards, loans and investment accounts." action={<Button variant="primary" onClick={() => setOpen(true)}>Add account</Button>} /> : null}
      {GROUPS.map((g) => {
        const items = all.filter((a) => g.types.includes(a.type) && (showArchived || !a.archived));
        if (!items.length) return null;
        const total = items.filter((a) => !a.archived).reduce((s, a) => s + (a.type === "investment" && a.marketValueMinor !== null ? a.marketValueMinor : a.balanceMinor), 0);
        return (
          <Panel key={g.title} title={g.title} action={<Money minor={total} currency={currency} tone="none" className="font-display text-lg font-semibold" />}>
            <ul className="divide-y divide-line">
              {items.map((a) => (
                <li key={a.id}>
                  <Link to="/accounts/$id" params={{ id: a.id }} className="flex items-center gap-3 py-3 row-hover -mx-2 px-2 rounded-lg">
                    <span className="grid size-9 shrink-0 place-items-center rounded-lg text-sm font-semibold text-accent-fg" style={{ background: a.color ?? "var(--accent)" }}>{a.name.slice(0, 1)}</span>
                    <div className="min-w-0 flex-1"><p className="font-medium truncate">{a.name}{a.archived ? <Pill className="ml-2">archived</Pill> : null}{!a.openingKnown ? <Pill tone="warn" className="ml-2">no opening balance</Pill> : null}</p><p className="text-xs text-muted">{TYPE_LABEL[a.type]}{a.institution ? ` · ${a.institution}` : ""}{a.lastFour ? ` ••${a.lastFour}` : ""}{a.lastActivity ? ` · last ${fmtDate(a.lastActivity)}` : ""}</p></div>
                    <div className="text-right">
                      <Money minor={a.type === "investment" && a.marketValueMinor !== null ? a.marketValueMinor : a.balanceMinor} currency={currency} tone="none" className={`font-semibold ${a.liability && a.balanceMinor > 0 ? "text-expense" : ""}`} />
                      {a.type === "investment" && a.marketValueMinor !== null ? <p className="text-xs text-muted">invested {formatMoney(a.balanceMinor, currency, { compact: true })}</p> : null}
                      {a.type === "credit_card" && a.cardTerms?.creditLimitMinor ? <p className="text-xs text-muted">{Math.round((a.balanceMinor / a.cardTerms.creditLimitMinor) * 100)}% of limit</p> : null}
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        );
      })}
      {all.some((a) => a.archived) ? <button className="text-sm text-muted underline self-start" onClick={() => setShowArchived((v) => !v)}>{showArchived ? "Hide" : "Show"} archived accounts</button> : null}
      <AccountSheet open={open} onOpenChange={setOpen} />
    </div>
  );
}
