import { randomUUID } from "node:crypto";
import type { Ctx } from "./db.server.ts";
import { audit, num } from "./db.server.ts";
import { fail, notFound } from "./errors.ts";
import type { Currency } from "./money.ts";
import { addMonths, daysBetween, isISODate, todayISO } from "./dates.ts";
import { requireAccount, type AccountView } from "./ledger.server.ts";

export type CardBill = { id: string; accountId: string; statementDate: string; dueDate: string; totalDueMinor: number; minimumDueMinor: number; importId: string | null; paidMinor: number; remainingMinor: number; status: "paid" | "due" | "overdue" | "upcoming" };
export type CardStatus = {
  accountId: string; balanceMinor: number; creditLimitMinor: number | null; availableMinor: number | null; utilisationPct: number | null;
  latestBill: CardBill | null; nextStatementDate: string | null; nextDueDate: string | null; unbilledMinor: number | null;
};
const pad = (n: number) => String(n).padStart(2, "0");
function clampDay(month: string, day: number) {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${pad(Math.min(day, last))}`;
}
async function paymentsAfter(ctx: Ctx, currency: Currency, accountId: string, statementDate: string, until: string) {
  const r = await ctx.db.query(
    `SELECT coalesce(sum(CASE WHEN e.event_kind='reversal' THEN -p.amount_minor ELSE p.amount_minor END),0) AS paid
     FROM tally_journal_postings p JOIN tally_journal_events e ON e.owner_id=p.owner_id AND e.currency=p.currency AND e.id=p.event_id
     LEFT JOIN tally_journal_events o ON o.owner_id=e.owner_id AND o.currency=e.currency AND o.id=e.related_event_id
     WHERE p.owner_id=$1 AND p.currency=$2 AND p.financial_account_id=$3 AND p.side='debit'
       AND (e.event_kind IN ('card_payment','refund') OR (e.event_kind='reversal' AND o.event_kind IN ('card_payment','refund')))
       AND e.effective_date>$4 AND e.effective_date<=$5`,
    [ctx.owner, currency, accountId, statementDate, until],
  );
  return num(r.rows[0].paid);
}
export async function listCardBills(ctx: Ctx, currency: Currency, accountId: string, asOf = todayISO()): Promise<CardBill[]> {
  const r = await ctx.db.query("SELECT * FROM tally_card_bills WHERE owner_id=$1 AND currency=$2 AND account_id=$3 ORDER BY statement_date DESC LIMIT 36", [ctx.owner, currency, accountId]);
  const bills: CardBill[] = [];
  for (const row of r.rows) {
    const statementDate = String(row.statement_date).slice(0, 10);
    const dueDate = String(row.due_date).slice(0, 10);
    const total = num(row.total_due_minor);
    const paid = Math.min(total, await paymentsAfter(ctx, currency, accountId, statementDate, asOf));
    const remaining = Math.max(0, total - paid);
    bills.push({ id: row.id, accountId, statementDate, dueDate, totalDueMinor: total, minimumDueMinor: num(row.minimum_due_minor), importId: row.import_id, paidMinor: paid, remainingMinor: remaining, status: remaining === 0 ? "paid" : dueDate < asOf ? "overdue" : statementDate > asOf ? "upcoming" : "due" });
  }
  return bills;
}
export async function recordCardBill(ctx: Ctx, currency: Currency, input: { accountId: string; statementDate: string; dueDate: string; totalDueMinor: number; minimumDueMinor?: number; importId?: string | null }) {
  await requireAccount(ctx, currency, input.accountId, ["credit_card"]);
  if (!isISODate(input.statementDate) || !isISODate(input.dueDate)) fail("invalid_date", "Statement and due dates must be YYYY-MM-DD.");
  if (input.dueDate < input.statementDate) fail("invalid_date", "The due date cannot be before the statement date.");
  if (!Number.isSafeInteger(input.totalDueMinor) || input.totalDueMinor < 0) fail("invalid_amount", "Total due must be zero or more.");
  const minimum = input.minimumDueMinor ?? Math.min(input.totalDueMinor, Math.max(Math.round(input.totalDueMinor * 0.05), input.totalDueMinor ? 20000 : 0));
  const id = randomUUID();
  await ctx.db.query(
    `INSERT INTO tally_card_bills(owner_id,currency,id,account_id,statement_date,due_date,total_due_minor,minimum_due_minor,import_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT(owner_id,currency,account_id,statement_date) DO UPDATE SET due_date=excluded.due_date,total_due_minor=excluded.total_due_minor,minimum_due_minor=excluded.minimum_due_minor,import_id=coalesce(excluded.import_id,tally_card_bills.import_id)`,
    [ctx.owner, currency, id, input.accountId, input.statementDate, input.dueDate, input.totalDueMinor, minimum, input.importId ?? null],
  );
  await audit(ctx, "card.bill", "account", input.accountId, { statementDate: input.statementDate, totalDueMinor: input.totalDueMinor });
  return (await listCardBills(ctx, currency, input.accountId)).find((b) => b.statementDate === input.statementDate)!;
}
export async function deleteCardBill(ctx: Ctx, currency: Currency, id: string) {
  const r = await ctx.db.query("DELETE FROM tally_card_bills WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  if (!r.rowCount) notFound("Card bill");
  await audit(ctx, "card.bill.delete", "card_bill", id);
  return { deleted: true };
}
export async function cardStatus(ctx: Ctx, currency: Currency, account: AccountView, asOf = todayISO()): Promise<CardStatus> {
  const bills = await listCardBills(ctx, currency, account.id, asOf);
  const latest = bills.find((b) => b.statementDate <= asOf) ?? null;
  const limit = account.cardTerms?.creditLimitMinor ?? null;
  const terms = account.cardTerms ?? {};
  let nextStatementDate: string | null = null;
  let nextDueDate: string | null = null;
  if (terms.statementDay) {
    const month = asOf.slice(0, 7);
    nextStatementDate = clampDay(month, terms.statementDay);
    if (nextStatementDate < asOf) nextStatementDate = clampDay(addMonths(`${month}-01`, 1).slice(0, 7), terms.statementDay);
    if (latest && latest.statementDate >= nextStatementDate) nextStatementDate = clampDay(addMonths(nextStatementDate, 1).slice(0, 7), terms.statementDay);
    if (terms.dueDay) {
      const dueMonth = terms.dueDay > terms.statementDay ? nextStatementDate.slice(0, 7) : addMonths(nextStatementDate, 1).slice(0, 7);
      nextDueDate = clampDay(dueMonth, terms.dueDay);
    }
  }
  if (latest && latest.remainingMinor > 0) nextDueDate = latest.dueDate;
  let unbilled: number | null = null;
  if (latest) {
    unbilled = Math.max(0, account.balanceMinor - latest.remainingMinor);
  }
  return {
    accountId: account.id, balanceMinor: account.balanceMinor, creditLimitMinor: limit,
    availableMinor: limit !== null ? limit - account.balanceMinor : null,
    utilisationPct: limit ? Math.round((account.balanceMinor / limit) * 1000) / 10 : null,
    latestBill: latest, nextStatementDate, nextDueDate, unbilledMinor: unbilled,
  };
}
export function dueInDays(status: CardStatus, asOf = todayISO()) {
  return status.nextDueDate ? daysBetween(asOf, status.nextDueDate) : null;
}
