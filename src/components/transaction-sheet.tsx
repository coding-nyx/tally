import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { call, useAction, useOp } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Button, Field, Input, Select, Segmented, Sheet, Textarea, Money, ErrorNote } from "@/components/ui/primitives";
import { formatMoney, minorToInput, parseMoneyInput } from "@/lib/core/money";
import { todayISO } from "@/lib/core/dates";
import type { AccountView, TransactionView } from "@/lib/core/ledger.server";
import type { Category } from "@/lib/core/categories.server";
import { fmtDate } from "@/components/format";

type Kind = "expense" | "income" | "transfer" | "card_payment" | "loan_payment" | "refund" | "loan_borrowing";
const KIND_OPTIONS: Array<{ value: Kind; label: string }> = [{ value: "expense", label: "Expense" }, { value: "income", label: "Income" }, { value: "transfer", label: "Transfer" }, { value: "card_payment", label: "Card bill" }, { value: "loan_payment", label: "EMI" }, { value: "refund", label: "Refund" }];
const PRIMARY_TYPES: Record<Kind, string[]> = { expense: ["bank", "cash", "credit_card"], income: ["bank", "cash", "investment"], transfer: ["bank", "cash", "investment"], card_payment: ["bank", "cash"], loan_payment: ["bank", "cash"], refund: ["bank", "cash", "credit_card"], loan_borrowing: ["loan"] };
const COUNTER_TYPES: Partial<Record<Kind, string[]>> = { transfer: ["bank", "cash", "investment", "credit_card", "loan"], card_payment: ["credit_card"], loan_payment: ["loan"], loan_borrowing: ["bank", "cash"] };

export function TransactionSheet({ open, onOpenChange, edit, defaults }: { open: boolean; onOpenChange: (o: boolean) => void; edit?: TransactionView | null; defaults?: Partial<{ kind: Kind; accountId: string; counterAccountId: string; date: string }> }) {
  const { currency } = usePrefs();
  const qc = useQueryClient();
  const accounts = useOp<AccountView[]>("list_accounts", { currency }, { enabled: open });
  const categories = useOp<Category[]>("list_categories", {}, { enabled: open });
  const [kind, setKind] = useState<Kind>("expense");
  const [accountId, setAccountId] = useState("");
  const [counterId, setCounterId] = useState("");
  const [amount, setAmount] = useState("");
  const [interest, setInterest] = useState("");
  const [fee, setFee] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [payee, setPayee] = useState("");
  const [date, setDate] = useState(todayISO());
  const [note, setNote] = useState("");
  const [splits, setSplits] = useState<Array<{ categoryId: string; amount: string }>>([]);
  const [payeeQuery, setPayeeQuery] = useState("");
  const [dupes, setDupes] = useState<TransactionView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const payees = useOp<Array<{ id: string; name: string; defaultCategoryId: string | null; defaultAccountId: string | null }>>("search_payees", { currency, q: payeeQuery, limit: 8 }, { enabled: open && kind !== "transfer" });

  useEffect(() => {
    if (!open) return;
    if (edit) {
      const k = (edit.kind === "loan_borrowing" ? "loan_borrowing" : (edit.kind as Kind)) || "expense";
      setKind(KIND_OPTIONS.some((o) => o.value === k) || k === "loan_borrowing" ? k : "expense");
      setAccountId(edit.accountId ?? ""); setCounterId(edit.counterAccountId ?? "");
      const interestSplit = edit.splits.find((s) => s.component === "interest"), feeSplit = edit.splits.find((s) => s.component === "fee"), principal = edit.splits.find((s) => s.component === "principal");
      setAmount(minorToInput(edit.kind === "loan_payment" ? (principal?.amountMinor ?? 0) : edit.amountMinor));
      setInterest(interestSplit ? minorToInput(interestSplit.amountMinor) : ""); setFee(feeSplit ? minorToInput(feeSplit.amountMinor) : "");
      setCategoryId(edit.categoryId ?? ""); setPayee(edit.payee?.name ?? ""); setDate(edit.date); setNote(edit.note);
      setSplits(edit.splits.length > 1 && (edit.kind === "expense" || edit.kind === "income") ? edit.splits.map((s) => ({ categoryId: s.categoryId, amount: minorToInput(s.amountMinor) })) : []);
    } else {
      setKind(defaults?.kind ?? "expense"); setAccountId(defaults?.accountId ?? ""); setCounterId(defaults?.counterAccountId ?? ""); setAmount(""); setInterest(""); setFee(""); setCategoryId(""); setPayee(""); setDate(defaults?.date ?? todayISO()); setNote(""); setSplits([]);
    }
    setDupes([]); setError(null); setPayeeQuery("");
  }, [open, edit, defaults]);

  const active = useMemo(() => (accounts.data ?? []).filter((a) => !a.archived), [accounts.data]);
  const primaryOptions = active.filter((a) => PRIMARY_TYPES[kind].includes(a.type));
  const counterOptions = active.filter((a) => (COUNTER_TYPES[kind] ?? []).includes(a.type) && a.id !== accountId);
  useEffect(() => { if (!accountId || !primaryOptions.some((a) => a.id === accountId)) { const remembered = payees.data?.find((p) => p.name === payee)?.defaultAccountId; setAccountId(primaryOptions.find((a) => a.id === remembered)?.id ?? primaryOptions[0]?.id ?? ""); } }, [kind, primaryOptions.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (COUNTER_TYPES[kind] && (!counterId || !counterOptions.some((a) => a.id === counterId))) setCounterId(counterOptions[0]?.id ?? ""); }, [kind, counterOptions.length, accountId]); // eslint-disable-line react-hooks/exhaustive-deps
  const catKind = kind === "income" ? "income" : "expense";
  const catOptions = (categories.data ?? []).filter((c) => c.kind === catKind && !c.archived);
  useEffect(() => { if (!categoryId || !catOptions.some((c) => c.id === categoryId)) setCategoryId(catOptions.find((c) => c.id === (kind === "income" ? "income:Pay" : "expense:Uncategorised"))?.id ?? catOptions[0]?.id ?? ""); }, [catKind, catOptions.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const amountMinor = parseMoneyInput(amount) ?? 0;
  const splitsTotal = splits.reduce((s, x) => s + (parseMoneyInput(x.amount) ?? 0), 0);
  useEffect(() => {
    if (!open || edit || !accountId || !amountMinor || !date) { setDupes([]); return; }
    const probeMinor = kind === "loan_payment" ? amountMinor + (parseMoneyInput(interest) ?? 0) + (parseMoneyInput(fee) ?? 0) : amountMinor;
    const handle = setTimeout(() => { call<TransactionView[]>("find_duplicates", { currency, accountId, amountMinor: probeMinor, date }).then(setDupes).catch(() => setDupes([])); }, 350);
    return () => clearTimeout(handle);
  }, [open, edit, accountId, amountMinor, date, currency, kind, interest, fee]);

  const create = useAction<TransactionView, any>("create_transaction", { success: (t) => `Recorded ${formatMoney(t.amountMinor, currency)}` });
  const update = useAction<TransactionView, any>("update_transaction", { success: "Entry updated" });
  const busy = create.isPending || update.isPending;
  const choosePayee = (name: string) => {
    setPayee(name);
    const p = payees.data?.find((x) => x.name === name);
    if (p?.defaultCategoryId && catOptions.some((c) => c.id === p.defaultCategoryId) && !edit) setCategoryId(p.defaultCategoryId);
    if (p?.defaultAccountId && primaryOptions.some((a) => a.id === p.defaultAccountId) && !edit) setAccountId(p.defaultAccountId);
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
    else if (kind === "transfer" || kind === "card_payment") { if (!counterId) return setError("Choose the other account."); tx = { kind, fromAccountId: accountId, toAccountId: counterId, amountMinor, ...base }; }
    else if (kind === "loan_borrowing") { if (!counterId) return setError("Choose the receiving account."); tx = { kind, loanAccountId: accountId, toAccountId: counterId, amountMinor, ...base }; }
    else if (kind === "loan_payment") {
      if (!counterId) return setError("Choose the loan.");
      const i = parseMoneyInput(interest) ?? 0, f = parseMoneyInput(fee) ?? 0;
      if (amountMinor + i + f <= 0) return setError("Enter principal, interest or fee.");
      tx = { kind, fromAccountId: accountId, loanAccountId: counterId, principalMinor: amountMinor, interestMinor: i || undefined, feeMinor: f || undefined, ...base };
    }
    try {
      if (edit) {
        const patch: any = { currency, id: edit.id, note: base.note, payee: base.payee ?? null, date };
        const structural = edit.date !== date || edit.accountId !== accountId || (edit.counterAccountId ?? "") !== counterId || (kind === "loan_payment" ? false : edit.amountMinor !== amountMinor);
        if (structural) { patch.amountMinor = kind === "loan_payment" ? amountMinor + (parseMoneyInput(interest) ?? 0) + (parseMoneyInput(fee) ?? 0) : amountMinor; patch.accountId = accountId; if (counterId) patch.counterAccountId = counterId; }
        if (kind === "expense" || kind === "income") { if (splits.length) patch.splits = splits.map((s) => ({ categoryId: s.categoryId, amountMinor: parseMoneyInput(s.amount) ?? 0 })); else if (categoryId) patch.categoryId = categoryId; }
        if (kind === "refund" && categoryId) patch.categoryId = categoryId;
        await update.mutateAsync(patch);
      } else await create.mutateAsync({ currency, transaction: tx });
      void qc.invalidateQueries();
      onOpenChange(false);
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };
  const primaryLabel = kind === "income" || kind === "refund" ? "Into account" : kind === "loan_borrowing" ? "Loan" : kind === "transfer" ? "From" : "Paid from";
  const counterLabel = kind === "card_payment" ? "Card" : kind === "loan_payment" ? "Loan" : kind === "loan_borrowing" ? "Credited to" : "To";
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={edit ? "Edit entry" : "Add entry"} description={edit?.reversed ? "This entry is reversed and cannot be edited." : undefined}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        {!edit ? <Segmented value={kind} onChange={setKind} options={KIND_OPTIONS} className="flex-wrap" /> : <p className="text-sm text-muted">{KIND_OPTIONS.find((o) => o.value === kind)?.label ?? kind}</p>}
        <div className="grid grid-cols-2 gap-3">
          <Field label={kind === "loan_payment" ? "Principal" : "Amount"} className="col-span-2 sm:col-span-1">
            <Input inputMode="decimal" autoFocus placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} className="text-lg font-semibold tabular-nums" />
          </Field>
          <Field label="Date" className="col-span-2 sm:col-span-1"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></Field>
          {kind === "loan_payment" ? (<>
            <Field label="Interest"><Input inputMode="decimal" placeholder="0.00" value={interest} onChange={(e) => setInterest(e.target.value)} /></Field>
            <Field label="Fees"><Input inputMode="decimal" placeholder="0.00" value={fee} onChange={(e) => setFee(e.target.value)} /></Field>
          </>) : null}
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
          {(kind === "expense" || kind === "income" || kind === "refund") && !splits.length ? (
            <Field label="Category" className="col-span-2 sm:col-span-1">
              <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>{catOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
            </Field>
          ) : null}
          {kind !== "transfer" ? (
            <Field label="Payee" className={kind === "expense" || kind === "income" || kind === "refund" ? "col-span-2 sm:col-span-1" : "col-span-2"} hint={payees.data?.length && !payee ? `Recent: ${payees.data.slice(0, 3).map((p) => p.name).join(", ")}` : undefined}>
              <Input list="tally-payees" placeholder="Who was paid / who paid you" value={payee} onChange={(e) => { setPayee(e.target.value); setPayeeQuery(e.target.value); }} onBlur={() => choosePayee(payee)} />
              <datalist id="tally-payees">{(payees.data ?? []).map((p) => <option key={p.id} value={p.name} />)}</datalist>
            </Field>
          ) : null}
          <Field label="Note" className="col-span-2"><Textarea rows={2} className="min-h-14" placeholder="Optional" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
        {kind === "expense" || kind === "income" ? (
          <div className="rounded-lg border border-line p-3">
            <div className="flex items-center justify-between"><p className="text-sm font-medium">Split across categories</p><Button type="button" size="sm" variant="ghost" onClick={() => setSplits((s) => (s.length ? [...s, { categoryId: catOptions[0]?.id ?? "", amount: "" }] : [{ categoryId, amount }, { categoryId: catOptions[0]?.id ?? "", amount: "" }]))}>{splits.length ? "Add split" : "Split"}</Button></div>
            {splits.length ? (<div className="mt-2 flex flex-col gap-2">
              {splits.map((s, i) => <div key={i} className="grid grid-cols-[1fr_7rem_auto] gap-2"><Select value={s.categoryId} onChange={(e) => setSplits((all) => all.map((x, j) => (j === i ? { ...x, categoryId: e.target.value } : x)))}>{catOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select><Input inputMode="decimal" placeholder="0.00" value={s.amount} onChange={(e) => setSplits((all) => all.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} /><Button type="button" size="sm" variant="ghost" onClick={() => setSplits((all) => all.filter((_, j) => j !== i))}>Remove</Button></div>)}
              <p className={`text-xs ${splitsTotal === amountMinor ? "text-muted" : "text-expense"}`}>Splits: {formatMoney(splitsTotal, currency)} of {formatMoney(amountMinor, currency)}</p>
            </div>) : null}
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
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!!edit?.reversed}>{edit ? "Save changes" : "Save entry"}</Button>
        </div>
      </form>
    </Sheet>
  );
}
