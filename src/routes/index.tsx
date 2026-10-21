import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { ArrowRight, AlertCircle, CalendarClock } from "lucide-react";
import { useOp, useAction } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Panel, Stat, Money, Progress, Spinner, ErrorNote, Empty, Button, Pill } from "@/components/ui/primitives";
import { NetWorthChart, CashflowChart, CategoryDonut } from "@/components/charts";
import { TransactionRow } from "@/components/transaction-row";
import { TransactionSheet } from "@/components/transaction-sheet";
import { fmtDate, fmtMonth, relativeDays, KIND_LABEL } from "@/components/format";
import { monthKey, shiftMonth, daysBetween, todayISO } from "@/lib/core/dates";
import { formatMoney } from "@/lib/core/money";

export const Route = createFileRoute("/")({ component: HomePage });

function HomePage() {
  const { currency } = usePrefs();
  const [month, setMonth] = useState(monthKey());
  const overview = useOp<any>("get_overview", { currency, month });
  const [editing, setEditing] = useState<any>(null);
  const post = useAction("post_recurring", { success: "Posted" });
  if (overview.isLoading) return <Spinner label="Loading your finances…" />;
  if (overview.error) return <ErrorNote error={overview.error} />;
  const o = overview.data;
  const nw = o.netWorth;
  const ms = o.month_summary;
  const empty = !o.accounts.length;
  const goalPct = o.goal?.targetMinor ? Math.min(100, Math.round((Math.max(0, ms.netMinor) / o.goal.targetMinor) * 100)) : null;
  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-muted">Net worth · {currency}</p>
          <h1 className="font-display text-4xl font-semibold tabular-nums leading-none mt-1"><Money minor={nw.netMinor} currency={currency} tone="none" /></h1>
          {nw.changeMinor !== null ? <p className="mt-1.5 text-sm text-muted"><Money minor={nw.changeMinor} currency={currency} sign /> since last month</p> : null}
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="ghost" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month">‹</Button>
          <span className="text-sm font-medium min-w-28 text-center">{fmtMonth(month, "long")}</span>
          <Button size="sm" variant="ghost" onClick={() => setMonth(shiftMonth(month, 1))} disabled={month >= monthKey()} aria-label="Next month">›</Button>
        </div>
      </header>
      {empty ? <Empty title="Start by adding your accounts" hint="Add bank accounts, cards, loans and investments, then import a statement or add entries." action={<Link to="/accounts" className="btn btn-primary">Add accounts <ArrowRight className="size-4" /></Link>} /> : null}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Cash & bank" value={formatMoney(nw.cashMinor, currency, { compact: true })} />
        <Stat label="Investments" value={formatMoney(nw.investmentsMinor, currency, { compact: true })} />
        <Stat label="Card debt" value={formatMoney(nw.cardsMinor, currency, { compact: true })} tone={nw.cardsMinor > 0 ? "expense" : "neutral"} />
        <Stat label="Loans" value={formatMoney(nw.loansMinor, currency, { compact: true })} tone={nw.loansMinor > 0 ? "expense" : "neutral"} />
      </div>
      {o.attention.length ? (
        <Panel title="Needs attention">
          <ul className="flex flex-col divide-y divide-line">
            {o.attention.map((a: any, i: number) => <li key={i} className="py-2 first:pt-0 last:pb-0"><Link to={a.href as any} className="flex items-center gap-2 text-sm hover:underline"><AlertCircle className="size-4 text-amber-600 shrink-0" />{a.label}<ArrowRight className="size-3.5 ml-auto text-faint" /></Link></li>)}
          </ul>
        </Panel>
      ) : null}
      <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        <Panel title="Net worth over time" subtitle="Month-end balances, investments at latest valuation">
          <NetWorthChart data={o.series} currency={currency} />
        </Panel>
        <Panel title={fmtMonth(month, "long")} subtitle={ms.savingsRatePct === null ? "No income recorded" : ms.savingsRatePct < 0 ? `Spent ${formatMoney(ms.expenseMinor - ms.incomeMinor, currency, { compact: true })} more than earned` : `${ms.savingsRatePct}% of income kept`}>
          <div className="grid grid-cols-3 gap-2 mb-4 min-w-0">
            <div><p className="text-xs text-muted">Income</p><p className="font-display text-base sm:text-xl font-semibold tabular-nums text-income truncate">{formatMoney(ms.incomeMinor, currency, { compact: true })}</p><p className="text-xs text-faint">prev {formatMoney(ms.previous.incomeMinor, currency, { compact: true })}</p></div>
            <div><p className="text-xs text-muted">Spent</p><p className="font-display text-base sm:text-xl font-semibold tabular-nums text-expense truncate">{formatMoney(ms.expenseMinor, currency, { compact: true })}</p><p className="text-xs text-faint">prev {formatMoney(ms.previous.expenseMinor, currency, { compact: true })}</p></div>
            <div><p className="text-xs text-muted">Net</p><p className="font-display text-base sm:text-xl font-semibold tabular-nums truncate">{formatMoney(ms.netMinor, currency, { compact: true })}</p></div>
          </div>
          {o.goal ? <div className="mb-4"><div className="flex justify-between text-xs text-muted mb-1"><span>{o.goal.name}</span><span>{goalPct}% of {formatMoney(o.goal.targetMinor, currency, { compact: true })}</span></div><Progress value={Math.max(0, ms.netMinor)} max={o.goal.targetMinor} tone="income" /></div> : null}
          {ms.topCategories.length ? <CategoryDonut data={[...ms.topCategories.map((c: any) => ({ name: c.name, totalMinor: c.totalMinor, color: c.color })), ...(ms.expenseMinor - ms.topCategories.reduce((s: number, c: any) => s + c.totalMinor, 0) > 0 ? [{ name: "Other", totalMinor: ms.expenseMinor - ms.topCategories.reduce((s: number, c: any) => s + c.totalMinor, 0), color: "var(--chart-8)" }] : [])]} currency={currency} height={190} centerLabel="Spent" /> : <p className="text-sm text-muted">No spending recorded this month.</p>}
          <ul className="mt-2 flex flex-col gap-1 text-sm">
            {ms.topCategories.slice(0, 5).map((c: any) => <li key={c.categoryId} className="flex items-center justify-between gap-2"><Link to="/transactions" search={{ categoryId: c.categoryId, from: `${month}-01` }} className="flex items-center gap-2 hover:underline"><span className="size-2.5 rounded-sm" style={{ background: c.color ?? "var(--chart-8)" }} />{c.name}</Link><span className="tabular-nums text-muted">{formatMoney(c.totalMinor, currency)} · {c.sharePct}%</span></li>)}
          </ul>
        </Panel>
      </div>
      <div className="grid gap-5 lg:grid-cols-3">
        <Panel title="Cash flow" subtitle="Income vs spending by month" className="lg:col-span-2"><CashflowChart data={o.cashflow} currency={currency} height={200} /></Panel>
        <Panel title="Upcoming" subtitle="Next 45 days">
          {o.upcoming.length ? (
            <ul className="flex flex-col divide-y divide-line">
              {o.upcoming.slice(0, 8).map((u: any, i: number) => {
                const days = daysBetween(todayISO(), u.date);
                return (
                  <li key={i} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0 text-sm">
                    <CalendarClock className={`size-4 shrink-0 ${u.overdue ? "text-expense" : "text-faint"}`} />
                    <div className="min-w-0 flex-1"><p className="truncate">{u.label}</p><p className="text-xs text-muted">{fmtDate(u.date)} · {relativeDays(days)}{u.meta?.estimate ? " · estimate" : ""}</p></div>
                    <div className="text-right"><Money minor={u.amountMinor} currency={currency} tone="none" className="text-sm" />
                      {u.kind === "recurring" ? <div><Button size="sm" variant="ghost" loading={post.isPending} onClick={() => post.mutate({ currency, id: u.refId })}>Post</Button></div> : u.accountId ? <div><Link to="/accounts/$id" params={{ id: u.accountId }} className="text-xs text-muted hover:underline">Open</Link></div> : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : <p className="text-sm text-muted">Nothing due. Card bills, EMIs and recurring entries appear here.</p>}
        </Panel>
      </div>
      <div className="grid gap-5 lg:grid-cols-[1fr_1.4fr]">
        <Panel title="Budgets" subtitle={fmtMonth(month, "long")} action={<Link to="/settings" search={{ tab: "budgets" }} className="text-sm text-muted hover:underline">Edit</Link>}>
          {o.budgets.filter((b: any) => b.limitMinor).length ? (
            <ul className="flex flex-col gap-3">
              {o.budgets.filter((b: any) => b.limitMinor).map((b: any) => {
                const pct = Math.round((b.spentMinor / b.limitMinor) * 100);
                return <li key={b.categoryId}><div className="flex justify-between text-sm mb-1"><span>{b.categoryName}</span><span className="tabular-nums text-muted">{formatMoney(b.spentMinor, currency, { compact: true })} / {formatMoney(b.limitMinor, currency, { compact: true })}</span></div><Progress value={b.spentMinor} max={b.limitMinor} tone={pct > 100 ? "expense" : pct >= 80 ? "warn" : "accent"} /></li>;
              })}
            </ul>
          ) : <p className="text-sm text-muted">No budgets yet. Set monthly limits per category in Settings.</p>}
        </Panel>
        <Panel title="Recent entries" action={<Link to="/transactions" className="text-sm text-muted hover:underline">All transactions</Link>}>
          {o.recent.length ? <ul className="divide-y divide-line">{o.recent.map((t: any) => <TransactionRow key={t.id} t={t} currency={currency} onClick={() => setEditing(t)} />)}</ul> : <p className="text-sm text-muted">No entries yet. Press <span className="kbd">A</span> to add one.</p>}
        </Panel>
      </div>
      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {o.accounts.filter((a: any) => !a.archived).map((a: any) => (
          <Link key={a.id} to="/accounts/$id" params={{ id: a.id }} className="panel row-hover flex items-center justify-between gap-3 !py-3">
            <div className="min-w-0"><p className="font-medium truncate">{a.name}</p><p className="text-xs text-muted">{KIND_LABEL[a.type] ?? a.type.replace("_", " ")}{a.institution ? ` · ${a.institution}` : ""}{a.lastFour ? ` ••${a.lastFour}` : ""}</p></div>
            <div className="text-right"><Money minor={a.type === "investment" && a.marketValueMinor !== null ? a.marketValueMinor : a.balanceMinor} currency={currency} tone="none" className={`font-semibold ${a.liability && a.balanceMinor > 0 ? "text-expense" : ""}`} />{!a.openingKnown ? <div><Pill tone="warn">no opening</Pill></div> : null}</div>
          </Link>
        ))}
      </div>
      <TransactionSheet open={!!editing} onOpenChange={(v) => !v && setEditing(null)} edit={editing} />
    </div>
  );
}
