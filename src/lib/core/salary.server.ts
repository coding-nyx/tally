import { randomUUID } from "node:crypto";
import type { Ctx } from "./db.server.ts";
import { audit, num } from "./db.server.ts";
import { fail, notFound } from "./errors.ts";
import type { Currency } from "./money.ts";
import { financialYear, financialYearRange, isISODate } from "./dates.ts";
import { createTransaction, requireAccount } from "./ledger.server.ts";
import { SALARY_INCOME } from "./defaults.ts";
import { compareRegimes, type Regime } from "./tax.ts";

export type PaySlip = { id: string; employer: string; payDate: string; periodMonth: string; fy: string; grossMinor: number; netMinor: number; components: Record<string, number>; deductions: Record<string, number>; tdsMinor: number; eventId: string | null; fileId: string | null; notes: string; createdAt: string };
const toView = (r: any): PaySlip => ({ id: r.id, employer: r.employer, payDate: String(r.pay_date).slice(0, 10), periodMonth: r.period_month, fy: financialYear(String(r.pay_date).slice(0, 10)), grossMinor: num(r.gross_minor), netMinor: num(r.net_minor), components: r.components ?? {}, deductions: r.deductions ?? {}, tdsMinor: num(r.tds_minor), eventId: r.event_id, fileId: r.file_id, notes: r.notes, createdAt: new Date(r.created_at).toISOString() });
const sumValues = (o: Record<string, number> | undefined) => Object.values(o ?? {}).reduce((s, v) => s + (Number.isFinite(v) ? Math.trunc(v) : 0), 0);

export type NewPaySlip = { employer?: string; payDate: string; periodMonth?: string; grossMinor?: number; netMinor?: number; components?: Record<string, number>; deductions?: Record<string, number>; tdsMinor?: number; notes?: string; fileId?: string; postToAccountId?: string | null };
export async function listPaySlips(ctx: Ctx, currency: Currency, opts: { fy?: string; limit?: number } = {}) {
  const range = opts.fy ? financialYearRange(opts.fy) : null;
  const r = await ctx.db.query(`SELECT * FROM tally_pay_slips WHERE owner_id=$1 AND currency=$2 ${range ? "AND pay_date BETWEEN $3 AND $4" : "AND $3::date IS NULL AND $4::date IS NULL"} ORDER BY pay_date DESC LIMIT $5`, [ctx.owner, currency, range?.from ?? null, range?.to ?? null, opts.limit ?? 60]);
  return r.rows.map(toView);
}
export async function createPaySlip(ctx: Ctx, currency: Currency, input: NewPaySlip) {
  if (!isISODate(input.payDate)) fail("invalid_date", "Pay date must be YYYY-MM-DD.");
  const components = input.components ?? {};
  const deductions = input.deductions ?? {};
  const gross = input.grossMinor ?? sumValues(components);
  const totalDeductions = sumValues(deductions);
  const net = input.netMinor ?? gross - totalDeductions;
  if (gross < 0 || net < 0) fail("invalid_amount", "Gross and net pay must be zero or more.");
  if (input.netMinor !== undefined && input.grossMinor !== undefined && Object.keys(deductions).length && gross - totalDeductions !== net) fail("invalid_amount", "Gross minus deductions must equal net pay.");
  const tds = input.tdsMinor ?? num(deductions.tds ?? deductions.TDS ?? deductions.incomeTax ?? 0);
  const periodMonth = input.periodMonth ?? input.payDate.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodMonth)) fail("invalid_args", "Period month must be YYYY-MM.");
  const id = randomUUID();
  let eventId: string | null = null;
  if (input.postToAccountId) {
    await requireAccount(ctx, currency, input.postToAccountId, ["bank", "cash"]);
    const tx = await createTransaction(ctx, currency, { kind: "income", accountId: input.postToAccountId, amountMinor: net, categoryId: SALARY_INCOME, date: input.payDate, note: `Salary ${periodMonth}${input.employer ? ` · ${input.employer}` : ""}`, payee: input.employer || "Salary" }, { source: "salary" });
    eventId = tx.id;
  }
  await ctx.db.query("INSERT INTO tally_pay_slips(owner_id,currency,id,employer,pay_date,period_month,gross_minor,net_minor,components,deductions,tds_minor,event_id,file_id,notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)", [ctx.owner, currency, id, input.employer?.trim() ?? "", input.payDate, periodMonth, gross, net, JSON.stringify(components), JSON.stringify(deductions), tds, eventId, input.fileId ?? null, input.notes ?? ""]);
  await audit(ctx, "payslip.create", "payslip", id, { periodMonth, grossMinor: gross });
  const r = await ctx.db.query("SELECT * FROM tally_pay_slips WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  return toView(r.rows[0]);
}
export async function updatePaySlip(ctx: Ctx, currency: Currency, id: string, patch: Partial<Omit<NewPaySlip, "postToAccountId">>) {
  const r = await ctx.db.query("SELECT * FROM tally_pay_slips WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  if (!r.rows[0]) notFound("Pay slip");
  const cur = toView(r.rows[0]);
  const components = patch.components ?? cur.components;
  const deductions = patch.deductions ?? cur.deductions;
  const gross = patch.grossMinor ?? (patch.components ? sumValues(components) : cur.grossMinor);
  const net = patch.netMinor ?? (patch.components || patch.deductions ? gross - sumValues(deductions) : cur.netMinor);
  if (patch.payDate && !isISODate(patch.payDate)) fail("invalid_date", "Pay date must be YYYY-MM-DD.");
  if (gross < 0 || net < 0) fail("invalid_amount", "Gross and net pay must be zero or more.");
  if (Object.keys(deductions).length && gross - sumValues(deductions) !== net) fail("invalid_amount", "Gross minus deductions must equal net pay.");
  await audit(ctx, "payslip.update", "payslip", id, patch);
  await ctx.db.query("UPDATE tally_pay_slips SET employer=$4, pay_date=$5, period_month=$6, gross_minor=$7, net_minor=$8, components=$9, deductions=$10, tds_minor=$11, notes=$12 WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id, patch.employer ?? cur.employer, patch.payDate ?? cur.payDate, patch.periodMonth ?? cur.periodMonth, gross, net, JSON.stringify(components), JSON.stringify(deductions), patch.tdsMinor ?? num(deductions.tds ?? cur.tdsMinor), patch.notes ?? cur.notes]);
  const after = await ctx.db.query("SELECT * FROM tally_pay_slips WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  return toView(after.rows[0]);
}
export async function deletePaySlip(ctx: Ctx, currency: Currency, id: string) {
  const r = await ctx.db.query("DELETE FROM tally_pay_slips WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  if (!r.rowCount) notFound("Pay slip");
  await audit(ctx, "payslip.delete", "payslip", id);
  return { deleted: true };
}
export type TaxYear = { fy: string; regime: Regime; declarations: Record<string, number>; otherIncomeMinor: number; advanceTaxMinor: number; notes: string };
export async function getTaxYear(ctx: Ctx, fy: string): Promise<TaxYear> {
  const r = await ctx.db.query("SELECT * FROM tally_tax_years WHERE owner_id=$1 AND fy=$2", [ctx.owner, fy]);
  const row = r.rows[0];
  return row ? { fy, regime: row.regime, declarations: row.declarations ?? {}, otherIncomeMinor: num(row.other_income_minor), advanceTaxMinor: num(row.advance_tax_minor), notes: row.notes } : { fy, regime: "new", declarations: {}, otherIncomeMinor: 0, advanceTaxMinor: 0, notes: "" };
}
export async function setTaxYear(ctx: Ctx, input: Partial<TaxYear> & { fy: string }) {
  if (!/^\d{4}-\d{2}$/.test(input.fy)) fail("invalid_args", "Financial year must look like 2025-26.");
  const cur = await getTaxYear(ctx, input.fy);
  const next = { ...cur, ...input };
  await audit(ctx, "tax.year", "tax_year", input.fy, { regime: next.regime });
  await ctx.db.query("INSERT INTO tally_tax_years(owner_id,fy,regime,declarations,other_income_minor,advance_tax_minor,notes,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,now()) ON CONFLICT(owner_id,fy) DO UPDATE SET regime=excluded.regime,declarations=excluded.declarations,other_income_minor=excluded.other_income_minor,advance_tax_minor=excluded.advance_tax_minor,notes=excluded.notes,updated_at=now()", [ctx.owner, input.fy, next.regime, JSON.stringify(next.declarations), next.otherIncomeMinor, next.advanceTaxMinor, next.notes]);
  return next;
}
export async function taxSummary(ctx: Ctx, currency: Currency, fy: string) {
  const slips = await listPaySlips(ctx, currency, { fy, limit: 24 });
  const year = await getTaxYear(ctx, fy);
  const gross = slips.reduce((s, p) => s + p.grossMinor, 0);
  const tds = slips.reduce((s, p) => s + p.tdsMinor, 0);
  const pf = slips.reduce((s, p) => s + num(p.deductions.pf ?? p.deductions.epf ?? p.deductions.PF ?? 0), 0);
  const pt = slips.reduce((s, p) => s + num(p.deductions.professionalTax ?? p.deductions.pt ?? 0), 0);
  const declared = Object.values(year.declarations).reduce((s, v) => s + num(v), 0);
  const oldRegimeDeductions = Math.min(150_000 * 100, pf + num(year.declarations["80C"] ?? 0)) + (declared - num(year.declarations["80C"] ?? 0)) + pt;
  const range = financialYearRange(fy);
  const interest = await ctx.db.query(
    `SELECT coalesce(sum(CASE WHEN p.side='credit' THEN p.amount_minor ELSE -p.amount_minor END),0) AS v FROM tally_journal_postings p JOIN tally_journal_events e ON e.owner_id=p.owner_id AND e.currency=p.currency AND e.id=p.event_id
     WHERE p.owner_id=$1 AND p.currency=$2 AND p.role='income' AND p.category_id='income:Interest' AND e.effective_date BETWEEN $3 AND $4`,
    [ctx.owner, currency, range.from, range.to],
  );
  const otherIncome = year.otherIncomeMinor || num(interest.rows[0].v);
  const comparison = compareRegimes({ fy, grossSalaryMinor: gross, otherIncomeMinor: otherIncome, deductionsOldRegimeMinor: oldRegimeDeductions, hraExemptMinor: num(year.declarations.hraExempt ?? 0), tdsPaidMinor: tds, advanceTaxMinor: year.advanceTaxMinor });
  const monthsCovered = new Set(slips.map((s) => s.periodMonth)).size;
  const projectedGross = monthsCovered && monthsCovered < 12 ? Math.round((gross / monthsCovered) * 12) : gross;
  const projection = monthsCovered && monthsCovered < 12 ? compareRegimes({ fy, grossSalaryMinor: projectedGross, otherIncomeMinor: otherIncome, deductionsOldRegimeMinor: oldRegimeDeductions, hraExemptMinor: num(year.declarations.hraExempt ?? 0), tdsPaidMinor: Math.round((tds / monthsCovered) * 12), advanceTaxMinor: year.advanceTaxMinor }) : null;
  return { fy, currency, year, slips, monthsCovered, grossMinor: gross, tdsMinor: tds, pfMinor: pf, professionalTaxMinor: pt, otherIncomeMinor: otherIncome, oldRegimeDeductionsMinor: oldRegimeDeductions, comparison, projection, projectedGrossMinor: projectedGross, selected: comparison[year.regime] };
}
