import { randomUUID } from "node:crypto";
import type { Ctx } from "./db.server.ts";
import { audit, num } from "./db.server.ts";
import { fail, notFound } from "./errors.ts";
import type { Currency } from "./money.ts";
import { isISODate, todayISO } from "./dates.ts";
import { requireAccount, listAccounts } from "./ledger.server.ts";

export type HoldingType = "mutual_fund" | "stock" | "etf" | "gold" | "fixed_deposit" | "recurring_deposit" | "ppf" | "epf" | "nps" | "bond" | "crypto" | "real_estate" | "other";
export type Holding = { id: string; accountId: string; type: HoldingType; name: string; identifier: string | null; archived: boolean; maturityDate: string | null; expectedRateBps: number | null; createdAt: string };
export type Valuation = { id: string; holdingId: string; date: string; units: number | null; costMinor: number; valueMinor: number; note: string; createdAt: string };
export type HoldingView = Holding & { latest: Valuation | null; gainMinor: number | null; gainPct: number | null };

const rowToHolding = (r: any): Holding => ({ id: r.id, accountId: r.account_id, type: r.type, name: r.name, identifier: r.identifier, archived: r.archived, maturityDate: r.maturity_date ? String(r.maturity_date).slice(0, 10) : null, expectedRateBps: r.expected_rate_bps, createdAt: new Date(r.created_at).toISOString() });
const rowToValuation = (r: any): Valuation => ({ id: r.id, holdingId: r.holding_id, date: String(r.date).slice(0, 10), units: r.units === null ? null : Number(r.units), costMinor: num(r.cost_minor), valueMinor: num(r.value_minor), note: r.note, createdAt: new Date(r.created_at).toISOString() });

export async function listHoldings(ctx: Ctx, currency: Currency, opts: { accountId?: string; includeArchived?: boolean; asOf?: string } = {}): Promise<HoldingView[]> {
  const asOf = opts.asOf ?? todayISO();
  const r = await ctx.db.query(
    `SELECT h.*, v.id AS v_id, v.date AS v_date, v.units AS v_units, v.cost_minor AS v_cost, v.value_minor AS v_value, v.note AS v_note, v.created_at AS v_created
     FROM tally_holdings h
     LEFT JOIN LATERAL (SELECT * FROM tally_valuations v WHERE v.owner_id=h.owner_id AND v.currency=h.currency AND v.holding_id=h.id AND v.date<=$3 ORDER BY v.date DESC, v.created_at DESC LIMIT 1) v ON true
     WHERE h.owner_id=$1 AND h.currency=$2 ${opts.accountId ? "AND h.account_id=$4" : ""} ${opts.includeArchived ? "" : "AND NOT h.archived"}
     ORDER BY h.archived, h.name`,
    opts.accountId ? [ctx.owner, currency, asOf, opts.accountId] : [ctx.owner, currency, asOf],
  );
  return r.rows.map((row) => {
    const holding = rowToHolding(row);
    const latest = row.v_id ? rowToValuation({ id: row.v_id, holding_id: row.id, date: row.v_date, units: row.v_units, cost_minor: row.v_cost, value_minor: row.v_value, note: row.v_note, created_at: row.v_created }) : null;
    const gain = latest ? latest.valueMinor - latest.costMinor : null;
    return { ...holding, latest, gainMinor: gain, gainPct: latest && latest.costMinor > 0 ? Math.round(((latest.valueMinor - latest.costMinor) / latest.costMinor) * 1000) / 10 : null };
  });
}
export async function createHolding(ctx: Ctx, currency: Currency, input: { accountId: string; type: HoldingType; name: string; identifier?: string; maturityDate?: string; expectedRateBps?: number; initial?: { date: string; units?: number; costMinor: number; valueMinor: number } }) {
  await requireAccount(ctx, currency, input.accountId, ["investment"]);
  const name = input.name.trim();
  if (!name) fail("invalid_args", "Holding name is required.");
  if (input.maturityDate && !isISODate(input.maturityDate)) fail("invalid_date", "Maturity date must be YYYY-MM-DD.");
  const id = randomUUID();
  await ctx.db.query("INSERT INTO tally_holdings(owner_id,currency,id,account_id,type,name,identifier,maturity_date,expected_rate_bps) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)", [ctx.owner, currency, id, input.accountId, input.type, name, input.identifier?.trim() || null, input.maturityDate ?? null, input.expectedRateBps ?? null]);
  await audit(ctx, "holding.create", "holding", id, { name, type: input.type });
  if (input.initial) await recordValuation(ctx, currency, { holdingId: id, ...input.initial });
  return (await listHoldings(ctx, currency, { accountId: input.accountId, includeArchived: true })).find((h) => h.id === id)!;
}
export async function updateHolding(ctx: Ctx, currency: Currency, id: string, patch: { name?: string; identifier?: string | null; type?: HoldingType; archived?: boolean; maturityDate?: string | null; expectedRateBps?: number | null }) {
  const r = await ctx.db.query("SELECT * FROM tally_holdings WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  if (!r.rows[0]) notFound("Holding");
  await ctx.db.query(
    `UPDATE tally_holdings SET name=coalesce($4,name), identifier=CASE WHEN $5::boolean THEN $6 ELSE identifier END, type=coalesce($7,type), archived=coalesce($8,archived),
       maturity_date=CASE WHEN $9::boolean THEN $10::date ELSE maturity_date END, expected_rate_bps=CASE WHEN $11::boolean THEN $12 ELSE expected_rate_bps END WHERE owner_id=$1 AND currency=$2 AND id=$3`,
    [ctx.owner, currency, id, patch.name?.trim() || null, patch.identifier !== undefined, patch.identifier ?? null, patch.type ?? null, patch.archived ?? null, patch.maturityDate !== undefined, patch.maturityDate ?? null, patch.expectedRateBps !== undefined, patch.expectedRateBps ?? null],
  );
  const accountId = r.rows[0].account_id;
  await audit(ctx, "holding.update", "holding", id, patch);
  return (await listHoldings(ctx, currency, { accountId, includeArchived: true })).find((h) => h.id === id)!;
}
export async function recordValuation(ctx: Ctx, currency: Currency, input: { holdingId: string; date: string; units?: number | null; costMinor: number; valueMinor: number; note?: string }) {
  const h = await ctx.db.query("SELECT * FROM tally_holdings WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, input.holdingId]);
  if (!h.rows[0]) notFound("Holding");
  if (!isISODate(input.date)) fail("invalid_date", "Valuation date must be YYYY-MM-DD.");
  if (!Number.isSafeInteger(input.valueMinor) || input.valueMinor < 0) fail("invalid_amount", "Value must be zero or more.");
  if (!Number.isSafeInteger(input.costMinor) || input.costMinor < 0) fail("invalid_amount", "Cost must be zero or more.");
  const id = randomUUID();
  await ctx.db.query("INSERT INTO tally_valuations(owner_id,currency,id,holding_id,date,units,cost_minor,value_minor,note) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)", [ctx.owner, currency, id, input.holdingId, input.date, input.units ?? null, input.costMinor, input.valueMinor, input.note?.trim() ?? ""]);
  await audit(ctx, "valuation.record", "holding", input.holdingId, { date: input.date, valueMinor: input.valueMinor });
  const r = await ctx.db.query("SELECT * FROM tally_valuations WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  return rowToValuation(r.rows[0]);
}
export async function deleteValuation(ctx: Ctx, currency: Currency, id: string) {
  const r = await ctx.db.query("DELETE FROM tally_valuations WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  if (!r.rowCount) notFound("Valuation");
  await audit(ctx, "valuation.delete", "valuation", id);
  return { deleted: true };
}
export async function listValuations(ctx: Ctx, currency: Currency, holdingId: string, limit = 100) {
  const h = await ctx.db.query("SELECT 1 FROM tally_holdings WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, holdingId]);
  if (!h.rows[0]) notFound("Holding");
  const r = await ctx.db.query("SELECT * FROM tally_valuations WHERE owner_id=$1 AND currency=$2 AND holding_id=$3 ORDER BY date DESC, created_at DESC LIMIT $4", [ctx.owner, currency, holdingId, limit]);
  return r.rows.map(rowToValuation);
}
export async function portfolio(ctx: Ctx, currency: Currency, asOf = todayISO()) {
  const accounts = (await listAccounts(ctx, currency, { asOf })).filter((a) => a.type === "investment");
  const holdings = await listHoldings(ctx, currency, { asOf });
  const byAccount = accounts.map((a) => {
    const mine = holdings.filter((h) => h.accountId === a.id);
    const valued = mine.filter((h) => h.latest);
    const value = valued.reduce((s, h) => s + h.latest!.valueMinor, 0);
    const cost = valued.reduce((s, h) => s + h.latest!.costMinor, 0);
    return { account: a, holdings: mine, valueMinor: valued.length ? value : a.balanceMinor, costMinor: valued.length ? cost : a.balanceMinor, contributedMinor: a.balanceMinor, valuedHoldings: valued.length };
  });
  const totalValue = byAccount.reduce((s, a) => s + a.valueMinor, 0);
  const totalCost = byAccount.reduce((s, a) => s + a.costMinor, 0);
  const allocation = new Map<string, number>();
  for (const h of holdings) if (h.latest) allocation.set(h.type, (allocation.get(h.type) ?? 0) + h.latest.valueMinor);
  for (const a of byAccount) if (!a.valuedHoldings && a.valueMinor) allocation.set("other", (allocation.get("other") ?? 0) + a.valueMinor);
  return {
    asOf, currency, accounts: byAccount, valueMinor: totalValue, costMinor: totalCost, gainMinor: totalValue - totalCost,
    gainPct: totalCost > 0 ? Math.round(((totalValue - totalCost) / totalCost) * 1000) / 10 : null,
    allocation: [...allocation.entries()].map(([type, valueMinor]) => ({ type, valueMinor, pct: totalValue ? Math.round((valueMinor / totalValue) * 1000) / 10 : 0 })).sort((a, b) => b.valueMinor - a.valueMinor),
    upcomingMaturities: holdings.filter((h) => h.maturityDate && h.maturityDate >= asOf).sort((a, b) => a.maturityDate!.localeCompare(b.maturityDate!)).slice(0, 5),
  };
}
