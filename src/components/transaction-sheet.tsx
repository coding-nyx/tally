import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Trash2 } from "lucide-react";
import { call, useAction, useOp } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Button, Field, Input, Select, Segmented, Sheet, Textarea, Money, ErrorNote, Pill } from "@/components/ui/primitives";
import { formatMoney, minorToInput, parseMoneyInput } from "@/lib/core/money";
import { isISODate, todayISO } from "@/lib/core/dates";
import type { AccountView, TransactionView } from "@/lib/core/ledger.server";
import type { Category } from "@/lib/core/categories.server";
import { fmtDate } from "@/components/format";

type Kind = "expense" | "income" | "transfer" | "card_payment" | "loan_payment" | "refund" | "loan_borrowing";
const KIND_OPTIONS: Array<{ value: Kind; label: string }> = [
  { value: "expense", label: "Expense" },
  { value: "income", label: "Income" },
  { value: "transfer", label: "Transfer" },
  { value: "card_payment", label: "Card bill" },
  { value: "loan_payment", label: "EMI" },
  { value: "refund", label: "Refund" },
];
const PRIMARY_TYPES: Record<Kind, string[]> = {
  expense: ["bank", "cash", "credit_card"],
  income: ["bank", "cash", "investment"],
  transfer: ["bank", "cash", "investment"],
  card_payment: ["bank", "cash"],
  loan_payment: ["bank", "cash"],
  refund: ["bank", "cash", "credit_card"],
  loan_borrowing: ["loan"],
};
const COUNTER_TYPES: Partial<Record<Kind, string[]>> = {
  transfer: ["bank", "cash", "investment", "credit_card", "loan"],
  card_payment: ["credit_card"],
  loan_payment: ["loan"],
  loan_borrowing: ["bank", "cash"],
};

export function TransactionSheet({
  open,
  onOpenChange,
  edit,
  defaults,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  edit?: TransactionView | null;
  defaults?: Partial<{ kind: Kind; accountId: string; counterAccountId: string; date: string; amountMinor: number; principalMinor: number; interestMinor: number; note: string }>;
}) {
  const { currency } = usePrefs();
  const qc = useQueryClient();
  const accounts = useOp<AccountView[]>("list_accounts", { currency }, { enabled: open });
  const categories = useOp<Category[]>("list_categories", {}, { enabled: open });
  const [kind, setKind] = useState<Kind>("expense");
  const [accountId, setAccountId] = useState("");
  const [counterId, setCounterId] = useState("");
  const [amount, setAmount] = useState("");
  const [loanPrincipal, setLoanPrincipal] = useState("");
  const [emiTotal, setEmiTotal] = useState("");
  const [loanMode, setLoanMode] = useState<"auto" | "manual">("auto");
  const [interest, setInterest] = useState("");
  const [fee, setFee] = useState("");
  const [reviewedAllocation, setReviewedAllocation] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState("");
  const [payee, setPayee] = useState("");
  const [date, setDate] = useState(todayISO());
  const [note, setNote] = useState("");
  const [splits, setSplits] = useState<Array<{ categoryId: string; amount: string }>>([]);
  const [payeeQuery, setPayeeQuery] = useState("");
  const [payeeOpen, setPayeeOpen] = useState(false);
  const [payeeIdx, setPayeeIdx] = useState(-1);
  const [dupes, setDupes] = useState<TransactionView[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const payees = useOp<Array<{ id: string; name: string; defaultCategoryId: string | null; defaultAccountId: string | null }>>(
    "search_payees",
    { currency, q: payeeQuery, limit: 8 },
    { enabled: open && kind !== "transfer" },
  );
  const loanInfo = useOp<any>("get_loan_schedule", { currency, accountId: counterId }, { enabled: open && kind === "loan_payment" && !!counterId });

  const defaultKey = `${defaults?.kind ?? ""}|${defaults?.accountId ?? ""}|${defaults?.counterAccountId ?? ""}|${defaults?.date ?? ""}|${defaults?.amountMinor ?? ""}|${defaults?.principalMinor ?? ""}|${defaults?.interestMinor ?? ""}|${defaults?.note ?? ""}`;

  useEffect(() => {
    if (!open) return;
    setReviewedAllocation(null);
    if (edit) {
      const k = (edit.kind === "loan_borrowing" ? "loan_borrowing" : (edit.kind as Kind)) || "expense";
      setKind(KIND_OPTIONS.some((o) => o.value === k) || k === "loan_borrowing" ? k : "expense");
      setAccountId(edit.accountId ?? "");
      setCounterId(edit.counterAccountId ?? "");
      const interestSplit = edit.splits.find((s) => s.component === "interest");
      const feeSplit = edit.splits.find((s) => s.component === "fee");
      const principal = edit.splits.find((s) => s.component === "principal");
      setAmount(edit.kind === "loan_payment" ? "" : minorToInput(edit.amountMinor));
      setLoanPrincipal(edit.kind === "loan_payment" ? minorToInput(principal?.amountMinor ?? 0) : "");
      setEmiTotal(minorToInput(edit.amountMinor));
      setLoanMode("manual");
      setInterest(interestSplit ? minorToInput(interestSplit.amountMinor) : "");
      setFee(feeSplit ? minorToInput(feeSplit.amountMinor) : "");
      setCategoryId(edit.categoryId ?? "");
      setPayee(edit.payee?.name ?? "");
      setDate(edit.date);
      setNote(edit.note);
      setSplits(edit.splits.length > 1 && (edit.kind === "expense" || edit.kind === "income") ? edit.splits.map((s) => ({ categoryId: s.categoryId, amount: minorToInput(s.amountMinor) })) : []);
    } else {
      const k = defaults?.kind ?? "expense";
      const defAmt = defaults?.amountMinor ? minorToInput(defaults.amountMinor) : "";
      const hasExplicitLoanSplit = k === "loan_payment" && (defaults?.principalMinor !== undefined || defaults?.interestMinor !== undefined);
      setKind(k);
      setAccountId(defaults?.accountId ?? "");
      setCounterId(defaults?.counterAccountId ?? "");
      setAmount(k === "loan_payment" ? "" : defAmt);
      setLoanPrincipal(hasExplicitLoanSplit && defaults?.principalMinor ? minorToInput(defaults.principalMinor) : "");
      setEmiTotal(k === "loan_payment" ? defAmt : "");
      setLoanMode(hasExplicitLoanSplit ? "manual" : "auto");
      setInterest(hasExplicitLoanSplit && defaults?.interestMinor ? minorToInput(defaults.interestMinor) : "");
      setFee("");
      setCategoryId("");
      setPayee("");
      setDate(defaults?.date ?? todayISO());
      setNote(defaults?.note ?? "");
      setSplits([]);
    }
    setDupes([]);
    setError(null);
    setPayeeQuery("");
    setPayeeOpen(false);
    setPayeeIdx(-1);
    setConfirmDelete(false);
  }, [open, edit?.id, defaultKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const active = useMemo(() => (accounts.data ?? []).filter((a) => !a.archived), [accounts.data]);
  const primaryOptions = active.filter((a) => PRIMARY_TYPES[kind].includes(a.type));
  const counterOptions = active.filter((a) => (COUNTER_TYPES[kind] ?? []).includes(a.type) && a.id !== accountId);
  useEffect(() => {
    if (!accountId || !primaryOptions.some((a) => a.id === accountId)) {
      const remembered = payees.data?.find((p) => p.name === payee)?.defaultAccountId;
      setAccountId(primaryOptions.find((a) => a.id === remembered)?.id ?? primaryOptions[0]?.id ?? "");
    }
  }, [kind, primaryOptions.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (COUNTER_TYPES[kind] && (!counterId || !counterOptions.some((a) => a.id === counterId))) setCounterId(counterOptions[0]?.id ?? "");
  }, [kind, counterOptions.length, accountId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pre-fill EMI total from loan terms when recording a new loan payment.
  useEffect(() => {
    if (!open || edit || kind !== "loan_payment" || loanMode !== "auto") return;
    const emi = loanInfo.data?.status?.terms?.emiMinor;
    if (emi && !emiTotal) setEmiTotal(minorToInput(emi));
  }, [open, edit, kind, loanMode, loanInfo.data?.status?.terms?.emiMinor]); // eslint-disable-line react-hooks/exhaustive-deps

  const catKind = kind === "income" ? "income" : "expense";
  const catOptions = (categories.data ?? []).filter((c) => c.kind === catKind && !c.archived);
  useEffect(() => {
    if (!categoryId || !catOptions.some((c) => c.id === categoryId)) setCategoryId(catOptions.find((c) => c.id === (kind === "income" ? "income:Pay" : "expense:Uncategorised"))?.id ?? catOptions[0]?.id ?? "");
  }, [catKind, catOptions.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const amountMinor = parseMoneyInput(amount) ?? 0;
  const loanPrincipalMinor = parseMoneyInput(loanPrincipal) ?? 0;
  const emiTotalMinor = parseMoneyInput(emiTotal) ?? 0;
  const feeMinor = parseMoneyInput(fee) ?? 0;
  const interestMinor = parseMoneyInput(interest) ?? 0;

  const loanStatus = loanInfo.data?.status;
  const loanPreview = useOp<any>(
    "preview_loan_payment",
    { currency, accountId: counterId, date, emiMinor: emiTotalMinor, feeMinor, ...(edit?.id ? { replacesEventId: edit.id } : {}) },
    { enabled: open && kind === "loan_payment" && loanMode === "auto" && !!counterId && isISODate(date) && emiTotalMinor > 0 && feeMinor <= emiTotalMinor },
  );
  const autoSplitPreview = loanPreview.data ?? null;
  const allocationSignature = autoSplitPreview
    ? JSON.stringify([edit?.id ?? null, currency, accountId, counterId, date, emiTotalMinor, feeMinor, autoSplitPreview.principalMinor, autoSplitPreview.interestMinor])
    : null;

  const splitsTotal = splits.reduce((s, x) => s + (parseMoneyInput(x.amount) ?? 0), 0);
  useEffect(() => {
    if (!open || edit || !accountId || !date) { setDupes([]); return; }
    const probeMinor = kind === "loan_payment" ? (loanMode === "auto" ? emiTotalMinor : loanPrincipalMinor + interestMinor + feeMinor) : amountMinor;
    if (!probeMinor) { setDupes([]); return; }
    const handle = setTimeout(() => {
      call<TransactionView[]>("find_duplicates", { currency, accountId, amountMinor: probeMinor, date }).then(setDupes).catch(() => setDupes([]));
    }, 350);
    return () => clearTimeout(handle);
  }, [open, edit, accountId, amountMinor, loanPrincipalMinor, emiTotalMinor, interestMinor, feeMinor, loanMode, date, currency, kind]);

  const create = useAction<TransactionView, any>("create_transaction", { success: (t) => `Recorded ${formatMoney(t.amountMinor, currency)}` });
  const update = useAction<TransactionView, any>("update_transaction", { success: "Entry updated" });
  const del = useAction("delete_transaction", { success: "Entry reversed" });
  const busy = create.isPending || update.isPending || del.isPending;

  const choosePayee = (name: string) => {
    setPayee(name);
    const p = payees.data?.find((x) => x.name === name);
    if (p?.defaultCategoryId && catOptions.some((c) => c.id === p.defaultCategoryId) && !edit) setCategoryId(p.defaultCategoryId);
    if (p?.defaultAccountId && primaryOptions.some((a) => a.id === p.defaultAccountId) && !edit) setAccountId(p.defaultAccountId);
  };

  const switchLoanMode = (nextMode: "auto" | "manual") => {
    if (nextMode === "manual" && loanMode === "auto" && autoSplitPreview) {
      setLoanPrincipal(autoSplitPreview.principalMinor ? minorToInput(autoSplitPreview.principalMinor) : "");
      setInterest(autoSplitPreview.interestMinor ? minorToInput(autoSplitPreview.interestMinor) : "");
    } else if (nextMode === "auto" && loanMode === "manual") {
      const sum = loanPrincipalMinor + interestMinor + feeMinor;
      if (sum > 0) setEmiTotal(minorToInput(sum));
    }
    setLoanMode(nextMode);
  };

  const handleKindChange = (nextKind: Kind) => {
    setKind(nextKind);
    if (nextKind !== "expense" && nextKind !== "income") setSplits([]);
    setError(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!accountId) return setError("Choose an account.");
    if (kind !== "loan_payment" && amountMinor <= 0) return setError("Enter an amount.");
    const base = { date, note: note.trim(), payee: payee.trim() || undefined };
    let tx: any;
    if (kind === "expense" || kind === "income") {
      if (splits.length) {
        if (splitsTotal !== amountMinor) return setError(`Splits add up to ${formatMoney(splitsTotal, currency)}, not ${formatMoney(amountMinor, currency)}.`);
        tx = { kind, accountId, splits: splits.map((s) => ({ categoryId: s.categoryId, amountMinor: parseMoneyInput(s.amount) ?? 0 })), ...base };
      } else tx = { kind, accountId, amountMinor, categoryId, ...base };
    } else if (kind === "refund") tx = { kind, accountId, amountMinor, categoryId, ...base };
    else if (kind === "transfer" || kind === "card_payment") {
      if (!counterId) return setError("Choose the other account.");
      tx = { kind, fromAccountId: accountId, toAccountId: counterId, amountMinor, ...base };
    } else if (kind === "loan_borrowing") {
      if (!counterId) return setError("Choose the receiving account.");
      tx = { kind, loanAccountId: accountId, toAccountId: counterId, amountMinor, ...base };
    } else if (kind === "loan_payment") {
      if (!counterId) return setError("Choose the loan.");
      if (loanMode === "auto") {
        if (emiTotalMinor <= 0) return setError("Enter the total EMI amount.");
        if (feeMinor > emiTotalMinor) return setError("Fees cannot exceed the total EMI.");
        if (!autoSplitPreview || loanPreview.isFetching) return setError("Wait for the dated principal and interest allocation to load.");
        if (!allocationSignature || reviewedAllocation !== allocationSignature) return setError("Review and confirm the displayed principal and interest allocation.");
        tx = { kind, fromAccountId: accountId, loanAccountId: counterId, emiMinor: emiTotalMinor, feeMinor: feeMinor || undefined, confirmedPrincipalMinor: autoSplitPreview.principalMinor, confirmedInterestMinor: autoSplitPreview.interestMinor, ...base };
      } else {
        if (loanPrincipalMinor + interestMinor + feeMinor <= 0) return setError("Enter principal, interest or fee.");
        tx = { kind, fromAccountId: accountId, loanAccountId: counterId, principalMinor: loanPrincipalMinor, interestMinor: interestMinor || undefined, feeMinor: feeMinor || undefined, ...base };
      }
    }

    try {
      if (edit) {
        const patch: any = { currency, id: edit.id, note: base.note, payee: base.payee ?? null, date };
        if (kind === "loan_payment") {
          const origP = edit.splits.find((s) => s.component === "principal")?.amountMinor ?? 0;
          const origI = edit.splits.find((s) => s.component === "interest")?.amountMinor ?? 0;
          const origF = edit.splits.find((s) => s.component === "fee")?.amountMinor ?? 0;
          const acctChanged = edit.date !== date || edit.accountId !== accountId || (edit.counterAccountId ?? "") !== counterId;
          if (loanMode === "auto") {
            const splitChanged = !!autoSplitPreview && (autoSplitPreview.principalMinor !== origP || autoSplitPreview.interestMinor !== origI);
            if (acctChanged || emiTotalMinor !== edit.amountMinor || feeMinor !== origF || splitChanged) {
              patch.emiMinor = emiTotalMinor;
              patch.feeMinor = feeMinor;
              if (!autoSplitPreview || loanPreview.isFetching) return setError("Wait for the dated principal and interest allocation to load.");
              patch.confirmedPrincipalMinor = autoSplitPreview.principalMinor;
              patch.confirmedInterestMinor = autoSplitPreview.interestMinor;
              patch.accountId = accountId;
              if (counterId) patch.counterAccountId = counterId;
            }
          } else if (acctChanged || loanPrincipalMinor !== origP || interestMinor !== origI || feeMinor !== origF) {
            patch.principalMinor = loanPrincipalMinor;
            patch.interestMinor = interestMinor;
            patch.feeMinor = feeMinor;
            patch.accountId = accountId;
            if (counterId) patch.counterAccountId = counterId;
          }
        } else {
          const structural = edit.date !== date || edit.accountId !== accountId || (edit.counterAccountId ?? "") !== counterId || edit.amountMinor !== amountMinor;
          if (structural) {
            patch.amountMinor = amountMinor;
            patch.accountId = accountId;
            if (counterId) patch.counterAccountId = counterId;
          }
        }
        if (kind === "expense" || kind === "income") {
          if (splits.length) patch.splits = splits.map((s) => ({ categoryId: s.categoryId, amountMinor: parseMoneyInput(s.amount) ?? 0 }));
          else if (categoryId) patch.categoryId = categoryId;
        }
        if (kind === "refund" && categoryId) patch.categoryId = categoryId;
        await update.mutateAsync(patch);
      } else {
        await create.mutateAsync({ currency, transaction: tx });
      }
      void qc.invalidateQueries();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const primaryLabel = kind === "income" || kind === "refund" ? "Into account" : kind === "loan_borrowing" ? "Loan" : kind === "transfer" ? "From" : "Paid from";
  const counterLabel = kind === "card_payment" ? "Card" : kind === "loan_payment" ? "Loan" : kind === "loan_borrowing" ? "Credited to" : "To";
  const canDelete = !!edit && !edit.reversed && edit.kind !== "reversal";

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={edit ? "Edit entry" : "Add entry"} description={edit?.reversed ? "This entry is reversed and cannot be edited." : undefined}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        {!edit ? <Segmented value={kind} onChange={handleKindChange} options={KIND_OPTIONS} className="flex-wrap" /> : <p className="text-sm text-muted">{KIND_OPTIONS.find((o) => o.value === kind)?.label ?? kind}</p>}
        <div className="grid grid-cols-2 gap-3">
          {kind === "loan_payment" ? (
            <div className="col-span-2 flex flex-col gap-3 rounded-xl border border-line bg-surface-2/60 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">EMI calculation</span>
                <Segmented value={loanMode} onChange={switchLoanMode} options={[{ value: "auto", label: "Auto-split EMI" }, { value: "manual", label: "Custom / Prepay" }]} />
              </div>
              {loanMode === "auto" ? (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Total EMI paid">
                    <Input inputMode="decimal" autoFocus placeholder="0.00" value={emiTotal} onChange={(e) => setEmiTotal(e.target.value)} className="text-lg font-semibold tabular-nums" />
                  </Field>
                  <Field label="Date">
                    <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
                  </Field>
                  <Field label="Fees (optional)" className="col-span-2">
                    <Input inputMode="decimal" placeholder="0.00" value={fee} onChange={(e) => setFee(e.target.value)} />
                  </Field>
                  {autoSplitPreview ? (
                    <div className="col-span-2 rounded-lg border border-line bg-surface px-3 py-2 text-xs">
                      {loanStatus?.terms ? (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-muted">Calculated at {loanStatus.terms.annualRateBps / 100}% p.a.</span>
                          <span className="font-medium tabular-nums">
                            Principal <span className="text-income">{formatMoney(autoSplitPreview.principalMinor, currency)}</span> · Interest <span className="text-expense">{formatMoney(autoSplitPreview.interestMinor, currency)}</span>
                            {feeMinor > 0 ? <> · Fee <span>{formatMoney(feeMinor, currency)}</span></> : null}
                          </span>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-amber-700 dark:text-amber-300">Loan terms not set</span>
                            <span className="font-medium tabular-nums">
                              Principal <span className="text-income">{formatMoney(autoSplitPreview.principalMinor, currency)}</span> · Interest <span className="text-expense">{formatMoney(autoSplitPreview.interestMinor, currency)}</span>
                              {feeMinor > 0 ? <> · Fee <span>{formatMoney(feeMinor, currency)}</span></> : null}
                            </span>
                          </div>
                          <span className="text-muted">
                            {feeMinor > 0 ? "Amount after fees reduces principal." : "Full payment reduces principal."} Set rate &amp; tenure on the loan page to auto-split interest.
                          </span>
                        </div>
                      )}
                    </div>
                  ) : null}
                  {loanPreview.error ? <ErrorNote error={loanPreview.error} /> : null}
                  <label className="col-span-2 flex items-start gap-2 text-xs text-muted">
                    <input type="checkbox" disabled={!allocationSignature || loanPreview.isFetching} checked={!!allocationSignature && reviewedAllocation === allocationSignature} onChange={(e) => setReviewedAllocation(e.target.checked ? allocationSignature : null)} className="mt-0.5" />
                    <span>I have reviewed and confirm these estimated principal and interest amounts.</span>
                  </label>
                  <p className="col-span-2 text-xs text-muted">Saving submits these exact dated amounts. If the balance or loan terms change before posting, the server rejects the payment.</p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Principal">
                    <Input inputMode="decimal" autoFocus placeholder="0.00" value={loanPrincipal} onChange={(e) => setLoanPrincipal(e.target.value)} className="text-lg font-semibold tabular-nums" />
                  </Field>
                  <Field label="Date">
                    <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
                  </Field>
                  <Field label="Interest">
                    <Input inputMode="decimal" placeholder="0.00" value={interest} onChange={(e) => setInterest(e.target.value)} />
                  </Field>
                  <Field label="Fees">
                    <Input inputMode="decimal" placeholder="0.00" value={fee} onChange={(e) => setFee(e.target.value)} />
                  </Field>
                  <p className="col-span-2 text-xs text-muted tabular-nums">
                    Total debit: <strong>{formatMoney(loanPrincipalMinor + interestMinor + feeMinor, currency)}</strong>
                  </p>
                </div>
              )}
            </div>
          ) : (
            <>
              <Field label="Amount" className="col-span-2 sm:col-span-1">
                <Input inputMode="decimal" autoFocus placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} className="text-lg font-semibold tabular-nums" />
              </Field>
              <Field label="Date" className="col-span-2 sm:col-span-1">
                <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
              </Field>
            </>
          )}
          <Field label={primaryLabel} className={COUNTER_TYPES[kind] ? "" : "col-span-2"}>
            <Select value={accountId} onChange={(e) => setAccountId(e.target.value)} required>
              {primaryOptions.length ? null : <option value="">No matching account</option>}
              {primaryOptions.map((a) => <option key={a.id} value={a.id}>{a.name}{a.type === "credit_card" ? " (card)" : ""}</option>)}
            </Select>
          </Field>
          {COUNTER_TYPES[kind] ? (
            <Field label={counterLabel}>
              <Select value={counterId} onChange={(e) => setCounterId(e.target.value)} required>
                {counterOptions.length ? null : <option value="">No matching account</option>}
                {counterOptions.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Select>
            </Field>
          ) : null}
          {kind === "transfer" && active.find((a) => a.id === counterId)?.type === "loan" ? (
            <p className="col-span-2 rounded-lg border border-line bg-surface-2/70 px-3 py-2 text-xs text-muted">
              Transfers to a loan reduce <strong>principal only</strong>. Use <strong>EMI</strong> to record principal, interest, and fee splits.
            </p>
          ) : null}
          {(kind === "expense" || kind === "income" || kind === "refund") && !splits.length ? (
            <Field label="Category" className="col-span-2 sm:col-span-1">
              <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>{catOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
            </Field>
          ) : null}
          {kind !== "transfer" ? (
            <Field
              label="Payee"
              className={kind === "expense" || kind === "income" || kind === "refund" ? "col-span-2 sm:col-span-1" : "col-span-2"}
              hint={payees.data?.length && !payee ? `Recent: ${payees.data.slice(0, 3).map((p) => p.name).join(", ")}` : undefined}
            >
              <div className="relative">
                <Input
                  placeholder="Who was paid / who paid you"
                  value={payee}
                  role="combobox"
                  aria-expanded={payeeOpen && !!(payees.data?.length)}
                  aria-autocomplete="list"
                  onFocus={() => setPayeeOpen(true)}
                  onBlur={() => {
                    setTimeout(() => setPayeeOpen(false), 120);
                    choosePayee(payee);
                  }}
                  onChange={(e) => {
                    setPayee(e.target.value);
                    setPayeeQuery(e.target.value);
                    setPayeeOpen(true);
                    setPayeeIdx(-1);
                  }}
                  onKeyDown={(e) => {
                    const list = payees.data ?? [];
                    if (!payeeOpen || !list.length) return;
                    if (e.key === "ArrowDown") { e.preventDefault(); setPayeeIdx((i) => Math.min(list.length - 1, i + 1)); }
                    else if (e.key === "ArrowUp") { e.preventDefault(); setPayeeIdx((i) => Math.max(0, i - 1)); }
                    else if (e.key === "Enter" && payeeIdx >= 0 && list[payeeIdx]) {
                      e.preventDefault();
                      choosePayee(list[payeeIdx].name);
                      setPayeeOpen(false);
                      setPayeeIdx(-1);
                    } else if (e.key === "Escape") {
                      setPayeeOpen(false);
                    }
                  }}
                />
                {payeeOpen && payees.data?.length ? (
                  <ul
                    role="listbox"
                    className="absolute left-0 right-0 top-full z-30 mt-1 max-h-48 overflow-auto rounded-lg border border-line bg-surface p-1 shadow-xl text-sm"
                  >
                    {payees.data.map((p, idx) => {
                      const catName = p.defaultCategoryId ? categories.data?.find((c) => c.id === p.defaultCategoryId)?.name : null;
                      return (
                        <li key={p.id} role="option" aria-selected={idx === payeeIdx}>
                          <button
                            type="button"
                            className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left ${idx === payeeIdx ? "bg-accent-soft text-accent" : "hover:bg-surface-2"}`}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              choosePayee(p.name);
                              setPayeeOpen(false);
                              setPayeeIdx(-1);
                            }}
                          >
                            <span className="truncate font-medium">{p.name}</span>
                            {catName ? <span className="text-[11px] text-muted shrink-0">{catName}</span> : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </div>
            </Field>
          ) : null}
          <Field label="Note" className="col-span-2"><Textarea rows={2} className="min-h-14" placeholder="Optional" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
        {kind === "expense" || kind === "income" ? (
          <div className="rounded-lg border border-line p-3">
            <div className="flex items-center justify-between"><p className="text-sm font-medium">Split across categories</p><Button type="button" size="sm" variant="ghost" onClick={() => setSplits((s) => (s.length ? [...s, { categoryId: catOptions[0]?.id ?? "", amount: "" }] : [{ categoryId, amount }, { categoryId: catOptions[0]?.id ?? "", amount: "" }]))}>{splits.length ? "Add split" : "Split"}</Button></div>
            {splits.length ? (
              <div className="mt-2 flex flex-col gap-2">
                {splits.map((s, i) => (
                  <div key={i} className="grid grid-cols-[1fr_7rem_auto] gap-2">
                    <Select value={s.categoryId} onChange={(e) => setSplits((all) => all.map((x, j) => (j === i ? { ...x, categoryId: e.target.value } : x)))}>{catOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
                    <Input inputMode="decimal" placeholder="0.00" value={s.amount} onChange={(e) => setSplits((all) => all.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
                    <Button type="button" size="sm" variant="ghost" onClick={() => setSplits((all) => all.filter((_, j) => j !== i))}>Remove</Button>
                  </div>
                ))}
                <p className={`text-xs ${splitsTotal === amountMinor ? "text-muted" : "text-expense"}`}>Splits: {formatMoney(splitsTotal, currency)} of {formatMoney(amountMinor, currency)}</p>
              </div>
            ) : null}
          </div>
        ) : null}
        {dupes.length ? (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            <p className="flex items-center gap-2 font-medium"><AlertTriangle className="size-4" /> Possible duplicate</p>
            <ul className="mt-1 text-muted">{dupes.slice(0, 3).map((d) => <li key={d.id}>{fmtDate(d.date)} · {d.payee?.name || d.note || d.kind} · <Money minor={d.amountMinor} currency={currency} tone="none" /></li>)}</ul>
            <p className="mt-1 text-xs text-muted">Save anyway if this is a separate payment.</p>
          </div>
        ) : null}
        <ErrorNote error={error ? { message: error } : null} />
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-line">
          <div>
            {canDelete ? (
              confirmDelete ? (
                <div className="flex items-center gap-1.5">
                  <Button type="button" variant="danger" size="sm" loading={del.isPending} onClick={() => del.mutate({ currency, id: edit.id }, { onSuccess: () => onOpenChange(false) })}>Confirm reverse</Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>Keep</Button>
                </div>
              ) : (
                <Button type="button" variant="ghost" size="sm" className="text-expense hover:text-expense" onClick={() => setConfirmDelete(true)}><Trash2 className="size-3.5" /> Reverse entry</Button>
              )
            ) : edit?.reversed ? <Pill tone="warn">Reversed</Pill> : null}
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="primary" loading={busy} disabled={!!edit?.reversed}>{edit ? "Save changes" : "Save entry"}</Button>
          </div>
        </div>
      </form>
    </Sheet>
  );
}
