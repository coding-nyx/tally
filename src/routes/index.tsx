import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { ArrowRight, AlertCircle, CalendarClock, ChevronLeft, ChevronRight } from "lucide-react";
import { useOp, useAction } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Panel, Stat, Money, Progress, Spinner, ErrorNote, Empty, Button, Pill, Segmented, Switch } from "@/components/ui/primitives";
import { NetWorthChart, CashflowChart, CategoryDonut, StackedCategoryChart } from "@/components/charts";
import { TransactionRow } from "@/components/transaction-row";
import { TransactionSheet } from "@/components/transaction-sheet";
import { fmtDate, fmtMonth, relativeDays, KIND_LABEL } from "@/components/format";
import { monthKey, shiftMonth, daysBetween, todayISO } from "@/lib/core/dates";
import { formatMoney } from "@/lib/core/money";

export const Route = createFileRoute("/")({ component: HomePage });

function HomePage() {
  const { currency } = usePrefs();
  const [month, setMonth] = useState(monthKey());
  const [spendView, setSpendView] = useState<"month" | "trend">("month");
  const overview = useOp<any>("get_overview", { currency, month });
  const trend = useOp<any>("get_category_trend", { currency, months: 6 }, { enabled: spendView === "trend" });
  const [editing, setEditing] = useState<any>(null);
  const [quickDefaults, setQuickDefaults] = useState<any>(null);
  const post = useAction("post_recurring", { success: "Posted" });
  const recordSub = useAction("record_subscription_charge", { success: "Subscription charge recorded" });
  const saveSettings = useAction("update_settings", {});
  if (overview.isLoading) return <Spinner label="Loading your finances…" />;
  if (overview.error) return <ErrorNote error={overview.error} />;
  const o = overview.data;
  const nw = o.netWorth;
  const ms = o.month_summary;
  const empty = !o.accounts.length;
  const goalPct = o.goal?.targetMinor ? Math.min(100, Math.round((Math.max(0, ms.netMinor) / o.goal.targetMinor) * 100)) : null;
  const grossTotal = nw.assetsMinor + nw.liabilitiesMinor;
  const assetShare = grossTotal > 0 ? Math.round((nw.assetsMinor / grossTotal) * 100) : 100;
  const includeLoans = nw.includeLoans ?? false;
  const includeCreditCards = nw.includeCreditCards ?? true;
  const includeInvestments = nw.includeInvestments ?? true;
  const excludedParts = [
    !includeInvestments && "investments",
    !includeLoans && "loans",
    !includeCreditCards && "card debt",
  ].filter(Boolean) as string[];
  const excludedText =
    excludedParts.length === 1
      ? excludedParts[0]
      : excludedParts.length === 2
        ? `${excludedParts[0]} & ${excludedParts[1]}`
        : excludedParts.length === 3
          ? `${excludedParts[0]}, ${excludedParts[1]} & ${excludedParts[2]}`
          : "";
  const seriesSubtitle = excludedParts.length
    ? includeInvestments
      ? `Excluding ${excludedText} · investments at latest valuation`
      : `Excluding ${excludedText} · month-end cash balances`
    : "Month-end balances with investments at latest valuation";

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-line pb-5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-mono-label text-[11px] font-medium text-faint">Net worth</p>
            <Pill tone="accent">{currency}</Pill>
            {nw.changeMinor !== null ? (
              <Pill tone={nw.changeMinor >= 0 ? "income" : "expense"}>
                <Money minor={nw.changeMinor} currency={currency} sign tone="none" /> MoM
              </Pill>
            ) : null}
          </div>
          <h1 className="font-display text-4xl sm:text-[2.65rem] font-semibold tracking-tight tabular-nums leading-none mt-1.5">
            <Money minor={nw.netMinor} currency={currency} tone="none" />
          </h1>
          {grossTotal > 0 ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
              <span>Assets <strong className="text-ink tabular-nums" data-private-amount>{formatMoney(nw.assetsMinor, currency, { compact: true })}</strong></span>
              <span className="h-1.5 w-24 overflow-hidden rounded-full bg-expense/25 hidden sm:inline-flex">
                <span className="h-full bg-income" style={{ width: `${assetShare}%` }} />
              </span>
              <span>Liabilities <strong className="text-expense tabular-nums" data-private-amount>{formatMoney(nw.liabilitiesMinor, currency, { compact: true })}</strong></span>
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-lg)] border border-line bg-surface px-3.5 py-2 text-xs">
          <span className="font-mono-label text-[11px] font-medium text-muted">Include</span>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <Switch
              label="Include investments in net worth"
              checked={includeInvestments}
              disabled={saveSettings.isPending}
              onCheckedChange={(v) => saveSettings.mutate({ netWorth: { includeInvestments: v } })}
            />
            <span className={includeInvestments ? "font-medium text-ink" : "text-muted"}>Investments</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <Switch
              label="Include card debt in net worth"
              checked={includeCreditCards}
              disabled={saveSettings.isPending}
              onCheckedChange={(v) => saveSettings.mutate({ netWorth: { includeCreditCards: v } })}
            />
            <span className={includeCreditCards ? "font-medium text-ink" : "text-muted"}>Card debt</span>
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <Switch
              label="Include loans in net worth"
              checked={includeLoans}
              disabled={saveSettings.isPending}
              onCheckedChange={(v) => saveSettings.mutate({ netWorth: { includeLoans: v } })}
            />
            <span className={includeLoans ? "font-medium text-ink" : "text-muted"}>Loans</span>
          </label>
        </div>
      </header>

      {empty ? <Empty title="Start by adding your accounts" hint="Add bank accounts, cards, loans and investments, then import a statement or add entries." action={<Link to="/accounts" className="btn btn-primary">Add accounts <ArrowRight className="size-4" /></Link>} /> : null}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Cash & bank" value={formatMoney(nw.cashMinor, currency, { compact: true })} sub="Included in net worth" />
        <Stat
          label="Investments"
          value={formatMoney(nw.investmentsMinor, currency, { compact: true })}
          sub={includeInvestments ? "Included in net worth" : "Excluded from net worth"}
        />
        <Stat
          label="Card debt"
          value={formatMoney(nw.cardsMinor, currency, { compact: true })}
          tone={includeCreditCards && nw.cardsMinor > 0 ? "expense" : "neutral"}
          sub={includeCreditCards ? "Included in net worth" : "Excluded from net worth"}
        />
        <Stat
          label="Loans"
          value={formatMoney(nw.loansMinor, currency, { compact: true })}
          tone={includeLoans && nw.loansMinor > 0 ? "expense" : "neutral"}
          sub={includeLoans ? "Included in net worth" : "Excluded from net worth"}
        />
      </div>

      {o.attention.length ? (
        <div
          className="rounded-[var(--radius-lg)] border px-4 py-3.5"
          style={{
            backgroundColor: "var(--accent-lock-container)",
            borderColor: "var(--accent-lock-border)",
          }}
        >
          <p className="font-mono-label text-[11px] font-semibold mb-1.5" style={{ color: "var(--accent-lock)" }}>
            Needs attention
          </p>
          <ul className="flex flex-col divide-y divide-line/60">
            {o.attention.map((a: any, i: number) => (
              <li key={i} className="py-1.5 first:pt-0 last:pb-0">
                <Link to={a.href as any} className="flex items-center gap-2 text-sm text-ink hover:underline">
                  <AlertCircle className="size-4 shrink-0" style={{ color: "var(--accent-lock)" }} />
                  <span className="flex-1">{a.label}</span>
                  <ArrowRight className="size-3.5 text-faint shrink-0" />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[1.45fr_1fr]">
        <Panel title="Net worth over time" subtitle={seriesSubtitle}>
          <NetWorthChart data={o.series} currency={currency} />
        </Panel>
        <Panel
          title={spendView === "month" ? fmtMonth(month, "long") : "6-month category trend"}
          subtitle={
            spendView === "trend"
              ? "Top spending categories over the last 6 months"
              : ms.savingsRatePct === null
                ? "No income recorded"
                : ms.savingsRatePct < 0
                  ? `Spent ${formatMoney(ms.expenseMinor - ms.incomeMinor, currency, { compact: true })} more than earned`
                  : `${ms.savingsRatePct}% of income saved`
          }
          action={
            <div className="flex flex-wrap items-center gap-1.5">
              <Segmented value={spendView} onChange={setSpendView} options={[{ value: "month", label: "Month" }, { value: "trend", label: "6M trend" }]} />
              {spendView === "month" ? (
                <div className="inline-flex items-center gap-0.5 rounded-lg border border-line bg-surface-2 px-1 py-0.5">
                  <Button size="sm" variant="ghost" className="!min-h-7 !px-1" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month">
                    <ChevronLeft className="size-4" />
                  </Button>
                  <Button size="sm" variant="ghost" className="!min-h-7 !px-1" onClick={() => setMonth(shiftMonth(month, 1))} disabled={month >= monthKey()} aria-label="Next month">
                    <ChevronRight className="size-4" />
                  </Button>
                </div>
              ) : null}
            </div>
          }
        >
          {spendView === "trend" ? (
            trend.isLoading ? (
              <Spinner />
            ) : trend.data?.categories?.length ? (
              <StackedCategoryChart months={trend.data.months} categories={trend.data.categories} series={trend.data.series} currency={currency} height={260} />
            ) : (
              <p className="text-sm text-muted py-8 text-center">Not enough spending history yet.</p>
            )
          ) : (
            <>
              <div className="grid grid-cols-3 gap-2 mb-4 rounded-xl bg-surface-2 p-3 min-w-0">
                <div className="min-w-0">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-muted">Income</p>
                  <p className="font-display text-base sm:text-lg font-semibold tabular-nums text-income break-words">{formatMoney(ms.incomeMinor, currency, { compact: true })}</p>
                  <p className="text-[11px] text-faint">prev {formatMoney(ms.previous.incomeMinor, currency, { compact: true })}</p>
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-muted">Spent</p>
                  <p className="font-display text-base sm:text-lg font-semibold tabular-nums text-expense break-words">{formatMoney(ms.expenseMinor, currency, { compact: true })}</p>
                  <p className="text-[11px] text-faint">prev {formatMoney(ms.previous.expenseMinor, currency, { compact: true })}</p>
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-muted">Net</p>
                  <p className="font-display text-base sm:text-lg font-semibold tabular-nums break-words">{formatMoney(ms.netMinor, currency, { compact: true })}</p>
                </div>
              </div>
              {o.goal ? (
                <div className="mb-4">
                  <div className="flex justify-between text-xs text-muted mb-1">
                    <span>{o.goal.name}</span>
                    <span>{goalPct}% of {formatMoney(o.goal.targetMinor, currency, { compact: true })}</span>
                  </div>
                  <Progress value={Math.max(0, ms.netMinor)} max={o.goal.targetMinor} tone="income" />
                </div>
              ) : null}
              {ms.topCategories.length ? (
                <CategoryDonut
                  data={[
                    ...ms.topCategories.map((c: any) => ({ name: c.name, totalMinor: c.totalMinor, color: c.color })),
                    ...(ms.expenseMinor - ms.topCategories.reduce((s: number, c: any) => s + c.totalMinor, 0) > 0
                      ? [{ name: "Other", totalMinor: ms.expenseMinor - ms.topCategories.reduce((s: number, c: any) => s + c.totalMinor, 0), color: "var(--chart-8)" }]
                      : []),
                  ]}
                  currency={currency}
                  height={185}
                  centerLabel="Spent"
                />
              ) : (
                <p className="text-sm text-muted py-6 text-center">No spending recorded this month.</p>
              )}
              <ul className="mt-2.5 flex flex-col gap-1.5 text-sm">
                {ms.topCategories.slice(0, 5).map((c: any) => (
                  <li key={c.categoryId} className="flex items-center justify-between gap-2">
                    <Link to="/transactions" search={{ categoryId: c.categoryId, from: `${month}-01` }} className="flex items-center gap-2 hover:underline truncate">
                      <span className="size-2.5 rounded-sm shrink-0" style={{ background: c.color ?? "var(--chart-8)" }} />
                      <span className="truncate">{c.name}</span>
                    </Link>
                    <span className="tabular-nums text-muted text-xs sm:text-sm shrink-0">{formatMoney(c.totalMinor, currency)} · {c.sharePct}%</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Panel>
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <Panel title="Cash flow" subtitle="Monthly income vs spending" className="lg:col-span-2">
          <CashflowChart data={o.cashflow} currency={currency} height={215} />
        </Panel>
        <Panel title="Upcoming" subtitle="Next 45 days">
          {o.upcoming.length ? (
            <ul className="flex flex-col divide-y divide-line">
              {o.upcoming.slice(0, 8).map((u: any, i: number) => {
                const days = daysBetween(todayISO(), u.date);
                return (
                  <li key={i} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0 text-sm">
                    <CalendarClock className={`size-4 shrink-0 ${u.overdue ? "text-expense" : "text-faint"}`} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{u.label}</p>
                      <p className="text-xs text-muted">{fmtDate(u.date)} · {relativeDays(days)}{u.meta?.estimate ? " · estimate" : ""}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <Money minor={u.amountMinor} currency={currency} tone="none" className="text-sm font-semibold block" />
                      {u.kind === "recurring" ? (
                        <Button size="sm" variant="ghost" className="mt-0.5" loading={post.isPending} onClick={() => post.mutate({ currency, id: u.refId })}>Post</Button>
                      ) : u.kind === "subscription" && u.refId ? (
                        u.accountId ? (
                          <Button size="sm" variant="ghost" className="mt-0.5 text-accent" loading={recordSub.isPending} onClick={() => recordSub.mutate({ currency, id: u.refId })}>Record</Button>
                        ) : (
                          <Link to="/subscriptions" className="text-xs text-muted hover:underline">Manage</Link>
                        )
                      ) : u.kind === "card_bill" && u.accountId ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="mt-0.5 text-accent"
                          onClick={() => setQuickDefaults({ kind: "card_payment", counterAccountId: u.accountId, amountMinor: u.amountMinor ?? undefined, note: u.label })}
                        >
                          Pay
                        </Button>
                      ) : u.kind === "emi" && u.accountId ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="mt-0.5 text-accent"
                          onClick={() => setQuickDefaults({ kind: "loan_payment", counterAccountId: u.accountId, amountMinor: u.amountMinor ?? undefined, note: u.label })}
                        >
                          Record EMI
                        </Button>
                      ) : u.accountId ? (
                        <Link to="/accounts/$id" params={{ id: u.accountId }} className="text-xs text-muted hover:underline">Open</Link>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-sm text-muted">Nothing due. Card bills, EMIs and recurring entries appear here.</p>
          )}
        </Panel>
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_1.4fr]">
        <Panel title="Budgets" subtitle={fmtMonth(month, "long")} action={<Link to="/settings" search={{ tab: "budgets" }} className="text-sm text-muted hover:underline">Edit</Link>}>
          {o.budgets.filter((b: any) => b.limitMinor).length ? (
            <ul className="flex flex-col gap-3">
              {o.budgets.filter((b: any) => b.limitMinor).map((b: any) => {
                const pct = Math.round((b.spentMinor / b.limitMinor) * 100);
                return (
                  <li key={b.categoryId}>
                    <div className="flex justify-between text-sm mb-1">
                      <span className="font-medium">{b.categoryName}</span>
                      <span className="tabular-nums text-muted text-xs sm:text-sm">{formatMoney(b.spentMinor, currency, { compact: true })} / {formatMoney(b.limitMinor, currency, { compact: true })}</span>
                    </div>
                    <Progress value={b.spentMinor} max={b.limitMinor} tone={pct > 100 ? "expense" : pct >= 80 ? "warn" : "accent"} />
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-sm text-muted">No budgets yet. Set monthly limits per category in Settings.</p>
          )}
        </Panel>
        <Panel title="Recent entries" action={<Link to="/transactions" className="text-sm text-muted hover:underline">All transactions</Link>}>
          {o.recent.length ? (
            <ul className="divide-y divide-line">{o.recent.map((t: any) => <TransactionRow key={t.id} t={t} currency={currency} onClick={() => setEditing(t)} />)}</ul>
          ) : (
            <p className="text-sm text-muted">No entries yet. Press <span className="kbd">A</span> to add one.</p>
          )}
        </Panel>
      </div>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {o.accounts.filter((a: any) => !a.archived).map((a: any) => (
          <Link key={a.id} to="/accounts/$id" params={{ id: a.id }} className="panel row-hover flex items-center gap-3 !py-3.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg text-sm font-semibold text-accent-fg" style={{ background: a.color ?? "var(--accent)" }}>
              {a.name.slice(0, 1)}
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-medium truncate">{a.name}</p>
              <p className="text-xs text-muted">{KIND_LABEL[a.type] ?? a.type.replace("_", " ")}{a.institution ? ` · ${a.institution}` : ""}{a.lastFour ? ` ••${a.lastFour}` : ""}</p>
            </div>
            <div className="text-right shrink-0">
              <Money minor={a.type === "investment" && a.marketValueMinor !== null ? a.marketValueMinor : a.balanceMinor} currency={currency} tone="none" className={`font-semibold ${a.liability && a.balanceMinor > 0 ? "text-expense" : ""}`} />
              {!a.openingKnown ? <div><Pill tone="warn">no opening</Pill></div> : null}
            </div>
          </Link>
        ))}
      </div>
      <TransactionSheet
        open={!!editing || !!quickDefaults}
        onOpenChange={(v) => { if (!v) { setEditing(null); setQuickDefaults(null); } }}
        edit={editing}
        defaults={quickDefaults ?? undefined}
      />
    </div>
  );
}
