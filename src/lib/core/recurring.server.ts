import { randomUUID } from "node:crypto";
import type { Ctx } from "./db.server.ts";
import { audit } from "./db.server.ts";
import { fail, notFound } from "./errors.ts";
import type { Currency } from "./money.ts";
import { addDays, addMonthsAnchored, isISODate, todayISO } from "./dates.ts";
import { createTransaction, type NewTransaction } from "./ledger.server.ts";

export type Recurring = { id: string; name: string; template: NewTransaction; frequency: "weekly" | "monthly" | "quarterly" | "yearly"; nextDate: string; lastPosted: string | null; active: boolean; createdAt: string };
const toView = (r: any): Recurring => ({ id: r.id, name: r.name, template: r.template, frequency: r.frequency, nextDate: String(r.next_date).slice(0, 10), lastPosted: r.last_posted ? String(r.last_posted).slice(0, 10) : null, active: r.active, createdAt: new Date(r.created_at).toISOString() });
export function advance(date: string, frequency: Recurring["frequency"], anchorDay = Number(date.slice(8, 10))) {
  return frequency === "weekly" ? addDays(date, 7) : frequency === "monthly" ? addMonthsAnchored(date, 1, anchorDay) : frequency === "quarterly" ? addMonthsAnchored(date, 3, anchorDay) : addMonthsAnchored(date, 12, anchorDay);
}
export async function listRecurring(ctx: Ctx, currency: Currency, includeInactive = false) {
  const r = await ctx.db.query(`SELECT * FROM tally_recurring WHERE owner_id=$1 AND currency=$2 ${includeInactive ? "" : "AND active"} ORDER BY next_date`, [ctx.owner, currency]);
  return r.rows.map(toView);
}
export async function createRecurring(ctx: Ctx, currency: Currency, input: { name: string; template: NewTransaction; frequency: Recurring["frequency"]; nextDate: string }) {
  if (!input.name.trim()) fail("invalid_args", "Give the recurring entry a name.");
  if (!isISODate(input.nextDate)) fail("invalid_date", "Next date must be YYYY-MM-DD.");
  const id = randomUUID();
  await ctx.db.query("INSERT INTO tally_recurring(owner_id,currency,id,name,template,frequency,next_date) VALUES($1,$2,$3,$4,$5,$6,$7)", [ctx.owner, currency, id, input.name.trim(), JSON.stringify({ ...input.template, date: input.nextDate, scheduleAnchorDay: Number(input.nextDate.slice(8, 10)) }), input.frequency, input.nextDate]);
  await audit(ctx, "recurring.create", "recurring", id, { name: input.name });
  return (await listRecurring(ctx, currency, true)).find((r) => r.id === id)!;
}
export async function updateRecurring(ctx: Ctx, currency: Currency, id: string, patch: Partial<{ name: string; template: NewTransaction; frequency: Recurring["frequency"]; nextDate: string; active: boolean }>) {
  const r = await ctx.db.query("SELECT * FROM tally_recurring WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  if (!r.rows[0]) notFound("Recurring entry");
  if (patch.nextDate && !isISODate(patch.nextDate)) fail("invalid_date", "Next date must be YYYY-MM-DD.");
  const anchorDay = patch.nextDate ? Number(patch.nextDate.slice(8, 10)) : (r.rows[0].template.scheduleAnchorDay ?? Number(String(r.rows[0].next_date).slice(8, 10)));
  const template = patch.template || patch.nextDate ? { ...(patch.template ?? r.rows[0].template), ...(patch.nextDate ? { date: patch.nextDate } : {}), scheduleAnchorDay: anchorDay } : null;
  await ctx.db.query("UPDATE tally_recurring SET name=coalesce($4,name), template=coalesce($5,template), frequency=coalesce($6,frequency), next_date=coalesce($7,next_date), active=coalesce($8,active) WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id, patch.name ?? null, template ? JSON.stringify(template) : null, patch.frequency ?? null, patch.nextDate ?? null, patch.active ?? null]);
  await audit(ctx, "recurring.update", "recurring", id, { ...patch, template: patch.template ? "changed" : undefined });
  return (await listRecurring(ctx, currency, true)).find((x) => x.id === id)!;
}
export async function deleteRecurring(ctx: Ctx, currency: Currency, id: string) {
  const r = await ctx.db.query("DELETE FROM tally_recurring WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  if (!r.rowCount) notFound("Recurring entry");
  await audit(ctx, "recurring.delete", "recurring", id);
  return { deleted: true };
}
/** Posts the next occurrence (optionally overriding date/amount) and schedules the following one. */
export async function postRecurring(ctx: Ctx, currency: Currency, id: string, overrides: { date?: string; amountMinor?: number; skip?: boolean } = {}) {
  const r = await ctx.db.query("SELECT * FROM tally_recurring WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  const rec = r.rows[0] ? toView(r.rows[0]) : notFound("Recurring entry");
  const next = advance(rec.nextDate, rec.frequency, Number((rec.template as any).scheduleAnchorDay) || Number(rec.nextDate.slice(8, 10)));
  if (overrides.skip) {
    await ctx.db.query("UPDATE tally_recurring SET next_date=$4 WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id, next]);
    await audit(ctx, "recurring.skip", "recurring", id, { nextDate: next });
    return { skipped: true, nextDate: next, transaction: null };
  }
  const date = overrides.date ?? rec.nextDate;
  const template: any = { ...rec.template, date };
  if (overrides.amountMinor !== undefined) {
    if (template.kind === "loan_payment") {
      template.emiMinor = overrides.amountMinor;
      delete template.principalMinor;
      delete template.interestMinor;
    } else if ("amountMinor" in template) {
      template.amountMinor = overrides.amountMinor;
    } else if ("principalMinor" in template) {
      template.principalMinor = overrides.amountMinor;
    }
  }
  if (template.kind === "loan_payment" && template.emiMinor !== undefined) {
    fail("confirmation_required", "Estimated recurring loan payments must be recorded manually after reviewing the exact principal and interest allocation.");
  }
  const tx = await createTransaction(ctx, currency, template as NewTransaction, { source: "recurring" });
  await ctx.db.query("UPDATE tally_recurring SET next_date=$4, last_posted=$5 WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id, next, date]);
  await audit(ctx, "recurring.post", "recurring", id, { date, transactionId: tx.id, nextDate: next });
  return { skipped: false, nextDate: next, transaction: tx };
}
export { todayISO };
