import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AlertTriangle, Check, Pause, Play, Plus, Repeat, Sparkles, Trash2, X } from "lucide-react";
import { useAction, useOp } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Button, Empty, ErrorNote, Field, Input, Money, PageHeader, Panel, Pill, Select, Sheet, Spinner, Stat, Switch, Textarea } from "@/components/ui/primitives";
import { fmtDate, relativeDays } from "@/components/format";
import { daysBetween, todayISO } from "@/lib/core/dates";
import { formatMoney, minorToInput, parseMoneyInput } from "@/lib/core/money";
import type { AccountView } from "@/lib/core/ledger.server";
import type { Category } from "@/lib/core/categories.server";
import type { SubscriptionsBundle, SubscriptionView } from "@/lib/core/subscriptions.server";
import type { SubscriptionCandidate, SubscriptionFrequency } from "@/lib/core/subscriptions";

export const Route = createFileRoute("/subscriptions")({ component: SubscriptionsPage });

const FREQ_LABEL: Record<SubscriptionFrequency, string> = {
  weekly: "Weekly",
  monthly: "Monthly",
  quarterly: "Quarterly",
  yearly: "Yearly",
};

function SubscriptionsPage() {
  const { currency } = usePrefs();
  const bundle = useOp<SubscriptionsBundle>("list_subscriptions", { currency, includeInactive: true, includeDetected: true });
  const accounts = useOp<AccountView[]>("list_accounts", { currency });
  const categories = useOp<Category[]>("list_categories", {});
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<SubscriptionView | null>(null);
  const [candidateDraft, setCandidateDraft] = useState<SubscriptionCandidate | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const update = useAction("update_subscription", { success: "Subscription updated" });
  const del = useAction("delete_subscription", { success: "Subscription removed" });
  const charge = useAction("record_subscription_charge", { success: "Charge recorded" });
  const dismiss = useAction("dismiss_subscription_candidate", { success: "Suggestion dismissed" });

  if (bundle.isLoading) return <Spinner label="Scanning subscriptions…" />;
  if (bundle.error) return <ErrorNote error={bundle.error} />;

  const d = bundle.data!;
  const active = d.items.filter((i) => i.status === "active");
  const inactive = d.items.filter((i) => i.status !== "active");
  const alerts = d.items.filter((i) => i.health === "price_increased" || i.health === "zombie" || i.health === "overdue");
  const spendAccounts = (accounts.data ?? []).filter((a) => !a.archived && (a.type === "bank" || a.type === "cash" || a.type === "credit_card"));
  const expenseCats = (categories.data ?? []).filter((c) => c.kind === "expense" && !c.archived);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Subscriptions"
        subtitle="Track recurring memberships, SaaS, and utilities. Synced live against your ledger to catch price increases and charges after cancellation."
        actions={
          <Button
            variant="primary"
            onClick={() => {
              setEditing(null);
              setCandidateDraft(null);
              setSheetOpen(true);
            }}
          >
            <Plus className="size-4" /> Add subscription
          </Button>
        }
      />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Monthly burn" value={formatMoney(d.summary.monthlyTotalMinor, currency, { compact: true })} sub={`${d.summary.activeCount} active`} />
        <Stat label="Annual cost" value={formatMoney(d.summary.annualTotalMinor, currency, { compact: true })} sub="Normalized yearly" />
        <Stat
          label="Alerts"
          value={d.summary.alertCount}
          tone={d.summary.alertCount > 0 ? "expense" : "neutral"}
          sub={
            d.summary.zombieCount
              ? `${d.summary.zombieCount} charged after cancel`
              : d.summary.priceIncreaseCount
                ? `${d.summary.priceIncreaseCount} price increase${d.summary.priceIncreaseCount > 1 ? "s" : ""}`
                : "All renewals healthy"
          }
        />
        <Stat
          label="Detected"
          value={d.detected.length}
          tone={d.detected.length > 0 ? "neutral" : "neutral"}
          sub={d.detected.length ? "From statement history" : "None untracked"}
        />
      </div>

      {alerts.length ? (
        <div className="rounded-xl border border-amber-500/35 bg-amber-500/8 px-4 py-3">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 mb-2 flex items-center gap-1.5">
            <AlertTriangle className="size-3.5" /> Subscription alerts
          </p>
          <ul className="divide-y divide-amber-500/15 text-sm">
            {alerts.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <span className="font-medium text-ink">{s.name}</span>{" "}
                  {s.zombieCharge ? (
                    <span className="text-expense">
                      was charged {formatMoney(s.zombieCharge.amountMinor, currency)} on {fmtDate(s.zombieCharge.date, true)} after being cancelled.
                    </span>
                  ) : s.priceDeltaMinor && s.priceDeltaMinor > 0 && s.lastChargedMinor ? (
                    <span className="text-muted">
                      latest charge was <strong className="text-expense">{formatMoney(s.lastChargedMinor, currency)}</strong> (+{formatMoney(s.priceDeltaMinor, currency)} vs expected {formatMoney(s.amountMinor, currency)}).
                    </span>
                  ) : (
                    <span className="text-muted">
                      renewal due {fmtDate(s.effectiveNextBillingDate, true)} ({relativeDays(daysBetween(d.asOf, s.effectiveNextBillingDate))}).
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {s.priceDeltaMinor && s.priceDeltaMinor > 0 && s.lastChargedMinor ? (
                    <Button size="sm" variant="outline" loading={update.isPending} onClick={() => update.mutate({ currency, id: s.id, amountMinor: s.lastChargedMinor })}>
                      Update to {formatMoney(s.lastChargedMinor, currency)}
                    </Button>
                  ) : null}
                  {s.status === "active" && s.accountId ? (
                    <Button size="sm" variant="ghost" loading={charge.isPending} onClick={() => charge.mutate({ currency, id: s.id })}>
                      Record charge
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {d.detected.length ? (
        <Panel
          title={
            <span className="flex items-center gap-2">
              <Sparkles className="size-4 text-accent" /> Detected from your ledger
            </span>
          }
          subtitle="Recurring charges found in your last 18 months of expenses that are not tracked yet."
        >
          <ul className="divide-y divide-line">
            {d.detected.map((c) => {
              const accName = c.accountId ? accounts.data?.find((a) => a.id === c.accountId)?.name : null;
              return (
                <li key={c.merchantKey} className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium truncate">
                      {c.suggestedName} <Pill tone="accent" className="ml-1.5">{FREQ_LABEL[c.frequency]}</Pill>
                    </p>
                    <p className="text-xs text-muted">
                      {c.reason}
                      {accName ? ` · ${accName}` : ""}
                      {" · "}last {fmtDate(c.lastDate, true)}
                      {" · "}next ~{fmtDate(c.nextDate, true)}
                      {c.minAmountMinor !== c.maxAmountMinor ? ` · range ${formatMoney(c.minAmountMinor, currency)}–${formatMoney(c.maxAmountMinor, currency)}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Money minor={c.amountMinor} currency={currency} tone="none" className="font-semibold" />
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        setEditing(null);
                        setCandidateDraft(c);
                        setSheetOpen(true);
                      }}
                    >
                      <Check className="size-3.5" /> Track
                    </Button>
                    <Button size="sm" variant="ghost" aria-label="Dismiss" onClick={() => dismiss.mutate({ currency, merchantKey: c.merchantKey })}>
                      <X className="size-3.5" />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </Panel>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[1.55fr_1fr]">
        <Panel title="Active subscriptions" subtitle={active.length ? "Sorted by next renewal date" : undefined}>
          {active.length ? (
            <ul className="divide-y divide-line">
              {active.map((s) => {
                const daysUntil = daysBetween(d.asOf, s.effectiveNextBillingDate);
                return (
                  <li key={s.id} className="flex flex-col sm:flex-row sm:items-center gap-2.5 py-3">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent">
                        <Repeat className="size-4" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="font-medium truncate">
                          {s.name}
                          <Pill className="ml-2">{FREQ_LABEL[s.frequency]}</Pill>
                          {s.paidCurrentCycle ? <Pill tone="income" className="ml-1.5">paid this cycle</Pill> : null}
                          {s.health === "price_increased" ? <Pill tone="warn" className="ml-1.5">price up</Pill> : null}
                          {s.health === "overdue" ? <Pill tone="expense" className="ml-1.5">overdue</Pill> : null}
                        </p>
                        <p className="text-xs text-muted">
                          {s.accountName ?? "No account linked"}
                          {s.categoryName ? ` · ${s.categoryName}` : ""}
                          {" · "}next {fmtDate(s.effectiveNextBillingDate, true)} ({relativeDays(daysUntil)})
                          {s.lastChargedDate ? ` · last paid ${fmtDate(s.lastChargedDate)}` : ""}
                        </p>
                        {s.trialEndsOn ? <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">Trial ends {fmtDate(s.trialEndsOn, true)}</p> : null}
                      </div>
                    </div>
                    <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0 pl-12 sm:pl-0">
                      <div className="text-left sm:text-right">
                        <Money minor={s.amountMinor} currency={currency} tone="none" className="font-semibold block" />
                        {s.frequency !== "monthly" ? (
                          <span className="text-[11px] text-muted tabular-nums">{formatMoney(s.monthlyMinor, currency, { compact: true })}/mo</span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1">
                        {s.accountId ? (
                          <Button size="sm" variant="ghost" loading={charge.isPending} onClick={() => charge.mutate({ currency, id: s.id })}>
                            Record
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setEditing(s);
                            setCandidateDraft(null);
                            setSheetOpen(true);
                          }}
                        >
                          Edit
                        </Button>
                        <Button size="sm" variant="ghost" title="Pause" aria-label="Pause" onClick={() => update.mutate({ currency, id: s.id, status: "paused" })}>
                          <Pause className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <Empty
              title="No active subscriptions tracked"
              hint="Add your recurring plans manually or click Track on any recurring charge detected from your statements."
              action={
                <Button variant="primary" onClick={() => { setEditing(null); setCandidateDraft(null); setSheetOpen(true); }}>
                  Add subscription
                </Button>
              }
            />
          )}
        </Panel>

        <div className="flex flex-col gap-5">
          <Panel title="Monthly burn by account" subtitle="Active subscriptions normalized per month">
            {d.byAccount.length ? (
              <ul className="divide-y divide-line text-sm">
                {d.byAccount.map((row) => (
                  <li key={row.accountId ?? "none"} className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <p className="font-medium truncate">{row.accountName}</p>
                      <p className="text-xs text-muted">{row.count} subscription{row.count === 1 ? "" : "s"}</p>
                    </div>
                    <Money minor={row.monthlyMinor} currency={currency} tone="none" className="font-semibold" />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">Track active subscriptions to see which cards or banks carry them.</p>
            )}
          </Panel>

          {inactive.length ? (
            <Panel title="Paused & cancelled" subtitle="Retained to catch unexpected post-cancellation charges">
              <ul className="divide-y divide-line text-sm">
                {inactive.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium truncate text-muted">
                        {s.name}
                        <Pill tone={s.zombieCharge ? "expense" : "neutral"} className="ml-2">
                          {s.zombieCharge ? "charged after cancel" : s.status}
                        </Pill>
                      </p>
                      <p className="text-xs text-faint">
                        {formatMoney(s.amountMinor, currency)} / {s.frequency}
                        {s.spent12mMinor > 0 ? ` · ${formatMoney(s.spent12mMinor, currency, { compact: true })} in 12m` : ""}
                      </p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Button size="sm" variant="ghost" title="Resume" aria-label="Resume" onClick={() => update.mutate({ currency, id: s.id, status: "active" })}>
                        <Play className="size-3.5" />
                      </Button>
                      {confirmDeleteId === s.id ? (
                        <>
                          <Button size="sm" variant="danger" onClick={() => del.mutate({ currency, id: s.id }, { onSuccess: () => setConfirmDeleteId(null) })}>
                            Delete
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setConfirmDeleteId(null)}>Keep</Button>
                        </>
                      ) : (
                        <Button size="sm" variant="ghost" aria-label="Delete" onClick={() => setConfirmDeleteId(s.id)}>
                          <Trash2 className="size-3.5" />
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
        </div>
      </div>

      <SubscriptionSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        edit={editing}
        candidate={candidateDraft}
        accounts={spendAccounts}
        categories={expenseCats}
      />
    </div>
  );
}

function SubscriptionSheet({
  open,
  onOpenChange,
  edit,
  candidate,
  accounts,
  categories,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  edit: SubscriptionView | null;
  candidate: SubscriptionCandidate | null;
  accounts: AccountView[];
  categories: Category[];
}) {
  const { currency } = usePrefs();
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [frequency, setFrequency] = useState<SubscriptionFrequency>("monthly");
  const [nextDate, setNextDate] = useState(todayISO());
  const [accountId, setAccountId] = useState("");
  const [categoryId, setCategoryId] = useState("expense:Subscriptions");
  const [status, setStatus] = useState<"active" | "paused" | "cancelled">("active");
  const [autoPay, setAutoPay] = useState(true);
  const [trialEndsOn, setTrialEndsOn] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);

  const create = useAction("create_subscription", { success: "Subscription tracked", onSuccess: () => onOpenChange(false) });
  const update = useAction("update_subscription", { success: "Subscription saved", onSuccess: () => onOpenChange(false) });

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (edit) {
      setName(edit.name);
      setAmount(minorToInput(edit.amountMinor));
      setFrequency(edit.frequency);
      setNextDate(edit.nextBillingDate);
      setAccountId(edit.accountId ?? "");
      setCategoryId(edit.categoryId);
      setStatus(edit.status);
      setAutoPay(edit.autoPay);
      setTrialEndsOn(edit.trialEndsOn ?? "");
      setNotes(edit.notes ?? "");
    } else if (candidate) {
      setName(candidate.suggestedName);
      setAmount(minorToInput(candidate.amountMinor));
      setFrequency(candidate.frequency);
      setNextDate(candidate.nextDate);
      setAccountId(candidate.accountId ?? accounts[0]?.id ?? "");
      setCategoryId(candidate.categoryId || "expense:Subscriptions");
      setStatus("active");
      setAutoPay(true);
      setTrialEndsOn("");
      setNotes("");
    } else {
      setName("");
      setAmount("");
      setFrequency("monthly");
      setNextDate(todayISO());
      setAccountId(accounts[0]?.id ?? "");
      setCategoryId("expense:Subscriptions");
      setStatus("active");
      setAutoPay(true);
      setTrialEndsOn("");
      setNotes("");
    }
  }, [open, edit?.id, candidate?.merchantKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const amountMinor = parseMoneyInput(amount);
    if (!name.trim()) return setError("Enter a subscription name.");
    if (!amountMinor || amountMinor <= 0) return setError("Enter a positive amount.");
    if (edit) {
      update.mutate({
        currency,
        id: edit.id,
        name: name.trim(),
        amountMinor,
        frequency,
        nextBillingDate: nextDate,
        accountId: accountId || null,
        categoryId,
        status,
        autoPay,
        trialEndsOn: trialEndsOn || null,
        notes,
      });
    } else {
      create.mutate({
        currency,
        name: name.trim(),
        merchantKey: candidate?.merchantKey,
        amountMinor,
        frequency,
        nextBillingDate: nextDate,
        lastBilledDate: candidate?.lastDate ?? null,
        accountId: accountId || null,
        categoryId,
        autoPay,
        trialEndsOn: trialEndsOn || null,
        notes,
      });
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={edit ? "Edit subscription" : "Track subscription"}>
      <form className="grid grid-cols-2 gap-3" onSubmit={submit}>
        <Field label="Name" className="col-span-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Netflix, Claude Pro, Spotify…" autoFocus required />
        </Field>
        <Field label="Amount">
          <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" required />
        </Field>
        <Field label="Billing cycle">
          <Select value={frequency} onChange={(e) => setFrequency(e.target.value as SubscriptionFrequency)}>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
            <option value="quarterly">Quarterly</option>
            <option value="yearly">Yearly</option>
          </Select>
        </Field>
        <Field label="Next billing date">
          <Input type="date" value={nextDate} onChange={(e) => setNextDate(e.target.value)} required />
        </Field>
        <Field label="Paid from">
          <Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            <option value="">Unassigned</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}{a.type === "credit_card" ? " (card)" : ""}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Category">
          <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </Select>
        </Field>
        {edit ? (
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value as any)}>
              <option value="active">Active</option>
              <option value="paused">Paused</option>
              <option value="cancelled">Cancelled</option>
            </Select>
          </Field>
        ) : (
          <Field label="Trial ends (optional)">
            <Input type="date" value={trialEndsOn} onChange={(e) => setTrialEndsOn(e.target.value)} />
          </Field>
        )}
        <div className="col-span-2 flex items-center justify-between rounded-lg border border-line bg-surface-2/60 px-3 py-2 text-sm">
          <div>
            <p className="font-medium">Auto-pay enabled</p>
            <p className="text-xs text-muted">Charged automatically to the linked account</p>
          </div>
          <Switch label="Auto-pay enabled" checked={autoPay} onCheckedChange={setAutoPay} />
        </div>
        <Field label="Notes" className="col-span-2">
          <Textarea rows={2} className="min-h-14" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Plan tier, cancel link, renewal reminders…" />
        </Field>
        {error ? <div className="col-span-2"><ErrorNote error={{ message: error }} /></div> : null}
        <div className="col-span-2 flex justify-end gap-2 pt-2 border-t border-line">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="primary" loading={create.isPending || update.isPending}>
            {edit ? "Save changes" : "Track subscription"}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
