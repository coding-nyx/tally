import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { AlertTriangle, ArrowLeftRight, Check, CheckCircle2, RefreshCw, Scale, Sparkles, Upload } from "lucide-react";
import { call, useAction, useOp } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Button, Empty, ErrorNote, Field, Input, Money, PageHeader, Panel, Pill, Select, Spinner, Stat } from "@/components/ui/primitives";
import { TransactionSheet } from "@/components/transaction-sheet";
import { TYPE_LABEL, fmtDate } from "@/components/format";
import { todayISO } from "@/lib/core/dates";
import { formatMoney, minorToInput, parseMoneyInput } from "@/lib/core/money";
import type { AccountView } from "@/lib/core/ledger.server";
import type { Category } from "@/lib/core/categories.server";
import type { AccountReconciliationDiagnosis, CrossAccountSuggestion, ReconciliationDiagnosis } from "@/lib/core/reconciliation";
import type { ReconciliationCheckpoint } from "@/lib/core/reconciliation.server";
import { toast } from "sonner";

export const Route = createFileRoute("/reconcile")({ component: ReconcilePage });

type ResolutionChoice = {
  action: "confirm_matched" | "adjust_opening" | "post_adjustment" | "record_expense" | "record_income" | "defer";
  categoryId: string;
  note: string;
};

const GROUPS: Array<{ title: string; types: string[] }> = [
  { title: "Bank & cash", types: ["bank", "cash"] },
  { title: "Credit cards", types: ["credit_card"] },
  { title: "Loans", types: ["loan"] },
  { title: "Investments", types: ["investment"] },
];

const RESOLUTION_LABEL: Record<ReconciliationCheckpoint["resolution"], string> = {
  matched: "Matched",
  opening_adjusted: "Opening adjusted",
  adjustment_posted: "Reconciliation adj.",
  transaction_added: "Entry recorded",
  valuation_updated: "Valuation updated",
  deferred: "Deferred",
};

function ReconcilePage() {
  const { currency } = usePrefs();
  const [asOf, setAsOf] = useState(todayISO());
  const accounts = useOp<AccountView[]>("list_accounts", { currency, asOf });
  const history = useOp<{ items: ReconciliationCheckpoint[]; latestByAccount: Record<string, ReconciliationCheckpoint> }>("list_reconciliations", { currency, limit: 30 });
  const categories = useOp<Category[]>("list_categories", {});

  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [diagnosis, setDiagnosis] = useState<ReconciliationDiagnosis | null>(null);
  const [choices, setChoices] = useState<Record<string, ResolutionChoice>>({});
  const [checking, setChecking] = useState(false);
  const [diagError, setDiagError] = useState<string | null>(null);
  const [txDefaults, setTxDefaults] = useState<any>(null);

  const apply = useAction<any, any>("apply_reconciliation", {
    success: (r) => `Reconciled ${r.applied.length} account${r.applied.length === 1 ? "" : "s"}`,
  });
  const reverseTx = useAction("delete_transaction", { success: "Duplicate entry reversed" });

  const live = useMemo(() => (accounts.data ?? []).filter((a) => !a.archived), [accounts.data]);

  const updateBalanceInput = (accountId: string, value: string) => {
    setInputs((prev) => ({ ...prev, [accountId]: value }));
    setDiagnosis(null);
    setDiagError(null);
  };

  const enteredEntries = useMemo(() => {
    const out: Array<{ account: AccountView; actualMinor: number }> = [];
    for (const a of live) {
      const raw = inputs[a.id];
      if (raw === undefined || raw.trim() === "") continue;
      const parsed = parseMoneyInput(raw);
      if (parsed === null) continue;
      out.push({ account: a, actualMinor: parsed });
    }
    return out;
  }, [live, inputs]);

  const runDiagnose = async (overrideInputs?: Record<string, string>) => {
    const map = overrideInputs ?? inputs;
    const balances: Array<{ accountId: string; actualBalanceMinor: number }> = [];
    for (const a of live) {
      const raw = map[a.id];
      if (raw === undefined || raw.trim() === "") continue;
      const parsed = parseMoneyInput(raw);
      if (parsed === null) {
        setDiagError(`Unreadable balance for ${a.name}.`);
        return;
      }
      balances.push({ accountId: a.id, actualBalanceMinor: parsed });
    }
    if (!balances.length) {
      setDiagError("Enter at least one account's current balance first.");
      return;
    }
    setChecking(true);
    setDiagError(null);
    try {
      const res = await call<ReconciliationDiagnosis>("diagnose_reconciliation", { currency, asOf, balances });
      setDiagnosis(res);
      const nextChoices: Record<string, ResolutionChoice> = {};
      for (const acc of res.accounts) {
        const hasValuedHoldings = acc.findings.some((f) => f.kind === "investment_valuation");
        if (acc.status === "matched") {
          nextChoices[acc.accountId] = { action: "confirm_matched", categoryId: "", note: "" };
        } else if (hasValuedHoldings) {
          nextChoices[acc.accountId] = { action: "defer", categoryId: "", note: "" };
        } else if (acc.findings.some((f) => f.kind === "missing_opening") && acc.canAdjustOpening) {
          nextChoices[acc.accountId] = { action: "adjust_opening", categoryId: "", note: "" };
        } else {
          nextChoices[acc.accountId] = { action: "post_adjustment", categoryId: "", note: "" };
        }
      }
      setChoices(nextChoices);
    } catch (err) {
      setDiagError(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
    }
  };

  const applyAll = async () => {
    if (!diagnosis) return;
    const items = diagnosis.accounts.map((acc) => {
      const c = choices[acc.accountId] ?? { action: acc.status === "matched" ? "confirm_matched" : "defer", categoryId: "", note: "" };
      return {
        accountId: acc.accountId,
        actualBalanceMinor: acc.actualMinor,
        action: acc.status === "matched" ? "confirm_matched" : c.action,
        ...(c.categoryId ? { categoryId: c.categoryId } : {}),
        ...(c.note.trim() ? { note: c.note.trim() } : {}),
      };
    });
    try {
      await apply.mutateAsync({ currency, asOf, items });
      // Refresh diagnostics immediately so user sees updated 0-diff status
      await runDiagnose();
    } catch {
      // toast handled by useAction
    }
  };

  const openSuggestion = (s: CrossAccountSuggestion) => {
    if (s.kind === "loan_payment") {
      setTxDefaults({
        kind: "loan_payment",
        accountId: s.fromAccountId,
        counterAccountId: s.toAccountId,
        date: asOf,
        amountMinor: s.amountMinor,
        principalMinor: s.principalMinor,
        interestMinor: s.interestMinor,
        note: `Reconciliation: ${s.fromAccountName} → ${s.toAccountName}`,
      });
    } else if (s.kind === "loan_borrowing") {
      setTxDefaults({
        kind: "loan_borrowing",
        accountId: s.fromAccountId,
        counterAccountId: s.toAccountId,
        date: asOf,
        amountMinor: s.amountMinor,
        note: `Loan disbursal: ${s.fromAccountName} → ${s.toAccountName}`,
      });
    } else {
      setTxDefaults({
        kind: s.kind,
        accountId: s.fromAccountId,
        counterAccountId: s.toAccountId,
        date: asOf,
        amountMinor: s.amountMinor,
        note: `Reconciliation: ${s.fromAccountName} → ${s.toAccountName}`,
      });
    }
  };

  const openManualFix = (acc: AccountReconciliationDiagnosis) => {
    const cashDelta = acc.liability ? -acc.differenceMinor : acc.differenceMinor;
    if (acc.type === "loan") {
      setTxDefaults({ kind: "loan_payment", counterAccountId: acc.accountId, date: asOf, amountMinor: Math.abs(acc.differenceMinor) });
    } else if (acc.type === "credit_card") {
      setTxDefaults({
        kind: cashDelta < 0 ? "expense" : "card_payment",
        ...(cashDelta < 0 ? { accountId: acc.accountId } : { counterAccountId: acc.accountId }),
        date: asOf,
        amountMinor: Math.abs(acc.differenceMinor),
      });
    } else {
      setTxDefaults({
        kind: cashDelta < 0 ? "expense" : "income",
        accountId: acc.accountId,
        date: asOf,
        amountMinor: Math.abs(acc.differenceMinor),
      });
    }
  };

  if (accounts.isLoading) return <Spinner label="Loading accounts…" />;
  if (accounts.error) return <ErrorNote error={accounts.error} />;

  const latestByAcc = history.data?.latestByAccount ?? {};
  const expenseCats = (categories.data ?? []).filter((c) => c.kind === "expense" && !c.archived);
  const incomeCats = (categories.data ?? []).filter((c) => c.kind === "income" && !c.archived);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Reconcile balances"
        subtitle="Enter the actual balances from your bank, card, loan, and broker apps. Tally compares them against the ledger, spots missing transfers or duplicates, and helps you align every account."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs text-muted">
              <span className="uppercase tracking-wider font-semibold">As of</span>
              <Input type="date" value={asOf} onChange={(e) => { setAsOf(e.target.value); setDiagnosis(null); }} className="!w-40 !min-h-9" />
            </label>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                const pre: Record<string, string> = {};
                for (const a of live) {
                  const base = a.type === "investment" && a.marketValueMinor !== null ? a.marketValueMinor : a.balanceMinor;
                  pre[a.id] = minorToInput(base);
                }
                setInputs(pre);
                setDiagnosis(null);
                setDiagError(null);
              }}
            >
              Prefill with ledger
            </Button>
          </div>
        }
      />

      {!live.length ? (
        <Empty
          title="No active accounts to reconcile"
          hint="Add your bank accounts, cards, loans, or investments first."
          action={<Link to="/accounts" className="btn btn-primary">Go to Accounts</Link>}
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Entered" value={`${enteredEntries.length} / ${live.length}`} sub="Active accounts" />
            <Stat label="Matched" value={diagnosis ? diagnosis.summary.matchedCount : "—"} tone={diagnosis && diagnosis.summary.discrepantCount === 0 ? "income" : "neutral"} />
            <Stat label="Discrepant" value={diagnosis ? diagnosis.summary.discrepantCount : "—"} tone={diagnosis && diagnosis.summary.discrepantCount > 0 ? "expense" : "neutral"} />
            <Stat
              label="Total mismatch"
              value={diagnosis ? formatMoney(diagnosis.summary.totalAbsDifferenceMinor, currency, { compact: true }) : "—"}
              tone={diagnosis && diagnosis.summary.totalAbsDifferenceMinor > 0 ? "expense" : "neutral"}
            />
          </div>

          <Panel
            title="Step 1 · Enter current balances"
            subtitle="For credit cards and loans, enter the current amount owed (positive). Leave any account blank to skip it."
            action={
              <Button variant="primary" size="sm" loading={checking} disabled={!enteredEntries.length} onClick={() => void runDiagnose()}>
                <Scale className="size-4" /> Check inconsistencies
              </Button>
            }
          >
            <div className="flex flex-col gap-5">
              {GROUPS.map((g) => {
                const groupAccounts = live.filter((a) => g.types.includes(a.type));
                if (!groupAccounts.length) return null;
                return (
                  <div key={g.title}>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-muted mb-2">{g.title}</p>
                    <div className="overflow-x-auto rounded-lg border border-line">
                      <table className="table">
                        <thead>
                          <tr>
                            <th className="min-w-[11rem]">Account</th>
                            <th className="text-right whitespace-nowrap">Ledger ({fmtDate(asOf)})</th>
                            <th className="text-right whitespace-nowrap">Actual balance</th>
                            <th className="text-right whitespace-nowrap">Difference</th>
                            <th></th>
                          </tr>
                        </thead>
                        <tbody>
                          {groupAccounts.map((a) => {
                            const baseMinor = a.type === "investment" && a.marketValueMinor !== null ? a.marketValueMinor : a.balanceMinor;
                            const raw = inputs[a.id] ?? "";
                            const parsed = raw.trim() !== "" ? parseMoneyInput(raw) : null;
                            const diff = parsed !== null ? parsed - baseMinor : null;
                            const lastRec = latestByAcc[a.id];
                            return (
                              <tr key={a.id}>
                                <td>
                                  <p className="font-medium">{a.name}</p>
                                  <p className="text-xs text-muted">
                                    {TYPE_LABEL[a.type]}
                                    {a.type === "investment" && a.marketValueMinor !== null ? " · market value" : ""}
                                    {lastRec ? ` · verified ${fmtDate(lastRec.asOf)}` : " · never reconciled"}
                                  </p>
                                </td>
                                <td className="text-right tabular-nums whitespace-nowrap font-medium">
                                  {formatMoney(baseMinor, currency)}
                                </td>
                                <td className="text-right">
                                  <Input
                                    inputMode="decimal"
                                    placeholder={minorToInput(baseMinor)}
                                    value={raw}
                                    onChange={(e) => updateBalanceInput(a.id, e.target.value)}
                                    className="w-36 ml-auto text-right tabular-nums !min-h-9"
                                    aria-label={`Actual balance for ${a.name}`}
                                  />
                                </td>
                                <td className="text-right tabular-nums whitespace-nowrap">
                                  {diff === null ? (
                                    <span className="text-faint text-xs">—</span>
                                  ) : diff === 0 ? (
                                    <Pill tone="income">Matched</Pill>
                                  ) : (
                                    <Money minor={diff} currency={currency} sign className="font-semibold text-expense" tone="none" />
                                  )}
                                </td>
                                <td className="text-right whitespace-nowrap">
                                  {diff === 0 ? (
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => updateBalanceInput(a.id, "")}
                                    >
                                      Clear
                                    </Button>
                                  ) : (
                                    <div className="inline-flex items-center gap-1">
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        title="Copy ledger balance into Actual balance"
                                        onClick={() => updateBalanceInput(a.id, minorToInput(baseMinor))}
                                      >
                                        Use ledger
                                      </Button>
                                      {raw.trim() !== "" ? (
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          onClick={() => updateBalanceInput(a.id, "")}
                                        >
                                          Clear
                                        </Button>
                                      ) : null}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
            </div>
            {diagError ? <div className="mt-3"><ErrorNote error={{ message: diagError }} /></div> : null}
          </Panel>

          {diagnosis ? (
            <Panel
              title="Step 2 · Review & fix inconsistencies"
              subtitle={
                diagnosis.summary.discrepantCount === 0
                  ? "Every entered account matches the ledger. Save checkpoints to record this verification."
                  : `${diagnosis.summary.discrepantCount} account${diagnosis.summary.discrepantCount === 1 ? "" : "s"} need attention. Fix root causes or choose an adjustment below.`
              }
              action={
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="ghost" loading={checking} onClick={() => void runDiagnose()}>
                    <RefreshCw className="size-3.5" /> Re-check
                  </Button>
                  <Button size="sm" variant="primary" loading={apply.isPending} onClick={() => void applyAll()}>
                    <Check className="size-4" /> Apply &amp; save checkpoints
                  </Button>
                </div>
              }
            >
              {diagnosis.crossAccountSuggestions.length ? (
                <div className="mb-4 rounded-xl border border-accent/35 bg-accent-soft/50 p-3.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-accent mb-2 flex items-center gap-1.5">
                    <Sparkles className="size-3.5" /> Cross-account matches found
                  </p>
                  <ul className="divide-y divide-accent/15 text-sm">
                    {diagnosis.crossAccountSuggestions.map((s, idx) => (
                      <li key={idx} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                        <div className="min-w-0">
                          <p className="font-medium flex items-center gap-1.5">
                            <ArrowLeftRight className="size-3.5 text-accent shrink-0" />
                            <span>
                              {s.fromAccountName} → {s.toAccountName} · {formatMoney(s.amountMinor, currency)}
                              {s.kind === "loan_payment" && s.principalMinor !== undefined && s.interestMinor !== undefined
                                ? ` (P ${formatMoney(s.principalMinor, currency, { compact: true })} + I ${formatMoney(s.interestMinor, currency, { compact: true })})`
                                : ""}
                            </span>
                          </p>
                          <p className="text-xs text-muted">{s.reason}</p>
                        </div>
                        <Button size="sm" variant="primary" onClick={() => openSuggestion(s)}>
                          Record {s.kind.replace("_", " ")}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="flex flex-col gap-3">
                {diagnosis.accounts.map((acc) => {
                  const choice = choices[acc.accountId] ?? { action: acc.status === "matched" ? "confirm_matched" : "defer", categoryId: "", note: "" };
                  const cashDelta = acc.liability ? -acc.differenceMinor : acc.differenceMinor;
                  const hasValuedHoldings = acc.findings.some((f) => f.kind === "investment_valuation");
                  return (
                    <div
                      key={acc.accountId}
                      className={`rounded-xl border p-3.5 ${acc.status === "matched" ? "border-income/30 bg-income/5" : "border-line bg-surface-2/40"}`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="font-medium flex items-center gap-2">
                            {acc.status === "matched" ? <CheckCircle2 className="size-4 text-income" /> : <AlertTriangle className="size-4 text-amber-600" />}
                            <span>{acc.name}</span>
                            <Pill tone={acc.status === "matched" ? "income" : "expense"}>
                              {acc.status === "matched" ? "Matched" : `Off by ${formatMoney(acc.differenceMinor, currency, { sign: true })}`}
                            </Pill>
                          </p>
                          <p className="text-xs text-muted mt-0.5 tabular-nums">
                            Ledger {formatMoney(acc.ledgerMinor, currency)} → Actual {formatMoney(acc.actualMinor, currency)}
                          </p>
                        </div>
                        {acc.status === "discrepant" ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Button size="sm" variant="outline" onClick={() => openManualFix(acc)}>
                              Add missing entry
                            </Button>
                            <Link to="/import" search={{ accountId: acc.accountId }} className="btn btn-ghost btn-sm">
                              <Upload className="size-3.5" /> Import statement
                            </Link>
                            {hasValuedHoldings ? (
                              <Link to="/accounts/$id" params={{ id: acc.accountId }} className="btn btn-primary btn-sm">
                                Update holdings
                              </Link>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      {acc.findings.length ? (
                        <ul className="mt-2.5 flex flex-col gap-1.5 text-xs">
                          {acc.findings.map((f, idx) => (
                            <li key={idx} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface px-2.5 py-2">
                              <span className="text-muted">{f.message}</span>
                              {f.kind === "draft_import" ? (
                                <Link to="/import/$id" params={{ id: f.importId }} className="text-accent font-medium hover:underline shrink-0">
                                  Review import
                                </Link>
                              ) : f.kind === "possible_duplicate" ? (
                                <Button
                                  size="sm"
                                  variant="danger"
                                  loading={reverseTx.isPending}
                                  onClick={async () => {
                                    await reverseTx.mutateAsync({ currency, id: f.eventIds[1], note: "Duplicate removed during reconciliation" });
                                    await runDiagnose();
                                  }}
                                >
                                  Reverse duplicate
                                </Button>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      ) : null}

                      {acc.status === "discrepant" && !hasValuedHoldings ? (
                        <div className="mt-3 grid grid-cols-1 sm:grid-cols-[15rem_1fr_1fr] gap-2.5 items-end">
                          <Field label="Resolution">
                            <Select
                              value={choice.action}
                              onChange={(e) => setChoices((prev) => ({ ...prev, [acc.accountId]: { ...choice, action: e.target.value as any } }))}
                            >
                              {acc.canAdjustOpening ? (
                                <option value="adjust_opening">
                                  Adjust opening ({formatMoney(acc.suggestedOpeningMinor ?? 0, currency, { compact: true })})
                                </option>
                              ) : null}
                              <option value="post_adjustment">Post balance adjustment (non-P&amp;L)</option>
                              {acc.type !== "loan" && acc.type !== "investment" && cashDelta < 0 ? (
                                <option value="record_expense">Record as unrecorded expense</option>
                              ) : null}
                              {acc.type !== "loan" && acc.type !== "investment" && cashDelta > 0 ? (
                                <option value="record_income">
                                  {acc.type === "credit_card" ? "Record as refund / credit" : "Record as unrecorded income"}
                                </option>
                              ) : null}
                              <option value="defer">Defer / fix manually later</option>
                            </Select>
                          </Field>
                          {choice.action === "record_expense" || choice.action === "record_income" ? (
                            <Field label="Category">
                              <Select
                                value={choice.categoryId}
                                onChange={(e) => setChoices((prev) => ({ ...prev, [acc.accountId]: { ...choice, categoryId: e.target.value } }))}
                              >
                                <option value="">Default</option>
                                {(choice.action === "record_income" && !acc.liability ? incomeCats : expenseCats).map((c) => (
                                  <option key={c.id} value={c.id}>{c.name}</option>
                                ))}
                              </Select>
                            </Field>
                          ) : (
                            <div className="text-xs text-muted pb-2">
                              {choice.action === "adjust_opening"
                                ? "Shifts opening balance; spending & income reports stay untouched."
                                : choice.action === "post_adjustment"
                                  ? "Posts a reversible reconciliation entry against opening equity (excluded from spending/income)."
                                  : "Records a checkpoint so you can resolve this mismatch later."}
                            </div>
                          )}
                          <Field label="Note (optional)">
                            <Input
                              value={choice.note}
                              onChange={(e) => setChoices((prev) => ({ ...prev, [acc.accountId]: { ...choice, note: e.target.value } }))}
                              placeholder="Optional reason"
                            />
                          </Field>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </Panel>
          ) : null}

          {history.data?.items?.length ? (
            <Panel title="Recent reconciliation checkpoints">
              <div className="overflow-x-auto">
                <table className="table">
                  <thead>
                    <tr>
                      <th>As of</th>
                      <th>Account</th>
                      <th className="text-right">Ledger</th>
                      <th className="text-right">Actual</th>
                      <th className="text-right">Diff</th>
                      <th>Resolution</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.data.items.slice(0, 15).map((r) => (
                      <tr key={r.id}>
                        <td className="whitespace-nowrap">{fmtDate(r.asOf, true)}</td>
                        <td className="font-medium">{r.accountName}</td>
                        <td className="text-right tabular-nums whitespace-nowrap">{formatMoney(r.ledgerMinor, currency)}</td>
                        <td className="text-right tabular-nums whitespace-nowrap">{formatMoney(r.expectedMinor, currency)}</td>
                        <td className="text-right tabular-nums whitespace-nowrap">
                          <Money minor={r.differenceMinor} currency={currency} sign tone={r.differenceMinor === 0 ? "none" : "auto"} />
                        </td>
                        <td>
                          <Pill tone={r.resolution === "matched" ? "income" : r.resolution === "deferred" ? "warn" : "neutral"}>
                            {RESOLUTION_LABEL[r.resolution]}
                          </Pill>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          ) : null}
        </>
      )}

      <TransactionSheet
        open={!!txDefaults}
        onOpenChange={(v) => {
          if (!v) {
            setTxDefaults(null);
            if (diagnosis) {
              toast.info("Refreshing reconciliation diagnostics…");
              void runDiagnose();
            }
          }
        }}
        defaults={txDefaults ?? undefined}
      />
    </div>
  );
}
