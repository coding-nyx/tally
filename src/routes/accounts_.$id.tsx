import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { ArrowLeft, Pencil, Upload, Archive, ArchiveRestore, AlertTriangle, Sparkles } from "lucide-react";
import { useOp, useAction } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Panel, Button, Spinner, ErrorNote, Money, Stat, Field, Input, Pill, Progress, Sheet, Segmented, PageHeader } from "@/components/ui/primitives";
import { AccountProjectionChart, LoanBreakdownChart, type ProjectionChartPoint } from "@/components/charts";
import { TransactionRow } from "@/components/transaction-row";
import { TransactionSheet } from "@/components/transaction-sheet";
import { AccountSheet } from "@/components/account-sheet";
import { HoldingSheet, ValuationSheet } from "@/components/investment-sheets";
import { ExternalLinksPanel } from "@/components/external-links-panel";
import { TYPE_LABEL, HOLDING_LABEL, fmtDate, relativeDays } from "@/components/format";
import { formatMoney, parseMoneyInput, minorToInput } from "@/lib/core/money";
import { addMonthsAnchored, daysBetween, monthKey, shiftMonth, todayISO } from "@/lib/core/dates";
import { aggregateScheduleBars, simulatePrepayment } from "@/lib/core/loans";
import { buildInvestmentProjection } from "@/lib/core/projections";

export const Route = createFileRoute("/accounts_/$id")({ component: AccountPage });

function AccountPage() {
  const { id } = Route.useParams();
  const { currency } = usePrefs();
  const navigate = useNavigate();
  const detail = useOp<any>("get_account", { currency, accountId: id });
  const [editTx, setEditTx] = useState<any>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [openingOpen, setOpeningOpen] = useState(false);
  const [billOpen, setBillOpen] = useState(false);
  const [termsOpen, setTermsOpen] = useState(false);
  const [holdingOpen, setHoldingOpen] = useState(false);
  const [valuation, setValuation] = useState<any>(null);

  // Projection controls
  const [cashMode, setCashMode] = useState<"scheduled" | "trend">("scheduled");
  const [cashHorizon, setCashHorizon] = useState<"6" | "12">("12");
  const [invHorizon, setInvHorizon] = useState<"12" | "36" | "60">("36");
  const [invRateInput, setInvRateInput] = useState<string | null>(null);
  const [loanHorizon, setLoanHorizon] = useState<"all" | "12" | "36" | "60">("all");
  const [extraMonthly, setExtraMonthly] = useState("");
  const [lumpSum, setLumpSum] = useState("");
  const [scheduleView, setScheduleView] = useState<"remaining" | "contractual">("remaining");

  const archive = useAction("update_account", { success: "Account updated" });
  const data = detail.data;
  const a = data?.account;
  const history = useMemo(() => data?.history ?? [], [data?.history]);
  const recent = data?.recent ?? [];
  const card = data?.card;
  const bills = data?.bills;
  const loan = data?.loan;
  const schedule = data?.schedule ?? [];
  const remainingSchedule = data?.remainingSchedule ?? [];
  const holdings = data?.holdings;
  const projection = data?.projection;
  const lastReconciliation = data?.lastReconciliation ?? null;
  const addDefaults = useMemo(() => (a ? (a.type === "loan" ? { kind: "loan_payment" as const, counterAccountId: a.id } : { kind: "expense" as const, accountId: a.id }) : undefined), [a?.id, a?.type]); // eslint-disable-line react-hooks/exhaustive-deps
  const payCardDefaults = useMemo(() => (a ? { kind: "card_payment" as const, counterAccountId: a.id } : undefined), [a?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const extraMinor = parseMoneyInput(extraMonthly) ?? 0;
  const lumpMinor = parseMoneyInput(lumpSum) ?? 0;

  const prepaymentSim = useMemo(() => {
    if (!a || a.type !== "loan" || !loan?.terms || !loan?.nextEmiDate || a.balanceMinor <= 0) return null;
    if (extraMinor <= 0 && lumpMinor <= 0) return null;
    const anchorDay = Number((loan.terms.firstEmiDate ?? loan.nextEmiDate).slice(8, 10));
    return simulatePrepayment(a.balanceMinor, loan.terms, loan.nextEmiDate, (d, m) => addMonthsAnchored(d, m, anchorDay), extraMinor, lumpMinor);
  }, [a, loan, extraMinor, lumpMinor]);

  const chartConfig = useMemo(() => {
    if (!a || !projection) return null;
    const currentMonth = projection.currentMonth ?? monthKey();
    const basePoints: ProjectionChartPoint[] = projection.points.map((p: any) => ({ ...p }));

    if (a.type === "loan") {
      let pts = basePoints;
      if (prepaymentSim && !prepaymentSim.accelerated.underwater) {
        const accelByMonth = new Map<string, number>();
        accelByMonth.set(currentMonth, a.balanceMinor);
        for (const r of prepaymentSim.accelerated.rows) accelByMonth.set(r.date.slice(0, 7), r.closingMinor);
        const payoffMonth = prepaymentSim.accelerated.payoffDate?.slice(0, 7) ?? null;
        if (prepaymentSim.accelerated.rows.length === 0 && payoffMonth) {
          accelByMonth.set(payoffMonth, 0);
        }
        // If baseline was underwater (so basePoints only contains history), append sampled accelerated future months.
        if (prepaymentSim.baseline.underwater && prepaymentSim.accelerated.rows.length > 0) {
          const existingMonths = new Set(pts.map((p) => p.month));
          const step = prepaymentSim.accelerated.rows.length > 120 ? 3 : 1;
          for (let i = 0; i < prepaymentSim.accelerated.rows.length; i += 1) {
            const r = prepaymentSim.accelerated.rows[i];
            const isLast = i === prepaymentSim.accelerated.rows.length - 1;
            if (i < 12 || isLast || i % step === 0) {
              const m = r.date.slice(0, 7);
              if (!existingMonths.has(m)) {
                existingMonths.add(m);
                pts.push({ month: m, actualMinor: null, projectedMinor: null });
              }
            }
          }
        }
        pts = pts.map((p) => ({
          ...p,
          acceleratedMinor: accelByMonth.get(p.month) ?? (payoffMonth && p.month >= payoffMonth ? 0 : null),
        }));
      }
      if (loanHorizon !== "all") {
        const maxM = shiftMonth(currentMonth, Number(loanHorizon));
        pts = pts.filter((p) => p.month <= maxM);
      }
      const breakdown = prepaymentSim && !prepaymentSim.accelerated.underwater ? aggregateScheduleBars(prepaymentSim.accelerated.rows) : (projection.loanBreakdown ?? []);
      return {
        points: pts,
        breakdown,
        actualLabel: "Outstanding",
        projectedLabel: "Scheduled payoff",
        acceleratedLabel: prepaymentSim ? "With prepayment" : undefined,
        benchmarkLabel: undefined,
        referenceValue: null as number | null,
        referenceLabel: undefined,
      };
    }

    if (a.type === "bank" || a.type === "cash") {
      const maxM = shiftMonth(currentMonth, Number(cashHorizon));
      const pts = basePoints
        .filter((p) => p.month <= maxM)
        .map((p) => ({
          month: p.month,
          actualMinor: p.actualMinor,
          projectedMinor: cashMode === "scheduled" ? p.projectedMinor : p.benchmarkMinor ?? null,
          benchmarkMinor: cashMode === "scheduled" ? p.benchmarkMinor : p.projectedMinor,
        }));
      return {
        points: pts,
        breakdown: [],
        actualLabel: "Balance",
        projectedLabel: cashMode === "scheduled" ? "Scheduled forecast" : "3-month trend",
        benchmarkLabel: cashMode === "scheduled" ? "3-month trend" : "Scheduled forecast",
        acceleratedLabel: undefined,
        referenceValue: pts.some((p) => (p.projectedMinor ?? 0) < 0) ? 0 : null,
        referenceLabel: pts.some((p) => (p.projectedMinor ?? 0) < 0) ? "Zero" : undefined,
      };
    }

    if (a.type === "investment") {
      const defaultRate = (projection.meta?.expectedRateBps ?? 1000) / 100;
      const customPct = invRateInput !== null && invRateInput.trim() !== "" && Number.isFinite(Number(invRateInput)) ? Number(invRateInput) : defaultRate;
      const rateBps = Math.max(-10_000, Math.round(customPct * 100));
      const horizonM = Number(invHorizon);
      const sip = projection.meta?.monthlySipMinor ?? 0;
      const val = a.marketValueMinor ?? a.balanceMinor;
      const cost = (holdings ?? []).reduce((s: number, h: any) => s + (h.latest?.costMinor ?? 0), 0) || a.balanceMinor;
      const rebuilt = buildInvestmentProjection(a.id, history, val, cost, currentMonth, rateBps, sip, horizonM);
      return {
        points: rebuilt.points,
        breakdown: [],
        actualLabel: "Portfolio value",
        projectedLabel: `Projected (${rateBps / 100}% p.a.)`,
        benchmarkLabel: "Invested capital",
        acceleratedLabel: undefined,
        referenceValue: null as number | null,
        referenceLabel: undefined,
      };
    }

    // credit_card
    return {
      points: basePoints,
      breakdown: [],
      actualLabel: "Balance",
      projectedLabel: "Projected balance",
      benchmarkLabel: undefined,
      acceleratedLabel: undefined,
      referenceValue: card?.creditLimitMinor ?? null,
      referenceLabel: card?.creditLimitMinor ? "Credit limit" : undefined,
    };
  }, [a, projection, prepaymentSim, loanHorizon, cashHorizon, cashMode, invHorizon, invRateInput, holdings, history, card]);

  if (detail.isLoading) return <Spinner />;
  if (detail.error) return <ErrorNote error={detail.error} />;

  const liability = a.type === "credit_card" || a.type === "loan";
  const activeScheduleRows = scheduleView === "remaining" && remainingSchedule.length ? remainingSchedule : schedule;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        back={<Link to="/accounts" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" /> Accounts</Link>}
        title={
          <span className="flex items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl text-base font-semibold text-accent-fg shadow-sm" style={{ background: a.color ?? "var(--accent)" }}>
              {a.name.slice(0, 1)}
            </span>
            <span>
              {a.name}
              {a.archived ? <Pill className="ml-2 align-middle">archived</Pill> : null}
            </span>
          </span>
        }
        subtitle={`${TYPE_LABEL[a.type]}${a.institution ? ` · ${a.institution}` : ""}${a.lastFour ? ` ••${a.lastFour}` : ""}`}
        actions={
          <>
            <Button size="sm" variant="primary" onClick={() => setAddOpen(true)}>Add entry</Button>
            <Link to="/import" search={{ accountId: a.id }} className="btn btn-outline btn-sm"><Upload className="size-4" /> Import statement</Link>
            <Button size="sm" variant="ghost" onClick={() => setEditOpen(true)}><Pencil className="size-4" /> Edit</Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => archive.mutate({ currency, accountId: a.id, archived: !a.archived }, { onSuccess: () => a.archived && navigate({ to: "/accounts" }) })}
            >
              {a.archived ? <><ArchiveRestore className="size-4" /> Restore</> : <><Archive className="size-4" /> Archive</>}
            </Button>
          </>
        }
      />

      <div className="grid gap-3 grid-cols-2 md:grid-cols-4">
        <Stat
          label={liability ? "Outstanding" : a.type === "investment" ? "Current value" : "Balance"}
          value={formatMoney(a.type === "investment" && a.marketValueMinor !== null ? a.marketValueMinor : a.balanceMinor, currency)}
          tone={liability && a.balanceMinor > 0 ? "expense" : "neutral"}
          sub={
            a.type === "investment"
              ? `invested ${formatMoney(a.balanceMinor, currency)}`
              : a.opening
                ? `opening ${formatMoney(a.opening.balanceMinor, currency)} on ${fmtDate(a.opening.date, true)}`
                : !liability
                  ? "No opening balance recorded"
                  : undefined
          }
        />
        {card ? (
          <>
            <Stat label="Available credit" value={card.availableMinor !== null ? formatMoney(card.availableMinor, currency) : "—"} sub={card.creditLimitMinor ? `${card.utilisationPct}% of ${formatMoney(card.creditLimitMinor, currency, { compact: true })} limit` : "No limit set"} />
            <Stat
              label="Current bill"
              value={card.latestBill ? formatMoney(card.latestBill.remainingMinor, currency) : "—"}
              sub={card.latestBill ? `${card.latestBill.status === "paid" ? "paid" : `due ${fmtDate(card.latestBill.dueDate)}`} · min ${formatMoney(Math.max(0, card.latestBill.minimumDueMinor - card.latestBill.paidMinor), currency, { compact: true })}` : "No statement recorded"}
              tone={card.latestBill?.status === "overdue" ? "expense" : "neutral"}
            />
            <Stat label="Next statement" value={card.nextStatementDate ? fmtDate(card.nextStatementDate) : "—"} sub={card.nextDueDate ? `due ${fmtDate(card.nextDueDate)}` : "Set statement/due day in Edit"} />
          </>
        ) : null}
        {loan ? (
          <>
            <Stat
              label="Next EMI"
              value={loan.nextEmi ? formatMoney(loan.nextEmi.emiMinor, currency) : "—"}
              sub={
                loan.nextEmiDate && loan.nextEmi
                  ? `${fmtDate(loan.nextEmiDate)} · P ${formatMoney(loan.nextEmi.principalMinor, currency, { compact: true })} + I ${formatMoney(loan.nextEmi.interestMinor, currency, { compact: true })}`
                  : "Set loan terms"
              }
            />
            <Stat label="Interest paid" value={formatMoney(loan.paidInterestMinor, currency)} sub={`${loan.emiCount} EMIs · principal ${formatMoney(loan.paidPrincipalMinor, currency, { compact: true })}`} />
            <Stat
              label="Projected payoff"
              value={loan.underwater ? "EMI too low" : loan.projectedPayoffDate ? fmtDate(loan.projectedPayoffDate, true) : "—"}
              tone={loan.underwater ? "expense" : "neutral"}
              sub={
                loan.underwater
                  ? "EMI does not cover interest"
                  : loan.remainingEmis !== null
                    ? `${loan.remainingEmis} EMIs · ${formatMoney(loan.totalInterestRemainingMinor, currency, { compact: true })} interest left`
                    : undefined
              }
            />
          </>
        ) : null}
      </div>

      {loan?.terms ? (
        <Panel title="Loan progress" action={<Button size="sm" variant="ghost" onClick={() => setTermsOpen(true)}>Edit terms</Button>}>
          <Progress value={loan.terms.principalMinor - loan.outstandingMinor} max={loan.terms.principalMinor} tone="income" />
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
            <span>
              <strong className="text-ink">{loan.progressPct}%</strong> repaid · {formatMoney(loan.terms.principalMinor, currency)} at {loan.terms.annualRateBps / 100}% for {loan.terms.tenureMonths} months · EMI {formatMoney(loan.terms.emiMinor, currency)}
              {loan.terms.lender ? ` · ${loan.terms.lender}` : ""}
            </span>
            {loan.nextEmiDate ? <span>Next due {relativeDays(daysBetween(todayISO(), loan.nextEmiDate))}</span> : null}
          </div>
          {loan.underwater ? (
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-expense/30 bg-expense/5 px-3 py-2 text-sm text-expense">
              <AlertTriangle className="size-4 shrink-0" />
              <span>Your monthly EMI is less than or equal to the monthly interest charge. Increase your EMI or make a prepayment to pay down principal.</span>
            </div>
          ) : null}
        </Panel>
      ) : null}

      {a.type === "loan" && !loan?.terms ? (
        <Panel title="Loan terms">
          <p className="text-sm text-muted mb-3">Add principal, interest rate and tenure to enable automatic EMI principal/interest splits, payoff projection charts, and amortisation schedules.</p>
          <Button size="sm" variant="primary" onClick={() => setTermsOpen(true)}>Set loan terms</Button>
        </Panel>
      ) : null}

      <Panel
        title={a.type === "loan" ? "Balance & payoff projection" : a.type === "investment" ? "Value & growth projection" : "Balance & projection"}
        subtitle={
          a.type === "loan"
            ? loan?.terms
              ? "Historical balance and projected payoff path"
              : "Historical balance"
            : a.type === "bank" || a.type === "cash"
              ? `Monthly scheduled net ${formatMoney(projection?.meta?.monthlyNetScheduledMinor ?? 0, currency, { sign: true, compact: true })} · 3M trend ${formatMoney(projection?.meta?.monthlyNetTrendMinor ?? 0, currency, { sign: true, compact: true })}/mo`
              : a.type === "investment"
                ? `Compounded monthly${projection?.meta?.monthlySipMinor ? ` with ${formatMoney(projection.meta.monthlySipMinor, currency, { compact: true })}/mo recurring SIP` : ""}`
                : "Historical utilisation and near-term projection"
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            {a.type === "loan" && loan?.terms ? (
              <Segmented value={loanHorizon} onChange={setLoanHorizon} options={[{ value: "12", label: "1Y" }, { value: "36", label: "3Y" }, { value: "60", label: "5Y" }, { value: "all", label: "Payoff" }]} />
            ) : null}
            {(a.type === "bank" || a.type === "cash") ? (
              <>
                <Segmented value={cashMode} onChange={setCashMode} options={[{ value: "scheduled", label: "Scheduled" }, { value: "trend", label: "Trend" }]} />
                <Segmented value={cashHorizon} onChange={setCashHorizon} options={[{ value: "6", label: "6M" }, { value: "12", label: "12M" }]} />
              </>
            ) : null}
            {a.type === "investment" ? (
              <>
                <div className="flex items-center gap-1.5 text-xs text-muted">
                  <span>Return %</span>
                  <Input
                    inputMode="decimal"
                    className="!w-16 !min-h-8 py-1 text-right text-xs"
                    value={invRateInput ?? String((projection?.meta?.expectedRateBps ?? 1000) / 100)}
                    onChange={(e) => setInvRateInput(e.target.value)}
                    aria-label="Expected annual return percent"
                  />
                </div>
                <Segmented value={invHorizon} onChange={setInvHorizon} options={[{ value: "12", label: "1Y" }, { value: "36", label: "3Y" }, { value: "60", label: "5Y" }]} />
              </>
            ) : null}
          </div>
        }
      >
        {chartConfig ? (
          <AccountProjectionChart
            data={chartConfig.points}
            currency={currency}
            height={250}
            tone={liability ? "expense" : a.type === "investment" ? "income" : "accent"}
            currentMonth={projection?.currentMonth}
            actualLabel={chartConfig.actualLabel}
            projectedLabel={chartConfig.projectedLabel}
            benchmarkLabel={chartConfig.benchmarkLabel}
            acceleratedLabel={chartConfig.acceleratedLabel}
            referenceValue={chartConfig.referenceValue}
            referenceLabel={chartConfig.referenceLabel}
          />
        ) : null}

        {a.type === "loan" && loan?.terms && a.balanceMinor > 0 ? (
          <div className="mt-4 rounded-xl border border-line bg-surface-2/60 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted flex items-center gap-1.5">
                <Sparkles className="size-3.5 text-accent" /> Prepayment simulator
              </p>
              {prepaymentSim && !prepaymentSim.accelerated.underwater ? (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {prepaymentSim.comparable ? (
                    <>
                      <Pill tone="income">Saves {prepaymentSim.monthsSaved} {prepaymentSim.monthsSaved === 1 ? "month" : "months"}</Pill>
                      <Pill tone="income">Saves {formatMoney(prepaymentSim.interestSavedMinor, currency, { compact: true })} interest</Pill>
                    </>
                  ) : !prepaymentSim.accelerated.truncated ? (
                    <Pill tone="income">Payoff in {prepaymentSim.accelerated.months} {prepaymentSim.accelerated.months === 1 ? "month" : "months"}</Pill>
                  ) : null}
                  {prepaymentSim.accelerated.payoffDate ? <span className="text-muted">New payoff: <strong className="text-ink">{fmtDate(prepaymentSim.accelerated.payoffDate, true)}</strong></span> : null}
                </div>
              ) : (
                <span className="text-xs text-muted">Test extra payments to see how much interest &amp; time you save</span>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-[12rem_12rem_auto] gap-2.5 items-end">
              <Field label="Extra monthly EMI">
                <Input inputMode="decimal" placeholder="0.00" value={extraMonthly} onChange={(e) => setExtraMonthly(e.target.value)} className="!min-h-9" />
              </Field>
              <Field label="One-time lump sum">
                <Input inputMode="decimal" placeholder="0.00" value={lumpSum} onChange={(e) => setLumpSum(e.target.value)} className="!min-h-9" />
              </Field>
              {(extraMonthly || lumpSum) ? (
                <Button size="sm" variant="ghost" onClick={() => { setExtraMonthly(""); setLumpSum(""); }}>Reset</Button>
              ) : null}
            </div>
          </div>
        ) : null}

        {!a.opening && !liability && a.type !== "investment" ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            <span>No opening balance: balances show movement only.</span>
            <Button size="sm" onClick={() => setOpeningOpen(true)}>Set opening balance</Button>
          </div>
        ) : (
          <Button size="sm" variant="ghost" className="mt-2" onClick={() => setOpeningOpen(true)}>
            {a.opening ? "Correct opening balance" : "Set opening balance"}
          </Button>
        )}
      </Panel>

      {a.type === "loan" && loan?.terms ? (
        <div className="grid gap-4 lg:grid-cols-[1.05fr_1.25fr]">
          <Panel title="Principal vs interest" subtitle={chartConfig?.breakdown?.[0]?.period.length === 7 ? "Monthly breakdown across remaining EMIs" : "Annual breakdown across remaining EMIs"}>
            {chartConfig?.breakdown?.length ? (
              <LoanBreakdownChart data={chartConfig.breakdown} currency={currency} height={240} />
            ) : (
              <p className="text-sm text-muted">No remaining EMIs to project.</p>
            )}
          </Panel>
          <Panel
            title="Schedule"
            subtitle={scheduleView === "remaining" && remainingSchedule.length ? "Projected from current outstanding" : "Original contractual terms"}
            action={<Segmented value={scheduleView} onChange={setScheduleView} options={[{ value: "remaining", label: "Remaining" }, { value: "contractual", label: "Original" }]} />}
          >
            <div className="max-h-72 overflow-auto rounded-lg border border-line">
              <table className="table">
                <thead>
                  <tr>
                    <th className="whitespace-nowrap">#</th>
                    <th className="whitespace-nowrap">Date</th>
                    <th className="text-right whitespace-nowrap">Principal</th>
                    <th className="text-right whitespace-nowrap">Interest</th>
                    <th className="text-right whitespace-nowrap">Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {activeScheduleRows.map((r: any) => (
                    <tr key={r.n} className={r.date < todayISO() ? "text-muted" : ""}>
                      <td className="tabular-nums whitespace-nowrap">{r.n}</td>
                      <td className="whitespace-nowrap">{fmtDate(r.date, true)}</td>
                      <td className="text-right tabular-nums whitespace-nowrap text-income">{formatMoney(r.principalMinor, currency)}</td>
                      <td className="text-right tabular-nums whitespace-nowrap text-expense">{formatMoney(r.interestMinor, currency)}</td>
                      <td className="text-right tabular-nums whitespace-nowrap font-medium">{formatMoney(r.closingMinor, currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[1fr_1.35fr]">
        {card ? (
          <Panel title="Statements" action={<Button size="sm" variant="ghost" onClick={() => setBillOpen(true)}>Record bill</Button>}>
            {bills?.length ? (
              <div className="overflow-x-auto">
                <table className="table">
                  <thead>
                    <tr>
                      <th className="whitespace-nowrap">Statement</th>
                      <th className="whitespace-nowrap">Due</th>
                      <th className="text-right whitespace-nowrap">Total</th>
                      <th className="text-right whitespace-nowrap">Remaining</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bills.slice(0, 8).map((b: any) => (
                      <tr key={b.id}>
                        <td className="whitespace-nowrap">{fmtDate(b.statementDate, true)}</td>
                        <td className="whitespace-nowrap">{fmtDate(b.dueDate)} <Pill tone={b.status === "overdue" ? "expense" : b.status === "paid" ? "income" : "neutral"} className="ml-1">{b.status}</Pill></td>
                        <td className="text-right tabular-nums whitespace-nowrap">{formatMoney(b.totalDueMinor, currency)}</td>
                        <td className="text-right tabular-nums whitespace-nowrap font-medium">{formatMoney(b.remainingMinor, currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-muted">Record each statement's total and due date, or import the card statement to capture it automatically.</p>
            )}
            {card.latestBill && card.latestBill.remainingMinor > 0 ? (
              <Button className="mt-3" variant="primary" size="sm" onClick={() => setEditTx({ pay: true })}>Pay {formatMoney(card.latestBill.remainingMinor, currency)}</Button>
            ) : null}
          </Panel>
        ) : a.type === "investment" ? (
          <Panel title="Holdings" action={<Button size="sm" variant="ghost" onClick={() => setHoldingOpen(true)}>Add holding</Button>}>
            {holdings?.length ? (
              <ul className="divide-y divide-line">
                {holdings.map((h: any) => (
                  <li key={h.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium truncate">{h.name}</p>
                      <p className="text-xs text-muted">
                        {HOLDING_LABEL[h.type]}
                        {h.expectedRateBps ? ` · ${h.expectedRateBps / 100}% p.a.` : ""}
                        {h.latest ? ` · valued ${fmtDate(h.latest.date)}` : " · no valuation yet"}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <Money minor={h.latest?.valueMinor ?? null} currency={currency} tone="none" className="font-semibold" />
                      {h.gainMinor !== null ? (
                        <p className={`text-xs tabular-nums whitespace-nowrap ${h.gainMinor >= 0 ? "text-income" : "text-expense"}`}>
                          {h.gainMinor >= 0 ? "+" : ""}{formatMoney(h.gainMinor, currency, { compact: true })} ({h.gainPct}%)
                        </p>
                      ) : null}
                      <button className="text-xs text-muted underline" onClick={() => setValuation(h)}>Update value</button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">Add funds, stocks, gold, FDs… and record their value when you check it.</p>
            )}
          </Panel>
        ) : a.type !== "loan" ? (
          <Panel title="At a glance">
            <dl className="grid grid-cols-2 gap-y-2.5 gap-x-4 text-sm">
              <dt className="text-muted">Last activity</dt>
              <dd className="font-medium">{fmtDate(a.lastActivity, true)}</dd>
              <dt className="text-muted">Opening balance</dt>
              <dd className="font-medium tabular-nums">{a.opening ? `${formatMoney(a.opening.balanceMinor, currency)} on ${fmtDate(a.opening.date, true)}` : "Unknown"}</dd>
              <dt className="text-muted">Created</dt>
              <dd className="font-medium">{new Date(a.createdAt).toLocaleDateString("en-IN")}</dd>
              {projection?.meta?.monthlyNetScheduledMinor !== undefined ? (
                <>
                  <dt className="text-muted">Scheduled net / mo</dt>
                  <dd className="font-medium tabular-nums"><Money minor={projection.meta.monthlyNetScheduledMinor} currency={currency} sign /></dd>
                </>
              ) : null}
              <dt className="text-muted">Last reconciled</dt>
              <dd className="font-medium flex items-center gap-2">
                {lastReconciliation ? fmtDate(lastReconciliation.asOf, true) : "Never"}
                <Link to="/reconcile" className="text-xs text-accent hover:underline">Reconcile</Link>
              </dd>
            </dl>
            {a.notes ? <p className="mt-3 pt-3 border-t border-line text-sm text-muted">{a.notes}</p> : null}
          </Panel>
        ) : null}

        <Panel title="Recent activity" className={a.type === "loan" && loan?.terms ? "lg:col-span-2" : ""} action={<Link to="/transactions" search={{ accountId: a.id }} className="text-sm text-muted hover:underline">See all</Link>}>
          {recent.length ? (
            <ul className="divide-y divide-line">
              {recent.map((t: any) => <TransactionRow key={t.id} t={t} currency={currency} perspectiveAccountId={a.id} showAccount={false} onClick={() => setEditTx(t)} />)}
            </ul>
          ) : (
            <p className="text-sm text-muted">No entries yet.</p>
          )}
        </Panel>
      </div>

      <ExternalLinksPanel sourceType="account" sourceId={a.id} />

      <TransactionSheet
        open={addOpen || (!!editTx && !editTx.pay)}
        onOpenChange={(v) => { if (!v) { setAddOpen(false); setEditTx(null); } }}
        edit={editTx && !editTx.pay ? editTx : null}
        defaults={addDefaults}
      />
      <TransactionSheet open={!!editTx?.pay} onOpenChange={(v) => !v && setEditTx(null)} defaults={payCardDefaults} />
      <AccountSheet open={editOpen} onOpenChange={setEditOpen} edit={a} />
      <OpeningSheet open={openingOpen} onOpenChange={setOpeningOpen} account={a} />
      <BillSheet open={billOpen} onOpenChange={setBillOpen} accountId={a.id} />
      <TermsSheet open={termsOpen} onOpenChange={setTermsOpen} accountId={a.id} terms={loan?.terms} outstanding={a.balanceMinor} />
      <HoldingSheet open={holdingOpen} onOpenChange={setHoldingOpen} accountId={a.id} />
      <ValuationSheet open={!!valuation} onOpenChange={(v) => !v && setValuation(null)} holding={valuation} />
    </div>
  );
}

function OpeningSheet({ open, onOpenChange, account }: { open: boolean; onOpenChange: (v: boolean) => void; account: any }) {
  const { currency } = usePrefs();
  const [amount, setAmount] = useState(account.opening ? minorToInput(account.opening.balanceMinor) : "");
  const [date, setDate] = useState(account.opening?.date ?? todayISO());
  const act = useAction("set_opening_balance", { success: "Opening balance saved", onSuccess: () => onOpenChange(false) });
  const liability = account.type === "credit_card" || account.type === "loan";
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={account.opening ? "Correct opening balance" : "Set opening balance"} description={liability ? "Amount owed on that date." : "The balance before the first entry you have recorded."}>
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); act.mutate({ currency, accountId: account.id, date, balanceMinor: parseMoneyInput(amount) ?? 0 }); }}>
        <Field label="Balance"><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></Field>
        <Field label="On date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="primary" loading={act.isPending}>Save</Button></div>
      </form>
    </Sheet>
  );
}

function BillSheet({ open, onOpenChange, accountId }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string }) {
  const { currency } = usePrefs();
  const [statementDate, setS] = useState(todayISO());
  const [dueDate, setD] = useState(todayISO());
  const [total, setT] = useState("");
  const [min, setM] = useState("");
  const act = useAction("record_card_bill", { success: "Bill recorded", onSuccess: () => onOpenChange(false) });
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Record card statement">
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); act.mutate({ currency, accountId, statementDate, dueDate, totalDueMinor: parseMoneyInput(total) ?? 0, minimumDueMinor: min ? parseMoneyInput(min) ?? undefined : undefined }); }}>
        <Field label="Statement date"><Input type="date" value={statementDate} onChange={(e) => setS(e.target.value)} /></Field>
        <Field label="Due date"><Input type="date" value={dueDate} onChange={(e) => setD(e.target.value)} /></Field>
        <Field label="Total due"><Input inputMode="decimal" value={total} onChange={(e) => setT(e.target.value)} autoFocus /></Field>
        <Field label="Minimum due" hint="Defaults to 5%"><Input inputMode="decimal" value={min} onChange={(e) => setM(e.target.value)} /></Field>
        <div className="col-span-2 flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="primary" loading={act.isPending}>Save</Button></div>
      </form>
    </Sheet>
  );
}

function TermsSheet({ open, onOpenChange, accountId, terms, outstanding }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string; terms: any; outstanding: number }) {
  const { currency } = usePrefs();
  const [principal, setP] = useState(terms ? minorToInput(terms.principalMinor) : minorToInput(outstanding));
  const [rate, setR] = useState(terms ? String(terms.annualRateBps / 100) : "");
  const [tenure, setTn] = useState(terms ? String(terms.tenureMonths) : "");
  const [emi, setE] = useState(terms ? minorToInput(terms.emiMinor) : "");
  const [first, setF] = useState(terms?.firstEmiDate ?? todayISO());
  const [lender, setL] = useState(terms?.lender ?? "");
  const act = useAction("set_loan_terms", { success: "Loan terms saved", onSuccess: () => onOpenChange(false) });
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Loan terms" description="EMI is computed from principal, rate and tenure if you leave it blank.">
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); act.mutate({ currency, accountId, principalMinor: parseMoneyInput(principal) ?? 0, annualRateBps: Math.round(Number(rate) * 100), tenureMonths: Number(tenure), emiMinor: emi ? parseMoneyInput(emi) ?? undefined : undefined, firstEmiDate: first, lender: lender || undefined }); }}>
        <Field label="Principal borrowed"><Input inputMode="decimal" value={principal} onChange={(e) => setP(e.target.value)} /></Field>
        <Field label="Annual rate %"><Input inputMode="decimal" value={rate} onChange={(e) => setR(e.target.value)} placeholder="8.5" /></Field>
        <Field label="Tenure (months)"><Input inputMode="numeric" value={tenure} onChange={(e) => setTn(e.target.value)} placeholder="240" /></Field>
        <Field label="EMI" hint="Optional"><Input inputMode="decimal" value={emi} onChange={(e) => setE(e.target.value)} /></Field>
        <Field label="First EMI date"><Input type="date" value={first} onChange={(e) => setF(e.target.value)} /></Field>
        <Field label="Lender"><Input value={lender} onChange={(e) => setL(e.target.value)} /></Field>
        <div className="col-span-2 flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="primary" loading={act.isPending}>Save</Button></div>
      </form>
    </Sheet>
  );
}
