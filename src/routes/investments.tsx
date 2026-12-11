import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useOp } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Panel, Stat, Spinner, ErrorNote, Money, Button, Empty, PageHeader } from "@/components/ui/primitives";
import { AllocationBar } from "@/components/charts";
import { HoldingSheet, ValuationSheet } from "@/components/investment-sheets";
import { AccountSheet } from "@/components/account-sheet";
import { HOLDING_LABEL, fmtDate } from "@/components/format";
import { formatMoney } from "@/lib/core/money";

export const Route = createFileRoute("/investments")({ component: InvestmentsPage });
function InvestmentsPage() {
  const { currency } = usePrefs();
  const p = useOp<any>("get_portfolio", { currency });
  const [holdingFor, setHoldingFor] = useState<string | null>(null);
  const [valuation, setValuation] = useState<any>(null);
  const [accountOpen, setAccountOpen] = useState(false);
  if (p.isLoading) return <Spinner />;
  if (p.error) return <ErrorNote error={p.error} />;
  const d = p.data;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Investments"
        subtitle="Manual valuations; contributions flow in as transfers from your bank accounts."
        actions={<Button variant="primary" onClick={() => setAccountOpen(true)}>Add investment account</Button>}
      />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Current value" value={formatMoney(d.valueMinor, currency, { compact: true })} />
        <Stat label="Invested" value={formatMoney(d.costMinor, currency, { compact: true })} />
        <Stat label="Unrealised gain" value={formatMoney(d.gainMinor, currency, { compact: true })} tone={d.gainMinor >= 0 ? "income" : "expense"} sub={d.gainPct !== null ? `${d.gainPct}%` : undefined} />
        <Stat label="Holdings" value={d.accounts.reduce((s: number, a: any) => s + a.holdings.length, 0)} sub={`${d.accounts.length} accounts`} />
      </div>
      {d.allocation.length ? <Panel title="Allocation"><AllocationBar data={d.allocation} currency={currency} /></Panel> : null}
      {!d.accounts.length ? <Empty title="No investment accounts" hint="Create one per broker/platform (Zerodha, Groww, bank FDs, EPF…), then add holdings." action={<Button variant="primary" onClick={() => setAccountOpen(true)}>Add investment account</Button>} /> : null}
      {d.accounts.map((a: any) => (
        <Panel key={a.account.id} title={<Link to="/accounts/$id" params={{ id: a.account.id }} className="hover:underline">{a.account.name}</Link>} subtitle={`${formatMoney(a.valueMinor, currency)} · invested ${formatMoney(a.contributedMinor, currency)}`} action={<Button size="sm" variant="ghost" onClick={() => setHoldingFor(a.account.id)}>Add holding</Button>}>
          {a.holdings.length ? (
            <>
              <ul className="md:hidden divide-y divide-line">
                {a.holdings.map((h: any) => (
                  <li key={h.id} className="py-2.5 first:pt-0 last:pb-0 flex items-start justify-between gap-3 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium truncate">{h.name}</p>
                      <p className="text-xs text-muted">
                        {HOLDING_LABEL[h.type]}
                        {h.latest ? ` · valued ${fmtDate(h.latest.date)}` : " · no valuation"}
                        {h.maturityDate ? ` · matures ${fmtDate(h.maturityDate, true)}` : ""}
                      </p>
                      <Button size="sm" variant="ghost" className="mt-1 -ml-2" onClick={() => setValuation(h)}>Update value</Button>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-semibold tabular-nums">{h.latest ? formatMoney(h.latest.valueMinor, currency) : "—"}</p>
                      <p className="text-xs text-muted tabular-nums">{h.latest ? `cost ${formatMoney(h.latest.costMinor, currency, { compact: true })}` : ""}</p>
                      {h.gainMinor !== null ? (
                        <p className={`text-xs tabular-nums ${h.gainMinor >= 0 ? "text-income" : "text-expense"}`}>
                          {h.gainMinor >= 0 ? "+" : ""}{formatMoney(h.gainMinor, currency, { compact: true })} ({h.gainPct}%)
                        </p>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
              <div className="hidden md:block overflow-x-auto">
                <table className="table">
                  <thead><tr><th>Holding</th><th>Type</th><th className="text-right">Invested</th><th className="text-right">Value</th><th className="text-right">Gain</th><th></th></tr></thead>
                  <tbody>
                    {a.holdings.map((h: any) => (
                      <tr key={h.id}>
                        <td>
                          <p className="font-medium">{h.name}</p>
                          <p className="text-xs text-muted">{h.identifier ?? ""}{h.latest ? ` valued ${fmtDate(h.latest.date)}` : " no valuation"}{h.maturityDate ? ` · matures ${fmtDate(h.maturityDate, true)}` : ""}</p>
                        </td>
                        <td className="text-muted">{HOLDING_LABEL[h.type]}</td>
                        <td className="text-right tabular-nums">{h.latest ? formatMoney(h.latest.costMinor, currency) : "—"}</td>
                        <td className="text-right tabular-nums font-medium">{h.latest ? formatMoney(h.latest.valueMinor, currency) : "—"}</td>
                        <td className={`text-right tabular-nums ${h.gainMinor === null ? "" : h.gainMinor >= 0 ? "text-income" : "text-expense"}`}>
                          {h.gainMinor === null ? "—" : `${h.gainMinor >= 0 ? "+" : ""}${formatMoney(h.gainMinor, currency, { compact: true })} (${h.gainPct}%)`}
                        </td>
                        <td className="text-right"><Button size="sm" variant="ghost" onClick={() => setValuation(h)}>Update</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted">No holdings yet. The account value falls back to the amount transferred in (<Money minor={a.contributedMinor} currency={currency} tone="none" />).</p>
          )}
        </Panel>
      ))}
      <HoldingSheet open={!!holdingFor} onOpenChange={(v) => !v && setHoldingFor(null)} accountId={holdingFor ?? ""} />
      <ValuationSheet open={!!valuation} onOpenChange={(v) => !v && setValuation(null)} holding={valuation} />
      <AccountSheet open={accountOpen} onOpenChange={setAccountOpen} />
    </div>
  );
}
