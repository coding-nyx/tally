import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { useOp, useAction } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Panel, Stat, Button, Field, Input, Select, Sheet, Spinner, ErrorNote, Pill, Segmented, PageHeader } from "@/components/ui/primitives";
import { fmtDate, fmtMonth } from "@/components/format";
import { formatMoney, parseMoneyInput } from "@/lib/core/money";
import { financialYear, todayISO } from "@/lib/core/dates";
import { financialYearOptions } from "@/lib/core/ledger-sign";
import type { AccountView } from "@/lib/core/ledger.server";

export const Route = createFileRoute("/salary")({ component: SalaryPage });
const COMPONENTS = [["basic", "Basic"], ["hra", "HRA"], ["special", "Special allowance"], ["lta", "LTA"], ["bonus", "Bonus / variable"], ["other", "Other earnings"]];
const DEDUCTIONS = [["pf", "Provident fund (EPF)"], ["tds", "Income tax (TDS)"], ["professionalTax", "Professional tax"], ["insurance", "Insurance"], ["other", "Other deductions"]];
const DECLARATIONS = [["80C", "80C (ELSS, PPF, LIC, principal…)"], ["80D", "80D (health insurance)"], ["80CCD1B", "80CCD(1B) NPS"], ["hraExempt", "HRA exemption"], ["homeLoanInterest", "Home loan interest (24b)"], ["other", "Other"]];

function SalaryPage() {
  const { currency } = usePrefs();
  const currentFy = financialYear(todayISO());
  const [fy, setFy] = useState(currentFy);
  const summary = useOp<any>("get_tax_summary", { currency, fy });
  const [open, setOpen] = useState(false);
  const [declOpen, setDeclOpen] = useState(false);
  const [confirmSlipId, setConfirmSlipId] = useState<string | null>(null);
  const [previewRegime, setPreviewRegime] = useState<"new" | "old" | null>(null);
  const del = useAction("delete_pay_slip", { success: "Pay slip removed" });
  const setYear = useAction("set_tax_year", { success: "Tax regime saved" });
  const years = financialYearOptions(currentFy, fy);

  useEffect(() => {
    setPreviewRegime(null);
  }, [fy, summary.data?.year?.regime]);

  if (summary.isLoading) return <Spinner />;
  if (summary.error) return <ErrorNote error={summary.error} />;
  const s = summary.data;
  const c = s.comparison;
  const proj = s.projection;
  const savedRegime: "new" | "old" = s.year.regime === "old" ? "old" : "new";
  const activeRegime: "new" | "old" = previewRegime ?? savedRegime;
  const isPreviewing = activeRegime !== savedRegime;
  const activeCalc = activeRegime === "old" ? c.old : c.new;
  const activeBalanceMinor = activeCalc.totalTaxMinor - s.tdsMinor - (s.year.advanceTaxMinor ?? 0);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Salary & tax"
        subtitle="Pay slips per financial year, TDS tracking and an old-vs-new regime estimate. Estimates only; confirm with your Form 16 / ITR."
        actions={<><Select value={fy} onChange={(e) => setFy(e.target.value)} className="w-36">{years.map((y) => <option key={y} value={y}>FY {y}</option>)}</Select><Button variant="primary" onClick={() => setOpen(true)}><Plus className="size-4" /> Add pay slip</Button></>}
      />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Gross so far" value={formatMoney(s.grossMinor, currency, { compact: true })} sub={`${s.monthsCovered} of 12 months`} />
        <Stat label="TDS deducted" value={formatMoney(s.tdsMinor, currency, { compact: true })} sub={`PF ${formatMoney(s.pfMinor, currency, { compact: true })}`} />
        <Stat
          label={`Estimated tax (${activeRegime}${isPreviewing ? " preview" : ""})`}
          value={formatMoney(activeCalc.totalTaxMinor, currency, { compact: true })}
          sub={`effective ${activeCalc.effectiveRatePct}%`}
        />
        <Stat
          label={activeBalanceMinor >= 0 ? "Still payable" : "Refund due"}
          value={formatMoney(Math.abs(activeBalanceMinor), currency, { compact: true })}
          tone={activeBalanceMinor > 0 ? "expense" : "income"}
          sub={isPreviewing ? `previewing ${activeRegime} regime (saved: ${savedRegime})` : "on income recorded so far"}
        />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel
          title="Regime comparison"
          subtitle={`FY ${fy}${c.new.rulesAssumed ? " · using latest known slabs" : ""} · saved: ${savedRegime} regime`}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                value={activeRegime}
                onChange={(v) => setPreviewRegime(v)}
                options={[{ value: "new", label: "New" }, { value: "old", label: "Old" }]}
              />
              {isPreviewing ? (
                <Button
                  size="sm"
                  variant="primary"
                  loading={setYear.isPending}
                  onClick={() => setYear.mutate({ fy, regime: activeRegime })}
                >
                  Save {activeRegime}
                </Button>
              ) : null}
            </div>
          }
        >
          <div className="overflow-x-auto">
            <table className="table"><thead><tr><th></th><th className="text-right">New regime</th><th className="text-right">Old regime</th></tr></thead><tbody>
              {[["Gross income", "grossMinor"], ["Standard deduction", "standardDeductionMinor"], ["Other deductions", "deductionsMinor"], ["Taxable income", "taxableMinor"], ["Tax on slabs", "slabTaxMinor"], ["Rebate (87A)", "rebateMinor"], ["Surcharge", "surchargeMinor"], ["Cess 4%", "cessMinor"], ["Total tax", "totalTaxMinor"]].map(([label, key]) => <tr key={key} className={key === "totalTaxMinor" ? "font-semibold" : ""}><td>{label}</td><td className="text-right tabular-nums whitespace-nowrap">{formatMoney(c.new[key], currency)}</td><td className="text-right tabular-nums whitespace-nowrap">{formatMoney(c.old[key], currency)}</td></tr>)}
            </tbody></table>
          </div>
          <p className="mt-2 text-sm">{c.recommended === "new" ? "New" : "Old"} regime saves <strong>{formatMoney(c.savingMinor, currency)}</strong> on income recorded so far.{proj ? ` Projected full year (${formatMoney(s.projectedGrossMinor, currency, { compact: true })} gross): new ${formatMoney(proj.new.totalTaxMinor, currency, { compact: true })} vs old ${formatMoney(proj.old.totalTaxMinor, currency, { compact: true })}.` : ""}</p>
          <Button size="sm" variant="ghost" className="mt-2" onClick={() => setDeclOpen(true)}>Declarations &amp; other income</Button>
        </Panel>
        <Panel title="Pay slips" subtitle={`${s.slips.length} recorded`}>
          {s.slips.length ? (
            <div className="overflow-x-auto">
              <table className="table text-sm">
                <thead><tr><th>Month</th><th>Employer</th><th className="text-right">Gross</th><th className="text-right">TDS</th><th className="text-right">Net</th><th></th></tr></thead>
                <tbody>
                  {s.slips.map((p: any) => (
                    <tr key={p.id}>
                      <td className="whitespace-nowrap">{fmtMonth(p.periodMonth)}<p className="text-xs text-muted">{fmtDate(p.payDate)}</p></td>
                      <td className="whitespace-nowrap">{p.employer || "—"}{p.eventId ? <Pill tone="income" className="ml-1">posted</Pill> : null}</td>
                      <td className="text-right tabular-nums whitespace-nowrap">{formatMoney(p.grossMinor, currency, { compact: true })}</td>
                      <td className="text-right tabular-nums whitespace-nowrap">{formatMoney(p.tdsMinor, currency, { compact: true })}</td>
                      <td className="text-right tabular-nums font-medium whitespace-nowrap">{formatMoney(p.netMinor, currency, { compact: true })}</td>
                      <td className="text-right whitespace-nowrap">
                        {confirmSlipId === p.id ? (
                          <span className="inline-flex items-center gap-1">
                            <Button size="sm" variant="danger" onClick={() => del.mutate({ currency, id: p.id }, { onSuccess: () => setConfirmSlipId(null) })}>Remove</Button>
                            <Button size="sm" variant="ghost" onClick={() => setConfirmSlipId(null)}>Cancel</Button>
                          </span>
                        ) : (
                          <Button size="sm" variant="ghost" aria-label="Delete" onClick={() => setConfirmSlipId(p.id)}><Trash2 className="size-3.5" /></Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted">Add each month's pay slip. Gross, PF and TDS feed the tax estimate; the net amount can be posted as salary income to your bank.</p>
          )}
        </Panel>
      </div>
      <PaySlipSheet open={open} onOpenChange={setOpen} />
      <DeclarationsSheet open={declOpen} onOpenChange={setDeclOpen} year={s.year} fy={fy} />
    </div>
  );
}
function PaySlipSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const { currency } = usePrefs();
  const accounts = useOp<AccountView[]>("list_accounts", { currency }, { enabled: open });
  const [employer, setEmployer] = useState(""); const [payDate, setPayDate] = useState(todayISO()); const [month, setMonth] = useState(todayISO().slice(0, 7)); const [comp, setComp] = useState<Record<string, string>>({}); const [ded, setDed] = useState<Record<string, string>>({}); const [post, setPost] = useState("");
  const act = useAction("create_pay_slip", { success: "Pay slip recorded", onSuccess: () => onOpenChange(false) });
  const sum = (o: Record<string, string>) => Object.values(o).reduce((s, v) => s + (parseMoneyInput(v) ?? 0), 0);
  const gross = sum(comp), net = gross - sum(ded);
  return <Sheet open={open} onOpenChange={onOpenChange} title="Add pay slip" wide>
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); const components = Object.fromEntries(Object.entries(comp).filter(([, v]) => v).map(([k, v]) => [k, parseMoneyInput(v) ?? 0])); const deductions = Object.fromEntries(Object.entries(ded).filter(([, v]) => v).map(([k, v]) => [k, parseMoneyInput(v) ?? 0])); act.mutate({ currency, employer, payDate, periodMonth: month, components, deductions, postToAccountId: post || null }); }}>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3"><Field label="Employer"><Input value={employer} onChange={(e) => setEmployer(e.target.value)} /></Field><Field label="Salary month"><Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></Field><Field label="Paid on"><Input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} /></Field></div>
      <div className="grid gap-4 md:grid-cols-2">
        <div><p className="text-sm font-medium mb-2">Earnings</p><div className="grid grid-cols-2 gap-2">{COMPONENTS.map(([k, l]) => <Field key={k} label={l}><Input inputMode="decimal" value={comp[k] ?? ""} onChange={(e) => setComp({ ...comp, [k]: e.target.value })} /></Field>)}</div><p className="mt-2 text-sm text-muted">Gross {formatMoney(gross, currency)}</p></div>
        <div><p className="text-sm font-medium mb-2">Deductions</p><div className="grid grid-cols-2 gap-2">{DEDUCTIONS.map(([k, l]) => <Field key={k} label={l}><Input inputMode="decimal" value={ded[k] ?? ""} onChange={(e) => setDed({ ...ded, [k]: e.target.value })} /></Field>)}</div><p className="mt-2 text-sm text-muted">Net pay <strong>{formatMoney(net, currency)}</strong></p></div>
      </div>
      <Field label="Post net pay as salary income into" hint="Skip if the credit is already recorded or will be imported from the bank statement."><Select value={post} onChange={(e) => setPost(e.target.value)}><option value="">Don't post</option>{(accounts.data ?? []).filter((a) => a.type === "bank").map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
      <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="primary" loading={act.isPending}>Save pay slip</Button></div>
    </form>
  </Sheet>;
}
function DeclarationsSheet({ open, onOpenChange, year, fy }: { open: boolean; onOpenChange: (v: boolean) => void; year: any; fy: string }) {
  const [decl, setDecl] = useState<Record<string, string>>(Object.fromEntries(Object.entries(year.declarations ?? {}).map(([k, v]) => [k, String(Number(v) / 100)])));
  const [other, setOther] = useState(year.otherIncomeMinor ? String(year.otherIncomeMinor / 100) : ""); const [advance, setAdvance] = useState(year.advanceTaxMinor ? String(year.advanceTaxMinor / 100) : "");
  const act = useAction("set_tax_year", { success: "Saved", onSuccess: () => onOpenChange(false) });
  return <Sheet open={open} onOpenChange={onOpenChange} title={`Declarations for FY ${fy}`} description="Annual amounts. Used only for the old-regime estimate, except other income and advance tax.">
    <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); act.mutate({ fy, declarations: Object.fromEntries(Object.entries(decl).filter(([, v]) => v).map(([k, v]) => [k, parseMoneyInput(v) ?? 0])), otherIncomeMinor: parseMoneyInput(other) ?? 0, advanceTaxMinor: parseMoneyInput(advance) ?? 0 }); }}>
      {DECLARATIONS.map(([k, l]) => <Field key={k} label={l}><Input inputMode="decimal" value={decl[k] ?? ""} onChange={(e) => setDecl({ ...decl, [k]: e.target.value })} /></Field>)}
      <Field label="Other income (interest, etc.)" hint="Defaults to interest income recorded in Tally"><Input inputMode="decimal" value={other} onChange={(e) => setOther(e.target.value)} /></Field>
      <Field label="Advance / self-assessment tax paid"><Input inputMode="decimal" value={advance} onChange={(e) => setAdvance(e.target.value)} /></Field>
      <div className="col-span-2 flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="primary" loading={act.isPending}>Save</Button></div>
    </form>
  </Sheet>;
}
