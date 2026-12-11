import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { ArrowLeft, Check, Copy, Wand2 } from "lucide-react";
import { useOp, useAction, call } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Panel, Button, Field, Input, Select, Spinner, ErrorNote, Pill, Money, Stat, Segmented, PageHeader } from "@/components/ui/primitives";
import { TransactionSheet } from "@/components/transaction-sheet";
import { fmtDate } from "@/components/format";
import { formatMoney, parseMoneyInput, minorToInput } from "@/lib/core/money";
import type { Category } from "@/lib/core/categories.server";
import type { AccountView } from "@/lib/core/ledger.server";
import { toast } from "sonner";

export const Route = createFileRoute("/import_/$id")({ component: ImportReviewPage });
const STATUS_LABEL: Record<string, string> = { new: "New", duplicate: "Already recorded", matched: "Matches an entry", excluded: "Skip", posted: "Posted", error: "Needs fixing" };
type Tab = "all" | "new" | "matched" | "duplicate" | "error" | "excluded";

function ImportReviewPage() {
  const { id } = Route.useParams();
  const { currency } = usePrefs();
  const navigate = useNavigate();
  const imp = useOp<any>("get_import", { currency, importId: id, includeRows: true, limit: 2000 });
  const categories = useOp<Category[]>("list_categories", {});
  const accounts = useOp<AccountView[]>("list_accounts", { currency });
  const [tab, setTab] = useState<Tab>("all");
  const [mappingOpen, setMappingOpen] = useState(false);
  const [recordTx, setRecordTx] = useState<any>(null);
  const decide = useAction("decide_import_rows", { invalidate: true });
  const similar = useAction("decide_similar_rows", { invalidate: true, success: "Applied to similar rows" });
  const update = useAction("update_import", { invalidate: true, success: "Import updated" });
  const commit = useAction<any, any>("commit_import", { onSuccess: (r) => { toast.success(`Posted ${r.posted}, linked ${r.linked}, skipped ${r.skipped}`); } });
  const rows: any[] = useMemo(() => imp.data?.rows ?? [], [imp.data]);
  const visible = useMemo(() => rows.filter((r) => tab === "all" || r.status === tab), [rows, tab]);
  if (imp.isLoading) return <Spinner label="Analysing statement…" />;
  if (imp.error) return <ErrorNote error={imp.error} />;
  const d = imp.data;
  const liability = d.accountType === "credit_card" || d.accountType === "loan";
  const cats = (categories.data ?? []).filter((c) => !c.archived);
  const accts = (accounts.data ?? []).filter((a) => a.id !== d.accountId);
  const setRow = (row: any, patch: Record<string, unknown>, learn = false) => decide.mutate({ currency, importId: id, decisions: [{ id: row.id, ...patch, learn }] });
  const counts = d.summary;
  const committed = d.status !== "draft";
  const bill = d.bill ?? null;
  const nonLoanMatched = visible.filter((r) => d.accountType !== "loan" && r.reviewReason !== "loan_payment" && r.kind !== "loan_payment");
  const nonLoanDuplicates = visible.filter((r) => r.status === "duplicate" && d.accountType !== "loan" && r.reviewReason !== "loan_payment" && r.kind !== "loan_payment");
  const openLoanPaymentSheet = (r: any) =>
    setRecordTx({
      kind: "loan_payment",
      accountId: !liability ? d.accountId : undefined,
      counterAccountId: r.counterAccountId ?? (d.accountType === "loan" ? d.accountId : undefined),
      date: r.date ?? undefined,
      amountMinor: r.movementMinor !== null ? Math.abs(r.movementMinor) : undefined,
      note: r.description,
    });
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        back={<Link to="/import" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" /> Imports</Link>}
        title={d.fileName ?? "Pasted rows"}
        subtitle={`${d.profile ? `${d.profile} · ` : ""}${d.accountName} · ${d.rowCount} rows${d.periodFrom ? ` · ${fmtDate(d.periodFrom, true)} – ${fmtDate(d.periodTo, true)}` : ""}`}
        actions={!committed ? <><Button variant="ghost" onClick={() => setMappingOpen((v) => !v)}>Columns &amp; period</Button><Button variant="primary" loading={commit.isPending} disabled={counts.error > 0 || (counts.new + counts.matched) === 0} onClick={() => commit.mutate({ currency, importId: id })}><Check className="size-4" /> Post {counts.new} new{counts.matched ? ` · link ${counts.matched}` : ""}</Button></> : <Pill tone="income">Committed {d.committedAt ? new Date(d.committedAt).toLocaleString("en-IN") : ""}</Pill>}
      />
      {d.warnings.length ? <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">{d.warnings.map((w: string, i: number) => <p key={i}>{w}</p>)}</div> : null}
      {counts.error > 0 && !committed ? <ErrorNote error={{ message: `${counts.error} row(s) need fixing or review. Match loan rows to a manually recorded payment, fix missing fields, or mark them Skip before posting.` }} /> : null}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Money in" value={formatMoney(liability ? counts.outMinor : counts.inMinor, currency, { compact: true })} tone="income" />
        <Stat label="Money out" value={formatMoney(liability ? counts.inMinor : counts.outMinor, currency, { compact: true })} tone="expense" />
        <Stat label="New entries" value={counts.new + counts.posted} sub={`${counts.matched} match existing`} />
        <Stat label="Already recorded" value={counts.duplicate} sub={`${counts.excluded} skipped`} />
        <Stat label="Closing balance" value={d.reconciliation ? formatMoney(d.reconciliation.closingMinor, currency, { compact: true }) : "—"} sub={d.reconciliation ? (d.reconciliation.differenceMinor === 0 ? "matches the ledger after posting" : `ledger would differ by ${formatMoney(d.reconciliation.differenceMinor, currency)}`) : "statement has no balance column"} tone={d.reconciliation && d.reconciliation.differenceMinor !== 0 ? "expense" : "neutral"} />
      </div>
      {mappingOpen && !committed ? <MappingPanel importId={id} data={d} accounts={accounts.data ?? []} onSaved={() => setMappingOpen(false)} /> : null}
      {d.accountType === "credit_card" && !committed ? <BillPanel bill={bill} data={d} onSave={(b) => update.mutate({ currency, importId: id, bill: b })} /> : null}
      <Panel className="!p-0 overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
          <Segmented value={tab} onChange={setTab} options={[{ value: "all", label: `All ${rows.length}` }, { value: "new", label: `New ${counts.new}` }, { value: "matched", label: `Matched ${counts.matched}` }, { value: "duplicate", label: `Recorded ${counts.duplicate}` }, { value: "error", label: `Fix ${counts.error}` }, { value: "excluded", label: `Skipped ${counts.excluded}` }]} className="flex-wrap" />
          {!committed && tab === "duplicate" && nonLoanDuplicates.length ? <Button size="sm" variant="ghost" onClick={() => decide.mutate({ currency, importId: id, decisions: nonLoanDuplicates.map((r) => ({ id: r.id, status: "new" })) })}>Treat non-loan as new</Button> : null}
          {!committed && tab === "matched" && nonLoanMatched.length ? <Button size="sm" variant="ghost" onClick={() => decide.mutate({ currency, importId: id, decisions: nonLoanMatched.map((r) => ({ id: r.id, status: "new", matchEventId: null })) })}>Post non-loan as new instead</Button> : null}
        </div>
        <ul className="md:hidden divide-y divide-line">
          {visible.map((r) => <RowCard key={r.id} row={r} matched={d.matched?.[r.matchEventId]} matchCandidates={d.matchCandidates?.[r.id] ?? []} allMatched={d.matched ?? {}} accountType={d.accountType} liability={liability} cats={cats} accts={accts} currency={currency} committed={committed} onChange={(patch: Record<string, unknown>, learn?: boolean) => setRow(r, patch, learn)} onRecordPayment={() => openLoanPaymentSheet(r)} />)}
          {!visible.length ? <li className="py-6 text-center text-sm text-muted">Nothing in this group.</li> : null}
        </ul>
        <div className="hidden md:block overflow-x-auto">
          <table className="table min-w-[52rem]">
            <thead><tr><th>Date</th><th>Description</th><th className="text-right">Amount</th><th>Treat as</th><th>Category / account</th><th>Payee</th><th></th></tr></thead>
            <tbody>
              {visible.map((r) => <RowEditor key={r.id} row={r} matched={d.matched?.[r.matchEventId]} matchCandidates={d.matchCandidates?.[r.id] ?? []} allMatched={d.matched ?? {}} accountType={d.accountType} liability={liability} cats={cats} accts={accts} currency={currency} committed={committed} onChange={(patch: Record<string, unknown>, learn?: boolean) => setRow(r, patch, learn)} onSimilar={(patch: Record<string, unknown>) => similar.mutate({ currency, importId: id, rowId: r.id, ...patch, learn: true })} onRecordPayment={() => openLoanPaymentSheet(r)} />)}
              {!visible.length ? <tr><td colSpan={7} className="text-center text-muted py-6">Nothing in this group.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Panel>
      {!committed ? <div className="flex justify-end gap-2"><Button variant="ghost" onClick={async () => { await call("cancel_import", { currency, importId: id }); navigate({ to: "/import" }); }}>Discard import</Button><Button variant="primary" loading={commit.isPending} disabled={counts.error > 0 || (counts.new + counts.matched) === 0} onClick={() => commit.mutate({ currency, importId: id })}><Check className="size-4" /> Post {counts.new} new{counts.matched ? ` · link ${counts.matched}` : ""}</Button></div> : null}
      <TransactionSheet open={!!recordTx} onOpenChange={(v) => !v && setRecordTx(null)} defaults={recordTx ?? undefined} />
    </div>
  );
}
function RowEditor({ row, matched, matchCandidates, allMatched, accountType, liability, cats, accts, currency, committed, onChange, onSimilar, onRecordPayment }: any) {
  const r = row;
  const isLoanReview = accountType === "loan" || r.reviewReason === "loan_payment" || r.kind === "loan_payment";
  const candidateEvents = (matchCandidates ?? []).map((cid: string) => allMatched?.[cid]).filter(Boolean);
  const inflow = r.movementMinor !== null && (liability ? -r.movementMinor : r.movementMinor) > 0;
  const kindOptions = liability ? (inflow ? [["card_payment", "Card payment"], ["refund", "Refund"]] : [["expense", "Expense"]]) : inflow ? [["income", "Income"], ["transfer", "Transfer in"], ["loan_borrowing", "Loan disbursal"]] : [["expense", "Expense"], ["transfer", "Transfer out"], ["card_payment", "Card payment"]];
  const needsCounter = ["transfer", "card_payment", "loan_borrowing"].includes(r.kind);
  const catKind = r.kind === "income" ? "income" : "expense";
  const counterOptions = accts.filter((a: any) => (r.kind === "card_payment" ? a.type === "credit_card" : r.kind === "loan_borrowing" ? a.type === "loan" : a.type !== "credit_card" && a.type !== "loan"));
  const [date, setDate] = useState(r.date ?? ""); const [amt, setAmt] = useState(r.movementMinor !== null ? minorToInput(Math.abs(r.movementMinor)) : "");
  const muted = r.status === "duplicate" || r.status === "excluded";
  return (
    <tr className={muted ? "text-faint" : ""}>
      <td className="whitespace-nowrap">{r.status === "error" && !isLoanReview && !committed ? <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} onBlur={() => date && onChange({ date, movementMinor: r.movementMinor ?? (parseMoneyInput(amt) ?? 0) * (inflow ? 1 : -1) })} className="w-36" /> : fmtDate(r.date, true)}</td>
      <td className="max-w-[16rem]"><p className="truncate" title={r.description}>{r.description}</p>{r.error ? <p className="text-xs text-expense">{r.error}</p> : null}{r.status === "matched" && matched ? <p className="text-xs text-muted">↔ {fmtDate(matched.date)} {matched.payee?.name || matched.note} · {formatMoney(matched.amountMinor, currency)} · {r.matchConfidence}% sure</p> : null}{r.status === "duplicate" ? <p className="text-xs text-muted">Exact match of an entry already in the ledger</p> : null}{r.reference ? <p className="text-xs text-faint truncate">ref {r.reference}</p> : null}</td>
      <td className="text-right whitespace-nowrap">{r.status === "error" && !isLoanReview && !committed && r.movementMinor === null ? <Input inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} onBlur={() => amt && onChange({ movementMinor: (parseMoneyInput(amt) ?? 0) * (liability ? 1 : -1), date: date || undefined })} className="w-28 text-right" placeholder="out" /> : <Money minor={r.movementMinor === null ? null : liability ? -r.movementMinor : r.movementMinor} currency={currency} sign />}</td>
      <td>
        {committed ? <Pill tone={r.status === "posted" ? "income" : "neutral"}>{STATUS_LABEL[r.status]}</Pill> : r.status === "error" || isLoanReview ? (
          <div className="flex flex-col gap-1.5">
            {r.status === "matched" ? (
              <Select value="matched" onChange={(e) => { const v = e.target.value; if (v === "excluded") onChange({ status: "excluded" }); else if (v !== "matched") onChange({ status: "matched", matchEventId: v }); }} className="min-w-40">
                <option value="matched">Matches existing</option>
                {candidateEvents.filter((m: any) => m.id !== r.matchEventId).map((m: any) => <option key={m.id} value={m.id}>Match: {fmtDate(m.date)} · {m.payee?.name || m.note || "Loan payment"}</option>)}
                <option value="excluded">Skip</option>
              </Select>
            ) : candidateEvents.length ? (
              <Select value="" onChange={(e) => e.target.value && onChange({ status: "matched", matchEventId: e.target.value })} className="min-w-44">
                <option value="">{r.status === "excluded" ? "Skipped · match payment…" : "Match existing payment…"}</option>
                {candidateEvents.map((m: any) => <option key={m.id} value={m.id}>{fmtDate(m.date)} · {m.payee?.name || m.note || "Loan payment"} · {formatMoney(m.amountMinor, currency)}</option>)}
              </Select>
            ) : (
              <Pill tone={r.status === "error" ? "expense" : "neutral"}>{STATUS_LABEL[r.status]}</Pill>
            )}
          </div>
        ) : (
          <Select value={r.status === "new" ? `kind:${r.kind ?? "expense"}` : r.status} onChange={(e) => { const v = e.target.value; if (v.startsWith("kind:")) onChange({ status: "new", kind: v.slice(5), matchEventId: null }); else onChange({ status: v }); }} className="min-w-36">
            <optgroup label="Record as new">{kindOptions.map(([k, label]) => <option key={k} value={`kind:${k}`}>{label}</option>)}</optgroup>
            <optgroup label="Don't record">{r.matchEventId ? <option value="matched">Link to existing</option> : null}<option value="duplicate">Already recorded</option><option value="excluded">Skip</option></optgroup>
          </Select>
        )}
      </td>
      <td>
        {r.status === "new" && !committed ? (needsCounter ? <Select value={r.counterAccountId ?? ""} onChange={(e) => onChange({ counterAccountId: e.target.value || null }, true)} className="min-w-40"><option value="">Choose account…</option>{counterOptions.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select> : <Select value={r.categoryId ?? ""} onChange={(e) => onChange({ categoryId: e.target.value }, true)} className="min-w-40">{cats.filter((c: any) => c.kind === catKind).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>) : <span className="text-sm">{r.categoryId ? cats.find((c: any) => c.id === r.categoryId)?.name : needsCounter ? accts.find((a: any) => a.id === r.counterAccountId)?.name : ""}</span>}
        {r.status === "new" && !committed && r.matchConfidence ? <p className="text-[10px] text-faint">{r.matchConfidence >= 85 ? "from your rules" : r.matchConfidence >= 75 ? "from payee memory" : "guess"}</p> : null}
      </td>
      <td>{r.status === "new" && !committed ? <Input value={r.payeeName ?? ""} placeholder="Payee" onChange={(e) => { r.payeeName = e.target.value; }} onBlur={(e) => e.target.value !== (row.payeeName ?? "") && onChange({ payeeName: e.target.value || null }, true)} className="min-w-32" /> : <span className="text-sm">{r.payeeName ?? ""}</span>}</td>
      <td className="whitespace-nowrap">
        {r.status === "new" && !committed && (r.categoryId || r.counterAccountId) ? <Button size="sm" variant="ghost" title="Apply this category and payee to every row from the same merchant" aria-label="Apply to similar rows" onClick={() => onSimilar({ categoryId: r.categoryId, payeeName: r.payeeName, kind: r.kind, counterAccountId: r.counterAccountId })}><Copy className="size-3.5" /></Button> : null}
        {!committed && isLoanReview && r.status !== "matched" && r.date && r.movementMinor !== null ? <Button size="sm" variant="ghost" onClick={onRecordPayment}>Record payment</Button> : null}
        {r.status === "error" && !committed ? <Button size="sm" variant="ghost" onClick={() => onChange({ status: "excluded" })}>Skip</Button> : null}
      </td>
    </tr>
  );
}
function RowCard({ row, matched, matchCandidates, allMatched, accountType, liability, cats, accts, currency, committed, onChange, onRecordPayment }: any) {
  const r = row;
  const isLoanReview = accountType === "loan" || r.reviewReason === "loan_payment" || r.kind === "loan_payment";
  const candidateEvents = (matchCandidates ?? []).map((cid: string) => allMatched?.[cid]).filter(Boolean);
  const inflow = r.movementMinor !== null && (liability ? -r.movementMinor : r.movementMinor) > 0;
  const kindOptions = liability ? (inflow ? [["card_payment", "Card payment"], ["refund", "Refund"]] : [["expense", "Expense"]]) : inflow ? [["income", "Income"], ["transfer", "Transfer in"], ["loan_borrowing", "Loan disbursal"]] : [["expense", "Expense"], ["transfer", "Transfer out"], ["card_payment", "Card payment"]];
  const needsCounter = ["transfer", "card_payment", "loan_borrowing"].includes(r.kind);
  const catKind = r.kind === "income" ? "income" : "expense";
  const counterOptions = accts.filter((a: any) => (r.kind === "card_payment" ? a.type === "credit_card" : r.kind === "loan_borrowing" ? a.type === "loan" : a.type !== "credit_card" && a.type !== "loan"));
  const muted = r.status === "duplicate" || r.status === "excluded";
  return (
    <li className={`py-3 flex flex-col gap-2 ${muted ? "opacity-60" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0"><p className="text-sm font-medium break-words">{r.description}</p><p className="text-xs text-muted">{fmtDate(r.date, true)}{r.reference ? ` · ref ${r.reference}` : ""}</p>{r.error ? <p className="text-xs text-expense">{r.error}</p> : null}{r.status === "matched" && matched ? <p className="text-xs text-muted">↔ {fmtDate(matched.date)} {matched.payee?.name || matched.note} · {formatMoney(matched.amountMinor, currency)}</p> : null}{r.status === "duplicate" ? <p className="text-xs text-muted">Already in the ledger</p> : null}</div>
        <Money minor={r.movementMinor === null ? null : liability ? -r.movementMinor : r.movementMinor} currency={currency} sign className="shrink-0 text-sm font-semibold" />
      </div>
      {committed ? <Pill tone={r.status === "posted" ? "income" : "neutral"} className="self-start">{STATUS_LABEL[r.status]}</Pill> : r.status === "error" || isLoanReview ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Pill tone={r.status === "error" ? "expense" : "neutral"}>{STATUS_LABEL[r.status]}</Pill>
          <div className="flex flex-wrap items-center gap-1.5">
            {candidateEvents.length && r.status !== "matched" ? (
              <Select value="" onChange={(e) => e.target.value && onChange({ status: "matched", matchEventId: e.target.value })} className="!min-h-8 text-xs">
                <option value="">Match payment…</option>
                {candidateEvents.map((m: any) => <option key={m.id} value={m.id}>{fmtDate(m.date)} · {m.payee?.name || m.note || "Loan payment"}</option>)}
              </Select>
            ) : null}
            {r.status !== "matched" && r.date && r.movementMinor !== null ? <Button size="sm" variant="ghost" onClick={onRecordPayment}>Record payment</Button> : null}
            {r.status === "matched" ? <Button size="sm" variant="ghost" onClick={() => onChange({ status: "excluded" })}>Skip</Button> : null}
            {r.status === "error" ? <Button size="sm" variant="ghost" onClick={() => onChange({ status: "excluded" })}>Skip</Button> : null}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <Select value={r.status === "new" ? `kind:${r.kind ?? "expense"}` : r.status} onChange={(e) => { const v = e.target.value; if (v.startsWith("kind:")) onChange({ status: "new", kind: v.slice(5), matchEventId: null }); else onChange({ status: v }); }} className="!min-h-9 text-sm">
            <optgroup label="Record as new">{kindOptions.map(([k, label]) => <option key={k} value={`kind:${k}`}>{label}</option>)}</optgroup>
            <optgroup label="Don't record">{r.matchEventId ? <option value="matched">Link to existing</option> : null}<option value="duplicate">Already recorded</option><option value="excluded">Skip</option></optgroup>
          </Select>
          {r.status === "new" ? (needsCounter ? <Select value={r.counterAccountId ?? ""} onChange={(e) => onChange({ counterAccountId: e.target.value || null }, true)} className="!min-h-9 text-sm"><option value="">Account…</option>{counterOptions.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select> : <Select value={r.categoryId ?? ""} onChange={(e) => onChange({ categoryId: e.target.value }, true)} className="!min-h-9 text-sm">{cats.filter((c: any) => c.kind === catKind).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>) : <span />}
          {r.status === "new" ? <Input defaultValue={r.payeeName ?? ""} placeholder="Payee" onBlur={(e) => e.target.value !== (r.payeeName ?? "") && onChange({ payeeName: e.target.value || null }, true)} className="col-span-2 !min-h-9 text-sm" /> : null}
        </div>
      )}
    </li>
  );
}
function MappingPanel({ importId, data, accounts, onSaved }: { importId: string; data: any; accounts: AccountView[]; onSaved: () => void }) {
  const { currency } = usePrefs();
  const table = useOp<any>("preview_import_table", { currency, importId, limit: 6 });
  const m = data.mapping ?? { dateColumn: 0, descriptionColumns: [], referenceColumn: null, balanceColumn: null, dateOrder: "auto", amount: { mode: "signed", amountColumn: 1, positiveIs: "in" } };
  const [mapping, setMapping] = useState<any>(m);
  const [accountId, setAccountId] = useState(data.accountId);
  const [from, setFrom] = useState(data.periodFrom ?? ""); const [to, setTo] = useState(data.periodTo ?? ""); const [opening, setOpening] = useState(data.openingMinor !== null ? minorToInput(data.openingMinor) : ""); const [closing, setClosing] = useState(data.closingMinor !== null ? minorToInput(data.closingMinor) : "");
  const save = useAction("update_import", { success: "Rows rebuilt", onSuccess: onSaved });
  const headers: string[] = data.headers ?? [];
  const col = (label: string, value: number | null, onChange: (v: number | null) => void, allowNone = true) => <Field label={label}><Select value={value === null ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}>{allowNone ? <option value="">—</option> : null}{headers.map((h, i) => <option key={i} value={i}>{h}</option>)}</Select></Field>;
  const amount = mapping.amount;
  return (
    <Panel title="Columns, account and period" subtitle="Change these if the automatic detection got something wrong. Rows are re-analysed when you save.">
      {table.data ? <div className="overflow-x-auto mb-3"><table className="table text-xs"><thead><tr>{headers.map((h, i) => <th key={i}>{i}: {h}</th>)}</tr></thead><tbody>{table.data.rows.map((r: string[], i: number) => <tr key={i}>{r.map((c, j) => <td key={j} className="max-w-[12rem] truncate">{c}</td>)}</tr>)}</tbody></table></div> : null}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Field label="Account"><Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
        {col("Date column", mapping.dateColumn, (v) => setMapping({ ...mapping, dateColumn: v ?? 0 }), false)}
        <Field label="Date order"><Select value={mapping.dateOrder} onChange={(e) => setMapping({ ...mapping, dateOrder: e.target.value })}><option value="auto">Auto</option><option value="dmy">Day/Month/Year</option><option value="mdy">Month/Day/Year</option><option value="ymd">Year-Month-Day</option></Select></Field>
        <Field label="Description column"><Select value={String(mapping.descriptionColumns[0] ?? "")} onChange={(e) => setMapping({ ...mapping, descriptionColumns: e.target.value === "" ? [] : [Number(e.target.value)] })}><option value="">—</option>{headers.map((h, i) => <option key={i} value={i}>{h}</option>)}</Select></Field>
        <Field label="Amount layout"><Select value={amount.mode} onChange={(e) => { const mode = e.target.value; setMapping({ ...mapping, amount: mode === "debit_credit" ? { mode, debitColumn: 0, creditColumn: 1 } : mode === "indicator" ? { mode, amountColumn: 1, indicatorColumn: 2 } : mode === "suffix" ? { mode, amountColumn: 1 } : { mode: "signed", amountColumn: 1, positiveIs: "in" } }); }}><option value="debit_credit">Separate debit & credit columns</option><option value="signed">One signed amount column</option><option value="indicator">Amount + Dr/Cr column</option><option value="suffix">Amount with Dr/Cr suffix</option></Select></Field>
        {amount.mode === "debit_credit" ? <>{col("Debit (money out)", amount.debitColumn, (v) => setMapping({ ...mapping, amount: { ...amount, debitColumn: v ?? 0 } }), false)}{col("Credit (money in)", amount.creditColumn, (v) => setMapping({ ...mapping, amount: { ...amount, creditColumn: v ?? 0 } }), false)}</> : null}
        {amount.mode !== "debit_credit" ? col("Amount column", amount.amountColumn, (v) => setMapping({ ...mapping, amount: { ...amount, amountColumn: v ?? 0 } }), false) : null}
        {amount.mode === "signed" ? <Field label="Positive amounts are"><Select value={amount.positiveIs} onChange={(e) => setMapping({ ...mapping, amount: { ...amount, positiveIs: e.target.value } })}><option value="in">Money in / payments received</option><option value="out">Money out / charges</option></Select></Field> : null}
        {amount.mode === "indicator" ? col("Dr/Cr column", amount.indicatorColumn, (v) => setMapping({ ...mapping, amount: { ...amount, indicatorColumn: v ?? 0 } }), false) : null}
        {col("Balance column", mapping.balanceColumn, (v) => setMapping({ ...mapping, balanceColumn: v }))}
        {col("Reference column", mapping.referenceColumn, (v) => setMapping({ ...mapping, referenceColumn: v }))}
        <Field label="Period from"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Period to"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Field label="Opening balance"><Input inputMode="decimal" value={opening} onChange={(e) => setOpening(e.target.value)} /></Field>
        <Field label="Closing balance" hint="Used to reconcile"><Input inputMode="decimal" value={closing} onChange={(e) => setClosing(e.target.value)} /></Field>
      </div>
      <div className="mt-3 flex justify-end gap-2"><Button variant="ghost" onClick={onSaved}>Cancel</Button><Button variant="primary" loading={save.isPending} onClick={() => save.mutate({ currency, importId, mapping, accountId, periodFrom: from || null, periodTo: to || null, openingMinor: opening ? parseMoneyInput(opening) : null, closingMinor: closing ? parseMoneyInput(closing) : null })}><Wand2 className="size-4" /> Save & re-analyse</Button></div>
    </Panel>
  );
}
function BillPanel({ bill, data, onSave }: { bill: any; data: any; onSave: (b: any) => void }) {
  const [statementDate, setS] = useState(bill?.statementDate ?? data.periodTo ?? ""); const [dueDate, setD] = useState(bill?.dueDate ?? ""); const [total, setT] = useState(bill ? minorToInput(bill.totalDueMinor) : data.closingMinor !== null ? minorToInput(Math.max(0, data.closingMinor)) : ""); const [min, setM] = useState(bill?.minimumDueMinor !== undefined ? minorToInput(bill.minimumDueMinor) : "");
  return (
    <Panel title="Card statement details" subtitle="Recorded with the import so the bill, due date and minimum show on the card.">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5 items-end">
        <Field label="Statement date"><Input type="date" value={statementDate} onChange={(e) => setS(e.target.value)} /></Field>
        <Field label="Due date"><Input type="date" value={dueDate} onChange={(e) => setD(e.target.value)} /></Field>
        <Field label="Total due"><Input inputMode="decimal" value={total} onChange={(e) => setT(e.target.value)} /></Field>
        <Field label="Minimum due"><Input inputMode="decimal" value={min} onChange={(e) => setM(e.target.value)} /></Field>
        <Button onClick={() => statementDate && dueDate ? onSave({ statementDate, dueDate, totalDueMinor: parseMoneyInput(total) ?? 0, minimumDueMinor: min ? parseMoneyInput(min) ?? undefined : undefined }) : toast.error("Enter statement and due dates.")}>{bill ? "Update bill" : "Attach bill"}</Button>
      </div>
    </Panel>
  );
}
