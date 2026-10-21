import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ArrowLeft, Pencil, Upload, Archive, ArchiveRestore } from "lucide-react";
import { useOp, useAction } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Panel, Button, Spinner, ErrorNote, Money, Stat, Field, Input, Pill, Progress, Sheet } from "@/components/ui/primitives";
import { Sparkline } from "@/components/charts";
import { TransactionRow } from "@/components/transaction-row";
import { TransactionSheet } from "@/components/transaction-sheet";
import { AccountSheet } from "@/components/account-sheet";
import { HoldingSheet, ValuationSheet } from "@/components/investment-sheets";
import { TYPE_LABEL, HOLDING_LABEL, fmtDate, relativeDays } from "@/components/format";
import { formatMoney, parseMoneyInput, minorToInput } from "@/lib/core/money";
import { daysBetween, todayISO } from "@/lib/core/dates";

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
  const archive = useAction("update_account", { success: "Account updated" });
  if (detail.isLoading) return <Spinner />;
  if (detail.error) return <ErrorNote error={detail.error} />;
  const { account: a, history, recent, card, bills, loan, schedule, holdings } = detail.data;
  const liability = a.type === "credit_card" || a.type === "loan";
  return (
    <div className="flex flex-col gap-4">
      <Link to="/accounts" className="inline-flex items-center gap-1 text-sm text-muted hover:underline"><ArrowLeft className="size-4" /> Accounts</Link>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="grid size-12 place-items-center rounded-xl text-lg font-semibold text-accent-fg" style={{ background: a.color ?? "var(--accent)" }}>{a.name.slice(0, 1)}</span>
          <div><h1 className="font-display text-3xl font-semibold leading-tight">{a.name}{a.archived ? <Pill className="ml-2 align-middle">archived</Pill> : null}</h1><p className="text-sm text-muted">{TYPE_LABEL[a.type]}{a.institution ? ` · ${a.institution}` : ""}{a.lastFour ? ` ••${a.lastFour}` : ""}</p></div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setAddOpen(true)}>Add entry</Button>
          <Link to="/import" search={{ accountId: a.id }} className="btn btn-outline btn-sm"><Upload className="size-4" /> Import statement</Link>
          <Button size="sm" variant="ghost" onClick={() => setEditOpen(true)}><Pencil className="size-4" /> Edit</Button>
          <Button size="sm" variant="ghost" onClick={() => archive.mutate({ currency, accountId: a.id, archived: !a.archived }, { onSuccess: () => a.archived && navigate({ to: "/accounts" }) })}>{a.archived ? <><ArchiveRestore className="size-4" /> Restore</> : <><Archive className="size-4" /> Archive</>}</Button>
        </div>
      </header>
      <div className="grid gap-3 md:grid-cols-4">
        <Stat label={liability ? "Outstanding" : a.type === "investment" ? "Current value" : "Balance"} value={formatMoney(a.type === "investment" && a.marketValueMinor !== null ? a.marketValueMinor : a.balanceMinor, currency)} tone={liability && a.balanceMinor > 0 ? "expense" : "neutral"} sub={a.type === "investment" ? `invested ${formatMoney(a.balanceMinor, currency)}` : a.opening ? `opening ${formatMoney(a.opening.balanceMinor, currency)} on ${fmtDate(a.opening.date, true)}` : !liability ? "No opening balance recorded" : undefined} />
        {card ? (<>
          <Stat label="Available credit" value={card.availableMinor !== null ? formatMoney(card.availableMinor, currency) : "—"} sub={card.creditLimitMinor ? `${card.utilisationPct}% of ${formatMoney(card.creditLimitMinor, currency, { compact: true })} limit` : "No limit set"} />
          <Stat label="Current bill" value={card.latestBill ? formatMoney(card.latestBill.remainingMinor, currency) : "—"} sub={card.latestBill ? `${card.latestBill.status === "paid" ? "paid" : `due ${fmtDate(card.latestBill.dueDate)}`} · min ${formatMoney(Math.max(0, card.latestBill.minimumDueMinor - card.latestBill.paidMinor), currency, { compact: true })}` : "No statement recorded"} tone={card.latestBill?.status === "overdue" ? "expense" : "neutral"} />
          <Stat label="Next statement" value={card.nextStatementDate ? fmtDate(card.nextStatementDate) : "—"} sub={card.nextDueDate ? `due ${fmtDate(card.nextDueDate)}` : "Set statement/due day in Edit"} />
        </>) : null}
        {loan ? (<>
          <Stat label="Next EMI" value={loan.nextEmi ? formatMoney(loan.nextEmi.emiMinor, currency) : "—"} sub={loan.nextEmiDate ? `${fmtDate(loan.nextEmiDate)} · ${relativeDays(daysBetween(todayISO(), loan.nextEmiDate))}` : "Set loan terms"} />
          <Stat label="Interest paid" value={formatMoney(loan.paidInterestMinor, currency)} sub={`${loan.emiCount} EMIs · principal ${formatMoney(loan.paidPrincipalMinor, currency, { compact: true })}`} />
          <Stat label="Payoff" value={loan.projectedPayoffDate ? fmtDate(loan.projectedPayoffDate, true) : "—"} sub={loan.remainingEmis !== null ? `${loan.remainingEmis} EMIs · ${formatMoney(loan.totalInterestRemainingMinor, currency, { compact: true })} interest to go` : undefined} />
        </>) : null}
      </div>
      {loan?.terms ? <Panel title="Loan progress" action={<Button size="sm" variant="ghost" onClick={() => setTermsOpen(true)}>Edit terms</Button>}><Progress value={loan.terms.principalMinor - loan.outstandingMinor} max={loan.terms.principalMinor} tone="income" /><p className="mt-2 text-sm text-muted">{loan.progressPct}% repaid · {formatMoney(loan.terms.principalMinor, currency)} at {loan.terms.annualRateBps / 100}% for {loan.terms.tenureMonths} months · EMI {formatMoney(loan.terms.emiMinor, currency)}{loan.terms.lender ? ` · ${loan.terms.lender}` : ""}</p></Panel> : null}
      {a.type === "loan" && !loan?.terms ? <Panel title="Loan terms"><p className="text-sm text-muted mb-2">Add principal, rate and tenure to see the EMI schedule, interest split and payoff date.</p><Button size="sm" onClick={() => setTermsOpen(true)}>Set loan terms</Button></Panel> : null}
      <div className="grid gap-4 lg:grid-cols-[1.3fr_1fr]">
        <Panel title="Balance over time">
          <Sparkline data={history} currency={currency} height={160} tone={liability ? "expense" : "accent"} />
          {!a.opening && !liability && a.type !== "investment" ? <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm"><span>No opening balance: balances show movement only.</span><Button size="sm" onClick={() => setOpeningOpen(true)}>Set opening balance</Button></div> : <Button size="sm" variant="ghost" className="mt-2" onClick={() => setOpeningOpen(true)}>{a.opening ? "Correct opening balance" : "Set opening balance"}</Button>}
        </Panel>
        {card ? (
          <Panel title="Statements" action={<Button size="sm" variant="ghost" onClick={() => setBillOpen(true)}>Record bill</Button>}>
            {bills?.length ? <table className="table"><thead><tr><th>Statement</th><th>Due</th><th className="text-right">Total</th><th className="text-right">Remaining</th></tr></thead><tbody>{bills.slice(0, 8).map((b: any) => <tr key={b.id}><td>{fmtDate(b.statementDate, true)}</td><td>{fmtDate(b.dueDate)} <Pill tone={b.status === "overdue" ? "expense" : b.status === "paid" ? "income" : "neutral"} className="ml-1">{b.status}</Pill></td><td className="text-right tabular-nums">{formatMoney(b.totalDueMinor, currency)}</td><td className="text-right tabular-nums">{formatMoney(b.remainingMinor, currency)}</td></tr>)}</tbody></table> : <p className="text-sm text-muted">Record each statement's total and due date, or import the card statement to capture it automatically.</p>}
            {card.latestBill && card.latestBill.remainingMinor > 0 ? <Button className="mt-3" variant="primary" size="sm" onClick={() => setEditTx({ pay: true })}>Pay {formatMoney(card.latestBill.remainingMinor, currency)}</Button> : null}
          </Panel>
        ) : loan?.terms ? (
          <Panel title="Schedule" subtitle="Contractual amortisation">
            <div className="max-h-72 overflow-auto"><table className="table"><thead><tr><th>#</th><th>Date</th><th className="text-right">Principal</th><th className="text-right">Interest</th><th className="text-right">Balance</th></tr></thead><tbody>{schedule.map((r: any) => <tr key={r.n} className={r.date < todayISO() ? "text-muted" : ""}><td>{r.n}</td><td>{fmtDate(r.date, true)}</td><td className="text-right tabular-nums">{formatMoney(r.principalMinor, currency)}</td><td className="text-right tabular-nums">{formatMoney(r.interestMinor, currency)}</td><td className="text-right tabular-nums">{formatMoney(r.closingMinor, currency)}</td></tr>)}</tbody></table></div>
          </Panel>
        ) : a.type === "investment" ? (
          <Panel title="Holdings" action={<Button size="sm" variant="ghost" onClick={() => setHoldingOpen(true)}>Add holding</Button>}>
            {holdings?.length ? <ul className="divide-y divide-line">{holdings.map((h: any) => <li key={h.id} className="flex items-center justify-between gap-3 py-2 text-sm"><div className="min-w-0"><p className="font-medium truncate">{h.name}</p><p className="text-xs text-muted">{HOLDING_LABEL[h.type]}{h.latest ? ` · valued ${fmtDate(h.latest.date)}` : " · no valuation yet"}</p></div><div className="text-right"><Money minor={h.latest?.valueMinor ?? null} currency={currency} tone="none" className="font-semibold" />{h.gainMinor !== null ? <p className={`text-xs ${h.gainMinor >= 0 ? "text-income" : "text-expense"}`}>{h.gainMinor >= 0 ? "+" : ""}{formatMoney(h.gainMinor, currency, { compact: true })} ({h.gainPct}%)</p> : null}<button className="text-xs text-muted underline" onClick={() => setValuation(h)}>Update value</button></div></li>)}</ul> : <p className="text-sm text-muted">Add funds, stocks, gold, FDs… and record their value when you check it.</p>}
          </Panel>
        ) : (
          <Panel title="At a glance"><dl className="grid grid-cols-2 gap-2 text-sm"><dt className="text-muted">Last activity</dt><dd>{fmtDate(a.lastActivity, true)}</dd><dt className="text-muted">Opening</dt><dd>{a.opening ? `${formatMoney(a.opening.balanceMinor, currency)} on ${fmtDate(a.opening.date, true)}` : "Unknown"}</dd><dt className="text-muted">Created</dt><dd>{new Date(a.createdAt).toLocaleDateString("en-IN")}</dd></dl>{a.notes ? <p className="mt-3 text-sm text-muted">{a.notes}</p> : null}</Panel>
        )}
      </div>
      <Panel title="Recent activity" action={<Link to="/transactions" search={{ accountId: a.id }} className="text-sm text-muted hover:underline">See all</Link>}>
        {recent.length ? <ul className="divide-y divide-line">{recent.map((t: any) => <TransactionRow key={t.id} t={t} currency={currency} perspectiveAccountId={a.id} showAccount={false} onClick={() => setEditTx(t)} />)}</ul> : <p className="text-sm text-muted">No entries yet.</p>}
      </Panel>
      <TransactionSheet open={addOpen || (!!editTx && !editTx.pay)} onOpenChange={(v) => { if (!v) { setAddOpen(false); setEditTx(null); } }} edit={editTx && !editTx.pay ? editTx : null} defaults={{ kind: a.type === "credit_card" ? "expense" : "expense", accountId: a.id }} />
      <TransactionSheet open={!!editTx?.pay} onOpenChange={(v) => !v && setEditTx(null)} defaults={{ kind: "card_payment", counterAccountId: a.id }} />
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
  return <Sheet open={open} onOpenChange={onOpenChange} title={account.opening ? "Correct opening balance" : "Set opening balance"} description={liability ? "Amount owed on that date." : "The balance before the first entry you have recorded."}>
    <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); act.mutate({ currency, accountId: account.id, date, balanceMinor: parseMoneyInput(amount) ?? 0 }); }}>
      <Field label="Balance"><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></Field>
      <Field label="On date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="primary" loading={act.isPending}>Save</Button></div>
    </form>
  </Sheet>;
}
function BillSheet({ open, onOpenChange, accountId }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string }) {
  const { currency } = usePrefs();
  const [statementDate, setS] = useState(todayISO()); const [dueDate, setD] = useState(todayISO()); const [total, setT] = useState(""); const [min, setM] = useState("");
  const act = useAction("record_card_bill", { success: "Bill recorded", onSuccess: () => onOpenChange(false) });
  return <Sheet open={open} onOpenChange={onOpenChange} title="Record card statement">
    <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); act.mutate({ currency, accountId, statementDate, dueDate, totalDueMinor: parseMoneyInput(total) ?? 0, minimumDueMinor: min ? parseMoneyInput(min) ?? undefined : undefined }); }}>
      <Field label="Statement date"><Input type="date" value={statementDate} onChange={(e) => setS(e.target.value)} /></Field>
      <Field label="Due date"><Input type="date" value={dueDate} onChange={(e) => setD(e.target.value)} /></Field>
      <Field label="Total due"><Input inputMode="decimal" value={total} onChange={(e) => setT(e.target.value)} autoFocus /></Field>
      <Field label="Minimum due" hint="Defaults to 5%"><Input inputMode="decimal" value={min} onChange={(e) => setM(e.target.value)} /></Field>
      <div className="col-span-2 flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="primary" loading={act.isPending}>Save</Button></div>
    </form>
  </Sheet>;
}
function TermsSheet({ open, onOpenChange, accountId, terms, outstanding }: { open: boolean; onOpenChange: (v: boolean) => void; accountId: string; terms: any; outstanding: number }) {
  const { currency } = usePrefs();
  const [principal, setP] = useState(terms ? minorToInput(terms.principalMinor) : minorToInput(outstanding)); const [rate, setR] = useState(terms ? String(terms.annualRateBps / 100) : ""); const [tenure, setTn] = useState(terms ? String(terms.tenureMonths) : ""); const [emi, setE] = useState(terms ? minorToInput(terms.emiMinor) : ""); const [first, setF] = useState(terms?.firstEmiDate ?? todayISO()); const [lender, setL] = useState(terms?.lender ?? "");
  const act = useAction("set_loan_terms", { success: "Loan terms saved", onSuccess: () => onOpenChange(false) });
  return <Sheet open={open} onOpenChange={onOpenChange} title="Loan terms" description="EMI is computed from principal, rate and tenure if you leave it blank.">
    <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); act.mutate({ currency, accountId, principalMinor: parseMoneyInput(principal) ?? 0, annualRateBps: Math.round(Number(rate) * 100), tenureMonths: Number(tenure), emiMinor: emi ? parseMoneyInput(emi) ?? undefined : undefined, firstEmiDate: first, lender: lender || undefined }); }}>
      <Field label="Principal borrowed"><Input inputMode="decimal" value={principal} onChange={(e) => setP(e.target.value)} /></Field>
      <Field label="Annual rate %"><Input inputMode="decimal" value={rate} onChange={(e) => setR(e.target.value)} placeholder="8.5" /></Field>
      <Field label="Tenure (months)"><Input inputMode="numeric" value={tenure} onChange={(e) => setTn(e.target.value)} placeholder="240" /></Field>
      <Field label="EMI" hint="Optional"><Input inputMode="decimal" value={emi} onChange={(e) => setE(e.target.value)} /></Field>
      <Field label="First EMI date"><Input type="date" value={first} onChange={(e) => setF(e.target.value)} /></Field>
      <Field label="Lender"><Input value={lender} onChange={(e) => setL(e.target.value)} /></Field>
      <div className="col-span-2 flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="primary" loading={act.isPending}>Save</Button></div>
    </form>
  </Sheet>;
}
