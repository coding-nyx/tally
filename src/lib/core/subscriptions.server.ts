import { randomUUID } from "node:crypto";
import type { Ctx } from "./db.server.ts";
import { audit, num } from "./db.server.ts";
import { fail, notFound } from "./errors.ts";
import type { Currency } from "./money.ts";
import { addDays, isISODate, todayISO } from "./dates.ts";
import { createTransaction, requireAccount, accountDocs } from "./ledger.server.ts";
import { requireCategory, categoryMap } from "./categories.server.ts";
import { merchantKey } from "./text.ts";
import {
  advanceBillingDate,
  annualEquivalentMinor,
  detectSubscriptionCandidates,
  evaluateSubscriptionCycle,
  monthlyEquivalentMinor,
  normalizeSubscriptionMerchant,
  type LedgerCharge,
  type SubscriptionCandidate,
  type SubscriptionCycleEval,
  type SubscriptionFrequency,
  type SubscriptionRecord,
  type SubscriptionStatus,
} from "./subscriptions.ts";

export type SubscriptionView = SubscriptionRecord &
  SubscriptionCycleEval & {
    accountName: string | null;
    accountType: string | null;
    categoryName: string | null;
    monthlyMinor: number;
    annualMinor: number;
  };

export type SubscriptionsBundle = {
  asOf: string;
  items: SubscriptionView[];
  detected: SubscriptionCandidate[];
  summary: {
    activeCount: number;
    pausedCount: number;
    cancelledCount: number;
    monthlyTotalMinor: number;
    annualTotalMinor: number;
    alertCount: number;
    priceIncreaseCount: number;
    zombieCount: number;
  };
  byAccount: Array<{ accountId: string | null; accountName: string; monthlyMinor: number; count: number }>;
};

const toRecord = (r: any): SubscriptionRecord => ({
  id: r.id,
  name: r.name,
  merchantKey: r.merchant_key,
  accountId: r.account_id ?? null,
  categoryId: r.category_id,
  amountMinor: num(r.amount_minor),
  frequency: r.frequency,
  anchorDay: Number(r.anchor_day),
  nextBillingDate: String(r.next_billing_date).slice(0, 10),
  lastBilledDate: r.last_billed_date ? String(r.last_billed_date).slice(0, 10) : null,
  status: r.status,
  autoPay: Boolean(r.auto_pay),
  trialEndsOn: r.trial_ends_on ? String(r.trial_ends_on).slice(0, 10) : null,
  notes: r.notes ?? "",
  createdAt: new Date(r.created_at).toISOString(),
  updatedAt: new Date(r.updated_at).toISOString(),
});

async function recentExpenseCharges(ctx: Ctx, currency: Currency, asOf: string, lookbackDays = 560): Promise<LedgerCharge[]> {
  const from = addDays(asOf, -lookbackDays);
  const res = await ctx.db.query(
    `SELECT e.id, e.effective_date::text AS date, e.note, py.name AS payee_name,
       (SELECT p.financial_account_id FROM tally_journal_postings p WHERE p.owner_id=e.owner_id AND p.currency=e.currency AND p.event_id=e.id AND p.financial_account_id IS NOT NULL LIMIT 1) AS account_id,
       (SELECT p.category_id FROM tally_journal_postings p WHERE p.owner_id=e.owner_id AND p.currency=e.currency AND p.event_id=e.id AND p.role='expense' LIMIT 1) AS category_id,
       (SELECT coalesce(sum(p.amount_minor),0) FROM tally_journal_postings p WHERE p.owner_id=e.owner_id AND p.currency=e.currency AND p.event_id=e.id AND p.role='expense' AND p.side='debit') AS amount_minor
     FROM tally_journal_events e
     LEFT JOIN tally_payees py ON py.owner_id=e.owner_id AND py.currency=e.currency AND py.id=e.payee_id
     WHERE e.owner_id=$1 AND e.currency=$2 AND e.event_kind='expense'
       AND e.effective_date BETWEEN $3::date AND $4::date
       AND NOT EXISTS (
         SELECT 1 FROM tally_journal_events r
         WHERE r.owner_id=e.owner_id AND r.currency=e.currency AND r.related_event_id=e.id AND r.event_kind='reversal' AND r.effective_date<=$4::date
       )
     ORDER BY e.effective_date ASC`,
    [ctx.owner, currency, from, asOf],
  );
  return res.rows.map((r) => ({
    id: r.id as string,
    date: r.date as string,
    amountMinor: num(r.amount_minor),
    accountId: (r.account_id as string | null) ?? null,
    categoryId: (r.category_id as string | null) ?? null,
    payeeName: (r.payee_name as string | null) ?? null,
    note: (r.note as string) ?? "",
  }));
}

export async function listSubscriptions(
  ctx: Ctx,
  currency: Currency,
  opts: { includeInactive?: boolean; includeDetected?: boolean; asOf?: string } = {},
): Promise<SubscriptionsBundle> {
  const asOf = opts.asOf ?? todayISO();
  const includeInactive = opts.includeInactive ?? true;
  const includeDetected = opts.includeDetected ?? true;

  const subRes = await ctx.db.query(
    `SELECT * FROM tally_subscriptions WHERE owner_id=$1 AND currency=$2 ${includeInactive ? "" : "AND status='active'"} ORDER BY status, next_billing_date, name`,
    [ctx.owner, currency],
  );
  const allRowsRes = includeInactive
    ? subRes
    : await ctx.db.query("SELECT merchant_key FROM tally_subscriptions WHERE owner_id=$1 AND currency=$2", [ctx.owner, currency]);

  const records = subRes.rows.map(toRecord);
  const trackedKeys = new Set<string>(allRowsRes.rows.map((r) => String(r.merchant_key)));
  const accounts = new Map((await accountDocs(ctx, currency, true)).map((a) => [a.id, a]));
  const cats = await categoryMap(ctx);
  const charges = await recentExpenseCharges(ctx, currency, asOf);

  const chargesByKey = new Map<string, LedgerCharge[]>();
  for (const c of charges) {
    const k = merchantKey(c.payeeName || c.note);
    if (!k) continue;
    const arr = chargesByKey.get(k);
    if (arr) arr.push(c);
    else chargesByKey.set(k, [c]);
  }

  const items: SubscriptionView[] = records.map((sub) => {
    const matched = (chargesByKey.get(sub.merchantKey) ?? []).filter((c) => !sub.accountId || !c.accountId || c.accountId === sub.accountId);
    const evalRes = evaluateSubscriptionCycle(sub, matched, asOf);
    const acc = sub.accountId ? accounts.get(sub.accountId) : null;
    const cat = cats.get(sub.categoryId);
    return {
      ...sub,
      ...evalRes,
      accountName: acc?.name ?? null,
      accountType: acc?.type ?? null,
      categoryName: cat?.name ?? null,
      monthlyMinor: monthlyEquivalentMinor(sub.amountMinor, sub.frequency),
      annualMinor: annualEquivalentMinor(sub.amountMinor, sub.frequency),
    };
  });

  let detected: SubscriptionCandidate[] = [];
  if (includeDetected) {
    const dismissedRes = await ctx.db.query("SELECT merchant_key FROM tally_subscription_dismissals WHERE owner_id=$1 AND currency=$2", [ctx.owner, currency]);
    const dismissedKeys = new Set<string>(dismissedRes.rows.map((r) => String(r.merchant_key)));
    detected = detectSubscriptionCandidates(charges, trackedKeys, dismissedKeys, asOf);
  }

  const activeItems = items.filter((i) => i.status === "active");
  const byAccMap = new Map<string, { accountId: string | null; accountName: string; monthlyMinor: number; count: number }>();
  for (const item of activeItems) {
    const key = item.accountId ?? "__unassigned__";
    const prev = byAccMap.get(key);
    if (prev) {
      prev.monthlyMinor += item.monthlyMinor;
      prev.count += 1;
    } else {
      byAccMap.set(key, { accountId: item.accountId, accountName: item.accountName ?? "Unassigned", monthlyMinor: item.monthlyMinor, count: 1 });
    }
  }

  const priceIncreaseCount = items.filter((i) => i.health === "price_increased").length;
  const zombieCount = items.filter((i) => i.health === "zombie").length;
  const alertCount = items.filter((i) => i.health === "overdue" || i.health === "price_increased" || i.health === "zombie").length;

  return {
    asOf,
    items,
    detected,
    summary: {
      activeCount: activeItems.length,
      pausedCount: items.filter((i) => i.status === "paused").length,
      cancelledCount: items.filter((i) => i.status === "cancelled").length,
      monthlyTotalMinor: activeItems.reduce((s, i) => s + i.monthlyMinor, 0),
      annualTotalMinor: activeItems.reduce((s, i) => s + i.annualMinor, 0),
      alertCount,
      priceIncreaseCount,
      zombieCount,
    },
    byAccount: [...byAccMap.values()].sort((a, b) => b.monthlyMinor - a.monthlyMinor),
  };
}

export async function createSubscription(
  ctx: Ctx,
  currency: Currency,
  input: {
    name: string;
    merchantKey?: string;
    accountId?: string | null;
    categoryId?: string;
    amountMinor: number;
    frequency: SubscriptionFrequency;
    nextBillingDate: string;
    lastBilledDate?: string | null;
    autoPay?: boolean;
    trialEndsOn?: string | null;
    notes?: string;
  },
) {
  const name = input.name.trim();
  if (!name || name.length > 120) fail("invalid_args", "Give the subscription a name.");
  if (!isISODate(input.nextBillingDate)) fail("invalid_date", "Next billing date must be YYYY-MM-DD.");
  if (input.lastBilledDate && !isISODate(input.lastBilledDate)) fail("invalid_date", "Last billed date must be YYYY-MM-DD.");
  if (input.trialEndsOn && !isISODate(input.trialEndsOn)) fail("invalid_date", "Trial end date must be YYYY-MM-DD.");
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) fail("invalid_amount", "Subscription amount must be positive.");
  if (input.accountId) await requireAccount(ctx, currency, input.accountId, ["bank", "cash", "credit_card"]);
  const categoryId = input.categoryId ?? "expense:Subscriptions";
  await requireCategory(ctx, categoryId, "expense");

  const mKey = input.merchantKey?.trim().toLowerCase() || normalizeSubscriptionMerchant(name);
  const anchorDay = Number(input.nextBillingDate.slice(8, 10));
  const id = randomUUID();

  await ctx.db.query(
    `INSERT INTO tally_subscriptions(owner_id,currency,id,name,merchant_key,account_id,category_id,amount_minor,frequency,anchor_day,next_billing_date,last_billed_date,status,auto_pay,trial_ends_on,notes)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'active',$13,$14,$15)`,
    [
      ctx.owner,
      currency,
      id,
      name,
      mKey,
      input.accountId ?? null,
      categoryId,
      input.amountMinor,
      input.frequency,
      anchorDay,
      input.nextBillingDate,
      input.lastBilledDate ?? null,
      input.autoPay ?? true,
      input.trialEndsOn ?? null,
      (input.notes ?? "").trim().slice(0, 500),
    ],
  );
  // Clear any previous dismissal for this merchant.
  await ctx.db.query("DELETE FROM tally_subscription_dismissals WHERE owner_id=$1 AND currency=$2 AND merchant_key=$3", [ctx.owner, currency, mKey]);
  await audit(ctx, "subscription.create", "subscription", id, { name, amountMinor: input.amountMinor, frequency: input.frequency });
  const bundle = await listSubscriptions(ctx, currency, { includeInactive: true, includeDetected: false });
  return bundle.items.find((x) => x.id === id)!;
}

export async function updateSubscription(
  ctx: Ctx,
  currency: Currency,
  id: string,
  patch: {
    name?: string;
    merchantKey?: string;
    accountId?: string | null;
    categoryId?: string;
    amountMinor?: number;
    frequency?: SubscriptionFrequency;
    nextBillingDate?: string;
    status?: SubscriptionStatus;
    autoPay?: boolean;
    trialEndsOn?: string | null;
    notes?: string;
  },
) {
  const existing = await ctx.db.query("SELECT * FROM tally_subscriptions WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  const row = existing.rows[0] ?? notFound("Subscription");
  if (patch.name !== undefined && !patch.name.trim()) fail("invalid_args", "Subscription name cannot be empty.");
  if (patch.nextBillingDate && !isISODate(patch.nextBillingDate)) fail("invalid_date", "Next billing date must be YYYY-MM-DD.");
  if (patch.trialEndsOn && !isISODate(patch.trialEndsOn)) fail("invalid_date", "Trial end date must be YYYY-MM-DD.");
  if (patch.amountMinor !== undefined && (!Number.isSafeInteger(patch.amountMinor) || patch.amountMinor <= 0)) {
    fail("invalid_amount", "Subscription amount must be positive.");
  }
  if (patch.accountId) await requireAccount(ctx, currency, patch.accountId, ["bank", "cash", "credit_card"]);
  if (patch.categoryId) await requireCategory(ctx, patch.categoryId, "expense");

  const nextAnchorDay = patch.nextBillingDate ? Number(patch.nextBillingDate.slice(8, 10)) : Number(row.anchor_day);
  const nextMerchantKey = patch.merchantKey !== undefined ? patch.merchantKey.trim().toLowerCase() || normalizeSubscriptionMerchant(patch.name ?? row.name) : null;

  await ctx.db.query(
    `UPDATE tally_subscriptions
     SET name=coalesce($4,name),
         merchant_key=coalesce($5,merchant_key),
         account_id=CASE WHEN $6::boolean THEN $7::uuid ELSE account_id END,
         category_id=coalesce($8,category_id),
         amount_minor=coalesce($9,amount_minor),
         frequency=coalesce($10,frequency),
         anchor_day=$11,
         next_billing_date=coalesce($12::date,next_billing_date),
         status=coalesce($13,status),
         auto_pay=coalesce($14,auto_pay),
         trial_ends_on=CASE WHEN $15::boolean THEN $16::date ELSE trial_ends_on END,
         notes=coalesce($17,notes),
         updated_at=now()
     WHERE owner_id=$1 AND currency=$2 AND id=$3`,
    [
      ctx.owner,
      currency,
      id,
      patch.name?.trim() ?? null,
      nextMerchantKey,
      patch.accountId !== undefined,
      patch.accountId ?? null,
      patch.categoryId ?? null,
      patch.amountMinor ?? null,
      patch.frequency ?? null,
      nextAnchorDay,
      patch.nextBillingDate ?? null,
      patch.status ?? null,
      patch.autoPay ?? null,
      patch.trialEndsOn !== undefined,
      patch.trialEndsOn ?? null,
      patch.notes !== undefined ? patch.notes.trim().slice(0, 500) : null,
    ],
  );
  await audit(ctx, "subscription.update", "subscription", id, patch);
  const bundle = await listSubscriptions(ctx, currency, { includeInactive: true, includeDetected: false });
  return bundle.items.find((x) => x.id === id)!;
}

export async function deleteSubscription(ctx: Ctx, currency: Currency, id: string) {
  const r = await ctx.db.query("DELETE FROM tally_subscriptions WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  if (!r.rowCount) notFound("Subscription");
  await audit(ctx, "subscription.delete", "subscription", id);
  return { deleted: true };
}

export async function recordSubscriptionCharge(
  ctx: Ctx,
  currency: Currency,
  id: string,
  overrides: { date?: string; amountMinor?: number; accountId?: string } = {},
) {
  const r = await ctx.db.query("SELECT * FROM tally_subscriptions WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  const sub = r.rows[0] ? toRecord(r.rows[0]) : notFound("Subscription");
  const accountId = overrides.accountId ?? sub.accountId;
  if (!accountId) fail("invalid_args", "Assign a bank, cash or credit card account to this subscription before recording a charge.");
  const date = overrides.date ?? todayISO();
  if (!isISODate(date)) fail("invalid_date", "Charge date must be YYYY-MM-DD.");
  const amountMinor = overrides.amountMinor ?? sub.amountMinor;

  const tx = await createTransaction(
    ctx,
    currency,
    {
      kind: "expense",
      accountId,
      amountMinor,
      categoryId: sub.categoryId,
      date,
      payee: sub.name,
      note: `${sub.name} (${sub.frequency} subscription)`,
    },
    { source: "subscription" },
  );

  let nextDate = advanceBillingDate(sub.nextBillingDate, sub.frequency, sub.anchorDay);
  let guard = 0;
  while (nextDate <= date && guard < 24) {
    guard += 1;
    nextDate = advanceBillingDate(nextDate, sub.frequency, sub.anchorDay);
  }
  await ctx.db.query(
    "UPDATE tally_subscriptions SET last_billed_date=$4, next_billing_date=$5, updated_at=now() WHERE owner_id=$1 AND currency=$2 AND id=$3",
    [ctx.owner, currency, id, date, nextDate],
  );
  await audit(ctx, "subscription.charge", "subscription", id, { eventId: tx.id, date, amountMinor, nextDate });
  return { transaction: tx, nextBillingDate: nextDate };
}

export async function dismissSubscriptionCandidate(ctx: Ctx, currency: Currency, key: string) {
  const clean = key.trim().toLowerCase();
  if (!clean) fail("invalid_args", "Merchant key is required.");
  await ctx.db.query(
    "INSERT INTO tally_subscription_dismissals(owner_id,currency,merchant_key) VALUES($1,$2,$3) ON CONFLICT(owner_id,currency,merchant_key) DO NOTHING",
    [ctx.owner, currency, clean],
  );
  await audit(ctx, "subscription.dismiss", "subscription", clean);
  return { dismissed: true, merchantKey: clean };
}
