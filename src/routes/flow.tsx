import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Check, GitBranch, Plus, Search, Sparkles, Trash2, X } from "lucide-react";
import { useAction, useOp } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Button, Empty, ErrorNote, Field, Input, Money, PageHeader, Panel, Pill, Progress, Segmented, Select, Sheet, Spinner, Stat, Switch, Textarea } from "@/components/ui/primitives";
import { MoneyFlowDiagram, TrailStepGraph } from "@/components/money-flow-diagram";
import { fmtDate, KIND_LABEL } from "@/components/format";
import { financialYear, financialYearRange, monthEnd, monthKey, shiftMonth } from "@/lib/core/dates";
import { formatMoney, minorToInput, parseMoneyInput } from "@/lib/core/money";
import type { AccountView, TransactionView } from "@/lib/core/ledger.server";
import type { FlowEventSnapshot, FlowGraphEdge, FlowGraphNode, FlowSuggestion, MoneyFlowKind, MoneyFlowLinkRole } from "@/lib/core/flows";
import type { MoneyFlowsBundle, MoneyFlowView } from "@/lib/core/flows.server";

export const Route = createFileRoute("/flow")({ component: MoneyFlowPage });

const KIND_META: Record<MoneyFlowKind, { label: string; hint: string }> = {
  transfer_chain: { label: "Account route", hint: "Money moving across your own accounts" },
  investment_route: { label: "Investment route", hint: "Savings routed from bank to investments" },
  pass_through: { label: "Pass-through / Family", hint: "Money received on behalf of someone and returned" },
  reimbursement: { label: "Reimbursement", hint: "Paid upfront and reimbursed back later" },
  other: { label: "Other trail", hint: "Custom multi-step money trail" },
};

type PeriodPreset = "this_month" | "last_month" | "3m" | "fy" | "custom";

function rangeForPreset(preset: PeriodPreset): { from: string; to: string } {
  const cur = monthKey();
  if (preset === "this_month") return { from: `${cur}-01`, to: monthEnd(cur) };
  if (preset === "last_month") {
    const prev = shiftMonth(cur, -1);
    return { from: `${prev}-01`, to: monthEnd(prev) };
  }
  if (preset === "3m") {
    const start = shiftMonth(cur, -2);
    return { from: `${start}-01`, to: monthEnd(cur) };
  }
  return financialYearRange(financialYear(`${cur}-01`));
}

function MoneyFlowPage() {
  const { currency } = usePrefs();
  const [view, setView] = useState<"trails" | "map">("trails");
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "settled" | "archived">("all");
  const [preset, setPreset] = useState<PeriodPreset>("this_month");
  const initRange = useMemo(() => rangeForPreset("this_month"), []);
  const [from, setFrom] = useState(initRange.from);
  const [to, setTo] = useState(initRange.to);
  const [accountFilter, setAccountFilter] = useState("");
  const [excludePassThrough, setExcludePassThrough] = useState(true);

  const [createOpen, setCreateOpen] = useState(false);
  const [seedFlow, setSeedFlow] = useState<Partial<{ title: string; kind: MoneyFlowKind; counterparty: string; excludeFromPnl: boolean; eventIds: string[] }> | null>(null);
  const [editingFlow, setEditingFlow] = useState<MoneyFlowView | null>(null);
  const [addingStepTo, setAddingStepTo] = useState<MoneyFlowView | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [inspectBundle, setInspectBundle] = useState<{ title: string; events: FlowEventSnapshot[] } | null>(null);

  const accounts = useOp<AccountView[]>("list_accounts", { currency });
  const flows = useOp<MoneyFlowsBundle>("list_money_flows", { currency, includeArchived: statusFilter === "archived", includeSuggestions: true });
  const mapQuery = useOp<any>(
    "get_money_flow",
    { currency, from, to, ...(accountFilter ? { accountId: accountFilter } : {}), excludePassThrough, includeEvents: true },
    { enabled: view === "map" },
  );

  const createFlow = useAction("create_money_flow", { success: "Money flow trail saved" });
  const updateFlow = useAction("update_money_flow", { success: "Trail updated" });
  const unlinkStep = useAction("remove_money_flow_link", { success: "Step unlinked" });
  const deleteFlow = useAction("delete_money_flow", { success: "Trail deleted" });
  const dismissSug = useAction("dismiss_money_flow_suggestion", { success: "Suggestion dismissed" });

  const applyPreset = (p: PeriodPreset) => {
    setPreset(p);
    if (p !== "custom") {
      const r = rangeForPreset(p);
      setFrom(r.from);
      setTo(r.to);
    }
  };

  const trackSuggestion = (s: FlowSuggestion) => {
    createFlow.mutate({
      currency,
      title: s.title,
      kind: s.kind,
      status: s.remainingMinor === 0 ? "settled" : "open",
      counterparty: s.counterparty,
      excludeFromPnl: s.excludeFromPnl,
      links: s.links.map((l) => ({ eventId: l.eventId, parentIndex: l.parentIndex, role: l.role, allocatedMinor: l.allocatedMinor })),
    });
  };

  const visibleFlows = useMemo(() => {
    const all = flows.data?.flows ?? [];
    if (statusFilter === "all") return all.filter((f) => f.status !== "archived");
    return all.filter((f) => f.status === statusFilter);
  }, [flows.data, statusFilter]);

  const inspectEdge = (edge: FlowGraphEdge) => {
    const map = mapQuery.data?.eventsById ?? {};
    const events = edge.eventIds.map((id) => map[id]).filter(Boolean);
    setInspectBundle({ title: `${edge.fromLabel} → ${edge.toLabel}`, events });
  };

  const inspectNode = (node: FlowGraphNode) => {
    const map = mapQuery.data?.eventsById ?? {};
    const relatedEdges: FlowGraphEdge[] = [...(mapQuery.data?.edges ?? []), ...(mapQuery.data?.internalTransfers ?? [])].filter(
      (e) => e.fromId === node.id || e.toId === node.id,
    );
    const ids = [...new Set(relatedEdges.flatMap((e) => e.eventIds))];
    const events = ids.map((id) => map[id]).filter(Boolean);
    setInspectBundle({ title: node.label, events });
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Money flow"
        subtitle="Trace where specific money moved across accounts and investments, track family pass-throughs and reimbursements, or inspect your period flow map."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Segmented value={view} onChange={setView} options={[{ value: "trails", label: "Trails & pass-throughs" }, { value: "map", label: "Period flow map" }]} />
            <Button
              variant="primary"
              onClick={() => {
                setSeedFlow(null);
                setEditingFlow(null);
                setCreateOpen(true);
              }}
            >
              <Plus className="size-4" /> New trail
            </Button>
          </div>
        }
      />

      {view === "trails" ? (
        flows.isLoading ? (
          <Spinner label="Loading money trails…" />
        ) : flows.error ? (
          <ErrorNote error={flows.error} />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Open trails" value={flows.data!.summary.openCount} sub={`${flows.data!.summary.settledCount} settled`} />
              <Stat
                label="Held to return"
                value={formatMoney(flows.data!.summary.heldToReturnMinor, currency, { compact: true })}
                tone={flows.data!.summary.heldToReturnMinor > 0 ? "expense" : "neutral"}
                sub="Open pass-throughs"
              />
              <Stat
                label="Owed to you"
                value={formatMoney(flows.data!.summary.owedToYouMinor, currency, { compact: true })}
                tone={flows.data!.summary.owedToYouMinor > 0 ? "income" : "neutral"}
                sub="Open reimbursements"
              />
              <Stat
                label="In transit / routing"
                value={formatMoney(flows.data!.summary.inTransitMinor, currency, { compact: true })}
                sub="Unallocated chain funds"
              />
            </div>

            {flows.data!.suggestions.length ? (
              <Panel
                title={
                  <span className="flex items-center gap-2">
                    <Sparkles className="size-4 text-accent" /> Suggested chains detected from your ledger
                  </span>
                }
                subtitle="Multi-hop account transfers and same-person deposit/return pairs found in the last 90 days."
              >
                <ul className="divide-y divide-line">
                  {flows.data!.suggestions.map((s) => (
                    <li key={s.key} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-3 text-sm">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium flex flex-wrap items-center gap-1.5">
                          <span>{s.title}</span>
                          <Pill tone="accent">{KIND_META[s.kind].label}</Pill>
                          {s.remainingMinor === 0 ? <Pill tone="income">settled</Pill> : <Pill tone="warn">{formatMoney(s.remainingMinor, currency, { compact: true })} remaining</Pill>}
                        </p>
                        <p className="text-xs text-muted mt-0.5">{s.reason}</p>
                        <p className="text-xs text-faint mt-1 truncate">
                          {s.links.map((l) => `${fmtDate(l.date)} ${l.label} (${formatMoney(l.amountMinor, currency, { compact: true })})`).join(" → ")}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Money minor={s.totalMinor} currency={currency} tone="none" className="font-semibold" />
                        <Button size="sm" variant="primary" loading={createFlow.isPending} onClick={() => trackSuggestion(s)}>
                          <Check className="size-3.5" /> Track trail
                        </Button>
                        <Button size="sm" variant="ghost" aria-label="Dismiss" onClick={() => dismissSug.mutate({ currency, key: s.key })}>
                          <X className="size-3.5" />
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </Panel>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Segmented
                value={statusFilter}
                onChange={setStatusFilter}
                options={[
                  { value: "all", label: "Active & settled" },
                  { value: "open", label: "Open" },
                  { value: "settled", label: "Settled" },
                  { value: "archived", label: "Archived" },
                ]}
              />
            </div>

            {visibleFlows.length ? (
              <div className="flex flex-col gap-4">
                {visibleFlows.map((f) => {
                  const rem = f.summary.remainingMinor;
                  const dirLabel =
                    rem === 0
                      ? "Fully traced / settled"
                      : f.summary.settlementDirection === "to_return"
                        ? `${formatMoney(rem, currency)} left to return${f.counterparty ? ` to ${f.counterparty}` : ""}`
                        : f.summary.settlementDirection === "to_receive"
                          ? `${formatMoney(rem, currency)} still owed${f.counterparty ? ` by ${f.counterparty}` : ""}`
                          : `${formatMoney(rem, currency)} not yet deployed`;
                  return (
                    <Panel
                      key={f.id}
                      title={
                        <span className="flex flex-wrap items-center gap-2">
                          <GitBranch className="size-4 text-accent shrink-0" />
                          <span>{f.title}</span>
                          <Pill tone="accent">{KIND_META[f.kind].label}</Pill>
                          <Pill tone={f.status === "settled" || rem === 0 ? "income" : "warn"}>{f.status}</Pill>
                          {f.excludeFromPnl ? <Pill>excluded from P&amp;L</Pill> : null}
                        </span>
                      }
                      subtitle={`${f.counterparty ? `${f.counterparty} · ` : ""}${dirLabel}${f.notes ? ` · ${f.notes}` : ""}`}
                      action={
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button size="sm" variant="outline" onClick={() => setAddingStepTo(f)}>
                            <Plus className="size-3.5" /> Add step
                          </Button>
                          {f.status === "open" ? (
                            <Button size="sm" variant="ghost" onClick={() => updateFlow.mutate({ currency, id: f.id, status: "settled" })}>
                              <Check className="size-3.5" /> Mark settled
                            </Button>
                          ) : f.status === "settled" ? (
                            <Button size="sm" variant="ghost" onClick={() => updateFlow.mutate({ currency, id: f.id, status: "open" })}>
                              Reopen
                            </Button>
                          ) : null}
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setEditingFlow(f);
                              setSeedFlow(null);
                              setCreateOpen(true);
                            }}
                          >
                            Edit
                          </Button>
                          {confirmDeleteId === f.id ? (
                            <>
                              <Button size="sm" variant="danger" onClick={() => deleteFlow.mutate({ currency, id: f.id }, { onSuccess: () => setConfirmDeleteId(null) })}>
                                Delete
                              </Button>
                              <Button size="sm" variant="ghost" onClick={() => setConfirmDeleteId(null)}>Keep</Button>
                            </>
                          ) : (
                            <Button size="sm" variant="ghost" aria-label="Delete" onClick={() => setConfirmDeleteId(f.id)}>
                              <Trash2 className="size-3.5" />
                            </Button>
                          )}
                        </div>
                      }
                    >
                      <div className="mb-3">
                        <div className="flex flex-wrap justify-between text-xs text-muted mb-1 tabular-nums">
                          <span>Source {formatMoney(f.summary.sourceMinor, currency)}</span>
                          <span>
                            {f.kind === "pass_through" || f.kind === "reimbursement"
                              ? `Returned ${formatMoney(f.summary.returnedMinor, currency)} (${f.summary.progressPct}%)`
                              : `Deployed ${formatMoney(f.summary.resolvedOutMinor, currency)} (${f.summary.progressPct}%)`}
                          </span>
                        </div>
                        <Progress value={f.summary.resolvedOutMinor} max={Math.max(1, f.summary.sourceMinor || f.summary.hopMinor)} tone={rem === 0 ? "income" : "accent"} />
                      </div>
                      <TrailStepGraph
                        links={f.links}
                        currency={currency}
                        onUnlink={(linkId) => unlinkStep.mutate({ currency, flowId: f.id, linkId })}
                      />
                    </Panel>
                  );
                })}
              </div>
            ) : statusFilter !== "all" ? (
              <Empty
                title={`No ${statusFilter} trails`}
                hint={
                  (flows.data?.summary.openCount ?? 0) + (flows.data?.summary.settledCount ?? 0) > 0
                    ? `You have ${(flows.data?.summary.openCount ?? 0) + (flows.data?.summary.settledCount ?? 0)} active or settled trails, but none are marked ${statusFilter}.`
                    : `No money trails are currently ${statusFilter}.`
                }
                action={
                  <Button variant="outline" onClick={() => setStatusFilter("all")}>
                    Show active &amp; settled
                  </Button>
                }
              />
            ) : (
              <Empty
                title="No money trails yet"
                hint="Link related transactions to trace where a deposit went across accounts & investments, or track family/reimbursement pass-throughs without distorting your income and spending."
                action={
                  <Button variant="primary" onClick={() => { setSeedFlow(null); setEditingFlow(null); setCreateOpen(true); }}>
                    Create your first trail
                  </Button>
                }
              />
            )}
          </>
        )
      ) : (
        <>
          <Panel compact>
            <div className="flex flex-wrap items-end gap-3">
              <Segmented
                value={preset}
                onChange={applyPreset}
                options={[
                  { value: "this_month", label: "This month" },
                  { value: "last_month", label: "Last month" },
                  { value: "3m", label: "3 months" },
                  { value: "fy", label: "This FY" },
                  { value: "custom", label: "Custom" },
                ]}
              />
              {preset === "custom" ? (
                <>
                  <Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="!min-h-9" /></Field>
                  <Field label="To"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="!min-h-9" /></Field>
                </>
              ) : null}
              <Field label="Account">
                <Select value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)} className="!min-h-9">
                  <option value="">All accounts</option>
                  {(accounts.data ?? []).filter((a) => !a.archived).map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </Select>
              </Field>
              <label className="inline-flex items-center gap-2 text-xs text-muted pb-2 cursor-pointer ml-auto">
                <Switch label="Exclude pass-through flows" checked={excludePassThrough} onCheckedChange={setExcludePassThrough} />
                <span>Exclude pass-throughs</span>
              </label>
            </div>
          </Panel>

          {mapQuery.isLoading ? (
            <Spinner label="Building flow map…" />
          ) : mapQuery.error ? (
            <ErrorNote error={mapQuery.error} />
          ) : mapQuery.data ? (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Stat label="Inflows" value={formatMoney(mapQuery.data.totals.inflowMinor, currency, { compact: true })} tone="income" />
                <Stat label="Spending" value={formatMoney(mapQuery.data.totals.outflowMinor, currency, { compact: true })} tone="expense" />
                <Stat label="To investments" value={formatMoney(mapQuery.data.totals.investmentContributionMinor, currency, { compact: true })} />
                <Stat label="Account transfers" value={formatMoney(mapQuery.data.totals.internalTransferMinor, currency, { compact: true })} sub={`Debt paid ${formatMoney(mapQuery.data.totals.debtPaymentMinor, currency, { compact: true })}`} />
              </div>

              <Panel title="Money flow diagram" subtitle={`${fmtDate(from, true)} – ${fmtDate(to, true)}`}>
                <MoneyFlowDiagram graph={mapQuery.data} currency={currency} onSelectEdge={inspectEdge} onSelectNode={inspectNode} />
              </Panel>

              <div className="grid gap-5 lg:grid-cols-2">
                <Panel title="Account-to-account transfers" subtitle="Internal movements between your own accounts">
                  {mapQuery.data.internalTransfers.length ? (
                    <ul className="divide-y divide-line text-sm">
                      {mapQuery.data.internalTransfers.map((e: FlowGraphEdge) => (
                        <li key={e.id} className="flex items-center justify-between gap-2 py-2.5 row-hover -mx-2 px-2 rounded-lg cursor-pointer" onClick={() => inspectEdge(e)}>
                          <span className="flex items-center gap-1.5 font-medium min-w-0 truncate">
                            <span className="truncate">{e.fromLabel}</span>
                            <ArrowRight className="size-3.5 text-faint shrink-0" />
                            <span className="truncate">{e.toLabel}</span>
                            <span className="text-xs text-muted shrink-0">×{e.count}</span>
                          </span>
                          <Money minor={e.amountMinor} currency={currency} tone="none" className="font-semibold shrink-0" />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted">No internal account-to-account transfers in this period.</p>
                  )}
                </Panel>

                <Panel title="Account flow summary" subtitle="Inflows, internal transfers, and outflows per account">
                  {mapQuery.data.accountSummaries.length ? (
                    <div className="overflow-x-auto">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>Account</th>
                            <th className="text-right">In</th>
                            <th className="text-right">Out</th>
                            <th className="text-right">Net</th>
                          </tr>
                        </thead>
                        <tbody>
                          {mapQuery.data.accountSummaries.map((a: any) => (
                            <tr key={a.accountId}>
                              <td className="font-medium">{a.name}</td>
                              <td className="text-right tabular-nums text-income">{formatMoney(a.inflowMinor + a.internalInMinor, currency, { compact: true })}</td>
                              <td className="text-right tabular-nums text-expense">{formatMoney(a.outflowMinor + a.internalOutMinor, currency, { compact: true })}</td>
                              <td className="text-right tabular-nums font-medium"><Money minor={a.netMinor} currency={currency} sign compact /></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="text-sm text-muted">No account activity in this period.</p>
                  )}
                </Panel>
              </div>
            </>
          ) : null}
        </>
      )}

      <FlowSheet
        open={createOpen}
        onOpenChange={setCreateOpen}
        edit={editingFlow}
        seed={seedFlow}
      />
      <AddStepSheet
        flow={addingStepTo}
        onOpenChange={(o) => !o && setAddingStepTo(null)}
      />
      <Sheet open={!!inspectBundle} onOpenChange={(o) => !o && setInspectBundle(null)} title={inspectBundle?.title ?? "Flow entries"}>
        {inspectBundle ? (
          <div className="flex flex-col gap-3">
            <ul className="divide-y divide-line max-h-96 overflow-auto text-sm">
              {inspectBundle.events.map((ev) => (
                <li key={ev.id} className="flex items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="font-medium truncate">{ev.payeeName || ev.note || KIND_LABEL[ev.kind] || ev.kind}</p>
                    <p className="text-xs text-muted">
                      {fmtDate(ev.date, true)} · {ev.accountName ?? ""}
                      {ev.counterAccountName ? ` → ${ev.counterAccountName}` : ""}
                    </p>
                  </div>
                  <Money minor={ev.amountMinor} currency={currency} tone="none" className="font-semibold shrink-0" />
                </li>
              ))}
            </ul>
            <div className="flex justify-end gap-2 pt-2 border-t border-line">
              <Button variant="ghost" onClick={() => setInspectBundle(null)}>Close</Button>
              {inspectBundle.events.length ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    const b = inspectBundle;
                    setInspectBundle(null);
                    setEditingFlow(null);
                    setSeedFlow({ title: b.title, kind: "transfer_chain", eventIds: b.events.map((e) => e.id) });
                    setCreateOpen(true);
                  }}
                >
                  <GitBranch className="size-4" /> Start trail from these
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}

function FlowSheet({
  open,
  onOpenChange,
  edit,
  seed,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  edit: MoneyFlowView | null;
  seed: Partial<{ title: string; kind: MoneyFlowKind; counterparty: string; excludeFromPnl: boolean; eventIds: string[] }> | null;
}) {
  const { currency } = usePrefs();
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<MoneyFlowKind>("transfer_chain");
  const [counterparty, setCounterparty] = useState("");
  const [excludeFromPnl, setExcludeFromPnl] = useState(false);
  const [notes, setNotes] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Array<{ eventId: string; role: MoneyFlowLinkRole; allocated: string; label: string; amountMinor: number }>>([]);
  const [error, setError] = useState<string | null>(null);

  const txQuery = useOp<{ items: TransactionView[] }>("list_transactions", { currency, q: search.trim() || undefined, limit: 30 }, { enabled: open && !edit });
  const create = useAction("create_money_flow", { success: "Money flow created", onSuccess: () => onOpenChange(false) });
  const update = useAction("update_money_flow", { success: "Money flow updated", onSuccess: () => onOpenChange(false) });

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSearch("");
    if (edit) {
      setTitle(edit.title);
      setKind(edit.kind);
      setCounterparty(edit.counterparty ?? "");
      setExcludeFromPnl(edit.excludeFromPnl);
      setNotes(edit.notes ?? "");
      setSelected([]);
    } else if (seed) {
      setTitle(seed.title ?? "");
      const k = seed.kind ?? "transfer_chain";
      setKind(k);
      setCounterparty(seed.counterparty ?? "");
      setExcludeFromPnl(seed.excludeFromPnl ?? k === "pass_through");
      setNotes("");
      setSelected(
        (seed.eventIds ?? []).map((id, i) => ({
          eventId: id,
          role: i === 0 ? "source" : "hop",
          allocated: "",
          label: `Selected entry #${i + 1}`,
          amountMinor: 0,
        })),
      );
    } else {
      setTitle("");
      setKind("transfer_chain");
      setCounterparty("");
      setExcludeFromPnl(false);
      setNotes("");
      setSelected([]);
    }
  }, [open, edit?.id, seed?.title]); // eslint-disable-line react-hooks/exhaustive-deps

  const addTx = (t: TransactionView) => {
    if (selected.some((s) => s.eventId === t.id)) return;
    const defaultRole: MoneyFlowLinkRole =
      selected.length === 0
        ? "source"
        : kind === "pass_through" || kind === "reimbursement"
          ? "return"
          : t.counterAccountType === "investment"
            ? "destination"
            : "hop";
    setSelected((prev) => [
      ...prev,
      {
        eventId: t.id,
        role: defaultRole,
        allocated: "",
        label: `${fmtDate(t.date)} · ${t.payee?.name || t.note || KIND_LABEL[t.kind]} (${formatMoney(t.amountMinor, currency, { compact: true })})`,
        amountMinor: t.amountMinor,
      },
    ]);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!title.trim()) return setError("Give this money trail a title.");
    if (edit) {
      update.mutate({ currency, id: edit.id, title: title.trim(), kind, counterparty: counterparty.trim() || null, excludeFromPnl, notes });
    } else {
      create.mutate({
        currency,
        title: title.trim(),
        kind,
        counterparty: counterparty.trim() || null,
        excludeFromPnl,
        notes,
        links: selected.map((s, idx) => ({
          eventId: s.eventId,
          parentIndex: idx === 0 ? null : 0,
          role: s.role,
          allocatedMinor: s.allocated.trim() ? (parseMoneyInput(s.allocated) ?? undefined) : undefined,
        })),
      });
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={edit ? "Edit money flow" : "New money flow trail"} wide={!edit}>
      <form className="grid grid-cols-2 gap-3" onSubmit={submit}>
        <Field label="Title" className="col-span-2">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Dad parked ₹50k, Dec bonus → Zerodha" autoFocus required />
        </Field>
        <Field label="Flow type">
          <Select
            value={kind}
            onChange={(e) => {
              const next = e.target.value as MoneyFlowKind;
              setKind(next);
              if (!edit) setExcludeFromPnl(next === "pass_through" || next === "reimbursement");
            }}
          >
            {Object.entries(KIND_META).map(([k, v]) => (
              <option key={k} value={k}>{v.label}</option>
            ))}
          </Select>
        </Field>
        <Field label="Person / Counterparty (optional)">
          <Input value={counterparty} onChange={(e) => setCounterparty(e.target.value)} placeholder="e.g. Dad, Office, Zerodha" />
        </Field>
        <div className="col-span-2 flex items-center justify-between rounded-lg border border-line bg-surface-2/60 px-3 py-2 text-sm">
          <div>
            <p className="font-medium">Exclude from income &amp; spending reports</p>
            <p className="text-xs text-muted">Recommended for pass-through / family money so deposits &amp; returns do not inflate P&amp;L</p>
          </div>
          <Switch label="Exclude from P&L" checked={excludeFromPnl} onCheckedChange={setExcludeFromPnl} />
        </div>
        <Field label="Notes" className="col-span-2">
          <Textarea rows={2} className="min-h-12" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional context" />
        </Field>

        {!edit ? (
          <div className="col-span-2 flex flex-col gap-2.5 rounded-xl border border-line bg-surface-2/40 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-muted">Link transactions ({selected.length})</p>
              <div className="relative w-full sm:w-64">
                <Search className="size-3.5 text-faint absolute left-2.5 top-1/2 -translate-y-1/2" />
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search payee, note…" className="!pl-8 !min-h-8 text-xs" />
              </div>
            </div>

            {selected.length ? (
              <ul className="flex flex-col gap-1.5">
                {selected.map((s, idx) => (
                  <li key={s.eventId} className="grid grid-cols-[1fr_7.5rem_6.5rem_auto] items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs">
                    <span className="truncate font-medium">{s.label}</span>
                    <Select value={s.role} onChange={(e) => setSelected((all) => all.map((x, j) => (j === idx ? { ...x, role: e.target.value as MoneyFlowLinkRole } : x)))} className="!min-h-7 py-0.5 text-xs">
                      <option value="source">Source</option>
                      <option value="hop">Hop</option>
                      <option value="destination">Destination</option>
                      <option value="return">Returned</option>
                    </Select>
                    <Input
                      inputMode="decimal"
                      placeholder={s.amountMinor ? minorToInput(s.amountMinor) : "Full"}
                      value={s.allocated}
                      onChange={(e) => setSelected((all) => all.map((x, j) => (j === idx ? { ...x, allocated: e.target.value } : x)))}
                      className="!min-h-7 py-0.5 text-right text-xs"
                      title="Optional partial allocation"
                    />
                    <Button type="button" size="sm" variant="ghost" onClick={() => setSelected((all) => all.filter((_, j) => j !== idx))}>
                      <X className="size-3.5" />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="h-44 overflow-auto rounded-lg border border-line bg-surface divide-y divide-line text-xs">
              {txQuery.isLoading || txQuery.isFetching ? (
                <p className="p-3 text-muted text-center">Searching transactions…</p>
              ) : (() => {
                const candidates = (txQuery.data?.items ?? []).filter(
                  (t) => !selected.some((s) => s.eventId === t.id) && !["opening", "opening_correction", "reconciliation", "reversal"].includes(t.kind),
                );
                return candidates.length ? (
                  candidates.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => addTx(t)}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-surface-2 transition-colors"
                    >
                      <span className="min-w-0 truncate">
                        <span className="text-muted">{fmtDate(t.date)}</span> ·{" "}
                        <span className="font-medium">{t.payee?.name || t.note || KIND_LABEL[t.kind]}</span>
                        <span className="text-muted"> ({t.accountName}{t.counterAccountName ? ` → ${t.counterAccountName}` : ""})</span>
                      </span>
                      <span className="tabular-nums font-semibold shrink-0">{formatMoney(t.amountMinor, currency)}</span>
                    </button>
                  ))
                ) : (
                  <p className="p-3 text-muted text-center">
                    {search.trim() ? `No transactions matching “${search.trim()}”.` : "No matching unlinked transactions."}
                  </p>
                );
              })()}
            </div>
          </div>
        ) : null}

        {error ? <div className="col-span-2"><ErrorNote error={{ message: error }} /></div> : null}
        <div className="col-span-2 flex justify-end gap-2 pt-2 border-t border-line">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="primary" loading={create.isPending || update.isPending}>
            {edit ? "Save changes" : "Save trail"}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

function AddStepSheet({ flow, onOpenChange }: { flow: MoneyFlowView | null; onOpenChange: (o: boolean) => void }) {
  const { currency } = usePrefs();
  const [search, setSearch] = useState("");
  const [eventId, setEventId] = useState("");
  const [parentLinkId, setParentLinkId] = useState("");
  const [role, setRole] = useState<MoneyFlowLinkRole>("hop");
  const [allocated, setAllocated] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  const txQuery = useOp<{ items: TransactionView[] }>("list_transactions", { currency, q: search.trim() || undefined, limit: 30 }, { enabled: !!flow });
  const addLink = useAction("add_money_flow_link", { success: "Step added to trail", onSuccess: () => onOpenChange(false) });

  useEffect(() => {
    if (!flow) return;
    setError(null);
    setSearch("");
    setEventId("");
    setParentLinkId(flow.links[0]?.id ?? "");
    setRole(flow.kind === "pass_through" || flow.kind === "reimbursement" ? "return" : "destination");
    setAllocated("");
    setNote("");
  }, [flow]);

  if (!flow) return null;
  const linkedIds = new Set(flow.links.map((l) => l.eventId));
  const candidates = (txQuery.data?.items ?? []).filter(
    (t) => !linkedIds.has(t.id) && !["opening", "opening_correction", "reconciliation", "reversal"].includes(t.kind),
  );

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!eventId) return setError("Choose a transaction to link.");
    addLink.mutate({
      currency,
      flowId: flow.id,
      eventId,
      parentLinkId: parentLinkId || null,
      role,
      allocatedMinor: allocated.trim() ? (parseMoneyInput(allocated) ?? undefined) : undefined,
      note,
    });
  };

  return (
    <Sheet open={!!flow} onOpenChange={onOpenChange} title={`Add step to "${flow.title}"`}>
      <form className="grid grid-cols-2 gap-3" onSubmit={submit}>
        <Field label="Find transaction" className="col-span-2">
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search payee, note…" />
        </Field>
        <div className="col-span-2 h-48 overflow-auto rounded-lg border border-line divide-y divide-line text-xs">
          {txQuery.isLoading || txQuery.isFetching ? (
            <p className="p-3 text-muted text-center">Searching transactions…</p>
          ) : candidates.length ? (
            candidates.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setEventId(t.id)}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors ${eventId === t.id ? "bg-accent-soft text-accent" : "hover:bg-surface-2"}`}
              >
                <span className="min-w-0 truncate">
                  {fmtDate(t.date)} · <strong>{t.payee?.name || t.note || KIND_LABEL[t.kind]}</strong> ({t.accountName}
                  {t.counterAccountName ? ` → ${t.counterAccountName}` : ""})
                </span>
                <span className="tabular-nums font-semibold shrink-0">{formatMoney(t.amountMinor, currency)}</span>
              </button>
            ))
          ) : (
            <p className="p-3 text-muted text-center">
              {search.trim() ? `No unlinked transactions matching “${search.trim()}”.` : "No matching unlinked transactions."}
            </p>
          )}
        </div>
        <Field label="Role">
          <Select value={role} onChange={(e) => setRole(e.target.value as MoneyFlowLinkRole)}>
            <option value="source">Source</option>
            <option value="hop">Hop / Transfer</option>
            <option value="destination">Destination</option>
            <option value="return">Returned / Reimbursed</option>
          </Select>
        </Field>
        <Field label="Parent step">
          <Select value={parentLinkId} onChange={(e) => setParentLinkId(e.target.value)}>
            <option value="">None (top-level)</option>
            {flow.links.map((l) => (
              <option key={l.id} value={l.id}>
                {l.role}: {l.event ? `${fmtDate(l.event.date)} · ${formatMoney(l.effectiveMinor, currency, { compact: true })}` : l.id.slice(0, 8)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Partial amount (optional)" hint="Leave blank for full tx">
          <Input inputMode="decimal" value={allocated} onChange={(e) => setAllocated(e.target.value)} placeholder="Full amount" />
        </Field>
        <Field label="Step note">
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
        </Field>
        {error ? <div className="col-span-2"><ErrorNote error={{ message: error }} /></div> : null}
        <div className="col-span-2 flex justify-end gap-2 pt-2 border-t border-line">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="primary" loading={addLink.isPending}>Add step</Button>
        </div>
      </form>
    </Sheet>
  );
}
