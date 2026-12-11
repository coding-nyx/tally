import { randomUUID } from "node:crypto";
import type { Ctx } from "./db.server.ts";
import { audit, nullableNum, num } from "./db.server.ts";
import { fail, notFound } from "./errors.ts";
import type { Currency } from "./money.ts";
import { addDays, isISODate, todayISO } from "./dates.ts";
import { accountDocs, getTransaction, loadEvents, type TransactionView } from "./ledger.server.ts";
import { categoryMap } from "./categories.server.ts";
import { getSetting, setSetting } from "./settings.server.ts";
import {
  buildMoneyFlowGraph,
  detectFlowSuggestions,
  evaluateMoneyFlow,
  type FlowEventSnapshot,
  type FlowSuggestion,
  type MoneyFlowGraph,
  type MoneyFlowKind,
  type MoneyFlowLinkRole,
  type MoneyFlowStatus,
  type MoneyFlowSummary,
  type ResolvedFlowLink,
} from "./flows.ts";

export type MoneyFlowView = {
  id: string;
  title: string;
  kind: MoneyFlowKind;
  status: MoneyFlowStatus;
  counterparty: string | null;
  excludeFromPnl: boolean;
  notes: string;
  createdAt: string;
  updatedAt: string;
  links: ResolvedFlowLink[];
  summary: MoneyFlowSummary;
};

export type MoneyFlowsBundle = {
  flows: MoneyFlowView[];
  suggestions: FlowSuggestion[];
  summary: {
    openCount: number;
    settledCount: number;
    heldToReturnMinor: number;
    owedToYouMinor: number;
    inTransitMinor: number;
  };
};

function toSnapshot(t: TransactionView): FlowEventSnapshot {
  return {
    id: t.id,
    date: t.date,
    kind: t.kind,
    note: t.note,
    amountMinor: t.amountMinor,
    reversed: t.reversed,
    payeeName: t.payee?.name ?? null,
    accountId: t.accountId,
    accountName: t.accountName,
    accountType: t.accountType,
    counterAccountId: t.counterAccountId,
    counterAccountName: t.counterAccountName,
    counterAccountType: t.counterAccountType,
    categoryId: t.categoryId,
    categoryName: t.categoryName,
    splits: t.splits.map((s) => ({
      categoryId: s.categoryId,
      categoryName: s.categoryName,
      amountMinor: s.amountMinor,
      component: s.component,
    })),
  };
}

async function ensureNoCycle(
  ctx: Ctx,
  currency: Currency,
  flowId: string,
  linkId: string,
  parentLinkId: string | null,
) {
  if (!parentLinkId) return;
  if (parentLinkId === linkId) fail("invalid_args", "A step cannot reference itself as its parent.");
  const rows = await ctx.db.query(
    "SELECT id, parent_link_id FROM tally_money_flow_links WHERE owner_id=$1 AND currency=$2 AND flow_id=$3",
    [ctx.owner, currency, flowId],
  );
  const parentMap = new Map<string, string | null>(rows.rows.map((r) => [r.id as string, (r.parent_link_id as string | null) ?? null]));
  if (!parentMap.has(parentLinkId)) {
    fail("invalid_args", "Parent step must belong to the same money flow.");
  }
  let cursor: string | null = parentLinkId;
  const seen = new Set<string>([linkId]);
  while (cursor) {
    if (seen.has(cursor)) fail("invalid_args", "Parent link would create a cycle in this money flow.");
    seen.add(cursor);
    cursor = parentMap.get(cursor) ?? null;
  }
}

async function checkEventAllocation(
  ctx: Ctx,
  currency: Currency,
  event: TransactionView,
  requestedMinor: number,
  excludeLinkId?: string,
) {
  if (event.kind === "reversal") fail("invalid_args", "Reversal entries cannot be linked into a money flow.");
  if (event.reversed) fail("invalid_args", "Reversed entries cannot be linked into a money flow.");
  if (requestedMinor <= 0 || requestedMinor > event.amountMinor) {
    fail("invalid_amount", `Allocated amount must be between 1 and the transaction amount (${event.amountMinor} minor units).`);
  }
  const existing = await ctx.db.query(
    `SELECT l.id, l.allocated_minor
     FROM tally_money_flow_links l
     JOIN tally_money_flows f ON f.owner_id=l.owner_id AND f.currency=l.currency AND f.id=l.flow_id
     WHERE l.owner_id=$1 AND l.currency=$2 AND l.event_id=$3 AND f.status<>'archived'
       ${excludeLinkId ? "AND l.id<>$4" : "AND $4::uuid IS NULL"}`,
    [ctx.owner, currency, event.id, excludeLinkId ?? null],
  );
  const alreadyAllocated = existing.rows.reduce((s, r) => s + (nullableNum(r.allocated_minor) ?? event.amountMinor), 0);
  if (alreadyAllocated + requestedMinor > event.amountMinor) {
    fail(
      "invalid_amount",
      `Only ${Math.max(0, event.amountMinor - alreadyAllocated)} minor units remain unallocated on this transaction.`,
    );
  }
}

async function loadFlowViews(ctx: Ctx, currency: Currency, includeArchived = false): Promise<MoneyFlowView[]> {
  const flowRes = await ctx.db.query(
    `SELECT * FROM tally_money_flows WHERE owner_id=$1 AND currency=$2 ${includeArchived ? "" : "AND status<>'archived'"} ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'settled' THEN 1 ELSE 2 END, updated_at DESC`,
    [ctx.owner, currency],
  );
  if (!flowRes.rows.length) return [];
  const flowIds = flowRes.rows.map((r) => r.id as string);
  const linkRes = await ctx.db.query(
    `SELECT * FROM tally_money_flow_links WHERE owner_id=$1 AND currency=$2 AND flow_id=ANY($3::uuid[]) ORDER BY step_order ASC, created_at ASC`,
    [ctx.owner, currency, flowIds],
  );
  const eventIds = [...new Set(linkRes.rows.map((r) => r.event_id as string))];
  const loaded = eventIds.length ? await loadEvents(ctx, currency, eventIds) : [];
  const eventMap = new Map<string, FlowEventSnapshot>(loaded.map((t) => [t.id, toSnapshot(t)]));

  const linksByFlow = new Map<string, ResolvedFlowLink[]>();
  for (const r of linkRes.rows) {
    const ev = eventMap.get(r.event_id as string) ?? null;
    const allocatedMinor = nullableNum(r.allocated_minor);
    const effectiveMinor = allocatedMinor ?? (ev?.amountMinor ?? 0);
    const link: ResolvedFlowLink = {
      id: r.id,
      flowId: r.flow_id,
      eventId: r.event_id,
      parentLinkId: r.parent_link_id ?? null,
      role: r.role,
      allocatedMinor,
      effectiveMinor,
      stepOrder: Number(r.step_order ?? 0),
      note: r.note ?? "",
      event: ev,
    };
    const arr = linksByFlow.get(link.flowId);
    if (arr) arr.push(link);
    else linksByFlow.set(link.flowId, [link]);
  }

  return flowRes.rows.map((f) => {
    const links = linksByFlow.get(f.id as string) ?? [];
    const kind = f.kind as MoneyFlowKind;
    const status = f.status as MoneyFlowStatus;
    return {
      id: f.id,
      title: f.title,
      kind,
      status,
      counterparty: f.counterparty ?? null,
      excludeFromPnl: Boolean(f.exclude_from_pnl),
      notes: f.notes ?? "",
      createdAt: new Date(f.created_at).toISOString(),
      updatedAt: new Date(f.updated_at).toISOString(),
      links,
      summary: evaluateMoneyFlow({ kind, status }, links),
    };
  });
}

export async function listMoneyFlows(
  ctx: Ctx,
  currency: Currency,
  opts: { includeArchived?: boolean; includeSuggestions?: boolean; lookbackDays?: number; asOf?: string } = {},
): Promise<MoneyFlowsBundle> {
  const asOf = opts.asOf ?? todayISO();
  const flows = await loadFlowViews(ctx, currency, opts.includeArchived ?? false);

  let suggestions: FlowSuggestion[] = [];
  if (opts.includeSuggestions ?? true) {
    const lookback = Math.min(Math.max(opts.lookbackDays ?? 90, 7), 365);
    const from = addDays(asOf, -lookback);
    const evIdsRes = await ctx.db.query(
      `SELECT e.id FROM tally_journal_events e
       WHERE e.owner_id=$1 AND e.currency=$2 AND e.effective_date BETWEEN $3::date AND $4::date
         AND e.event_kind NOT IN ('opening','opening_correction','reconciliation','reversal')
         AND NOT EXISTS (SELECT 1 FROM tally_journal_events r WHERE r.owner_id=e.owner_id AND r.currency=e.currency AND r.related_event_id=e.id AND r.event_kind='reversal')
       ORDER BY e.effective_date ASC LIMIT 1000`,
      [ctx.owner, currency, from, asOf],
    );
    const ids = evIdsRes.rows.map((r) => r.id as string);
    if (ids.length) {
      const events = (await loadEvents(ctx, currency, ids)).map(toSnapshot);
      const linkedRes = await ctx.db.query(
        `SELECT DISTINCT l.event_id FROM tally_money_flow_links l
         JOIN tally_money_flows f ON f.owner_id=l.owner_id AND f.currency=l.currency AND f.id=l.flow_id
         WHERE l.owner_id=$1 AND l.currency=$2 AND f.status<>'archived'`,
        [ctx.owner, currency],
      );
      const linkedIds = new Set<string>(linkedRes.rows.map((r) => r.event_id as string));
      const dismissed = (await getSetting<string[]>(ctx, `flow_dismissed:${currency}`)) ?? [];
      suggestions = detectFlowSuggestions(events, linkedIds, new Set(dismissed));
    }
  }

  const open = flows.filter((f) => f.status === "open");
  const settled = flows.filter((f) => f.status === "settled");
  return {
    flows,
    suggestions,
    summary: {
      openCount: open.length,
      settledCount: settled.length,
      heldToReturnMinor: open.filter((f) => f.summary.settlementDirection === "to_return").reduce((s, f) => s + f.summary.remainingMinor, 0),
      owedToYouMinor: open.filter((f) => f.summary.settlementDirection === "to_receive").reduce((s, f) => s + f.summary.remainingMinor, 0),
      inTransitMinor: open.filter((f) => f.summary.settlementDirection === "to_deploy").reduce((s, f) => s + f.summary.remainingMinor, 0),
    },
  };
}

export async function createMoneyFlow(
  ctx: Ctx,
  currency: Currency,
  input: {
    title: string;
    kind?: MoneyFlowKind;
    status?: MoneyFlowStatus;
    counterparty?: string | null;
    excludeFromPnl?: boolean;
    notes?: string;
    links?: Array<{
      eventId: string;
      parentIndex?: number | null;
      role?: MoneyFlowLinkRole;
      allocatedMinor?: number | null;
      note?: string;
    }>;
  },
): Promise<MoneyFlowView> {
  const title = input.title.trim();
  if (!title || title.length > 120) fail("invalid_args", "Give this money flow a title (1–120 characters).");
  const kind: MoneyFlowKind = input.kind ?? "transfer_chain";
  const status: MoneyFlowStatus = input.status ?? "open";
  const excludeFromPnl = input.excludeFromPnl ?? (kind === "pass_through");
  const id = randomUUID();

  await ctx.db.query(
    `INSERT INTO tally_money_flows(owner_id,currency,id,title,kind,status,counterparty,exclude_from_pnl,notes)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [ctx.owner, currency, id, title, kind, status, input.counterparty?.trim() || null, excludeFromPnl, (input.notes ?? "").trim().slice(0, 500)],
  );

  const insertedLinkIds: string[] = [];
  const links = input.links ?? [];
  for (let i = 0; i < links.length; i += 1) {
    const l = links[i];
    const event = await getTransaction(ctx, currency, l.eventId);
    const effective = l.allocatedMinor ?? event.amountMinor;
    await checkEventAllocation(ctx, currency, event, effective);
    const linkId = randomUUID();
    const parentLinkId = l.parentIndex !== undefined && l.parentIndex !== null ? (insertedLinkIds[l.parentIndex] ?? null) : null;
    if (l.parentIndex !== undefined && l.parentIndex !== null && !parentLinkId) {
      fail("invalid_args", `Invalid parentIndex ${l.parentIndex} for link ${i}.`);
    }
    await ctx.db.query(
      `INSERT INTO tally_money_flow_links(owner_id,currency,id,flow_id,event_id,parent_link_id,role,allocated_minor,step_order,note)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [ctx.owner, currency, linkId, id, l.eventId, parentLinkId, l.role ?? (i === 0 ? "source" : "hop"), l.allocatedMinor ?? null, i, (l.note ?? "").trim().slice(0, 300)],
    );
    insertedLinkIds.push(linkId);
  }

  await audit(ctx, "money_flow.create", "money_flow", id, { title, kind, linkCount: links.length });
  const views = await loadFlowViews(ctx, currency, true);
  return views.find((f) => f.id === id)!;
}

export async function updateMoneyFlow(
  ctx: Ctx,
  currency: Currency,
  id: string,
  patch: { title?: string; kind?: MoneyFlowKind; status?: MoneyFlowStatus; counterparty?: string | null; excludeFromPnl?: boolean; notes?: string },
): Promise<MoneyFlowView> {
  const r = await ctx.db.query("SELECT id FROM tally_money_flows WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  if (!r.rows[0]) notFound("Money flow");
  if (patch.title !== undefined && !patch.title.trim()) fail("invalid_args", "Title cannot be empty.");
  await ctx.db.query(
    `UPDATE tally_money_flows
     SET title=coalesce($4,title),
         kind=coalesce($5,kind),
         status=coalesce($6,status),
         counterparty=CASE WHEN $7::boolean THEN $8 ELSE counterparty END,
         exclude_from_pnl=coalesce($9,exclude_from_pnl),
         notes=coalesce($10,notes),
         updated_at=now()
     WHERE owner_id=$1 AND currency=$2 AND id=$3`,
    [
      ctx.owner,
      currency,
      id,
      patch.title?.trim() ?? null,
      patch.kind ?? null,
      patch.status ?? null,
      patch.counterparty !== undefined,
      patch.counterparty?.trim() || null,
      patch.excludeFromPnl ?? null,
      patch.notes !== undefined ? patch.notes.trim().slice(0, 500) : null,
    ],
  );
  await audit(ctx, "money_flow.update", "money_flow", id, patch);
  const views = await loadFlowViews(ctx, currency, true);
  return views.find((f) => f.id === id)!;
}

export async function addMoneyFlowLink(
  ctx: Ctx,
  currency: Currency,
  input: { flowId: string; eventId: string; parentLinkId?: string | null; role?: MoneyFlowLinkRole; allocatedMinor?: number | null; note?: string },
): Promise<MoneyFlowView> {
  const flowRes = await ctx.db.query("SELECT id FROM tally_money_flows WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, input.flowId]);
  if (!flowRes.rows[0]) notFound("Money flow");
  const dup = await ctx.db.query(
    "SELECT id FROM tally_money_flow_links WHERE owner_id=$1 AND currency=$2 AND flow_id=$3 AND event_id=$4",
    [ctx.owner, currency, input.flowId, input.eventId],
  );
  if (dup.rows[0]) fail("already_linked", "This transaction is already linked in this money flow.", 409);

  const event = await getTransaction(ctx, currency, input.eventId);
  const effective = input.allocatedMinor ?? event.amountMinor;
  await checkEventAllocation(ctx, currency, event, effective);

  const linkId = randomUUID();
  await ensureNoCycle(ctx, currency, input.flowId, linkId, input.parentLinkId ?? null);

  const maxOrderRes = await ctx.db.query(
    "SELECT coalesce(max(step_order), -1) AS m FROM tally_money_flow_links WHERE owner_id=$1 AND currency=$2 AND flow_id=$3",
    [ctx.owner, currency, input.flowId],
  );
  const nextOrder = num(maxOrderRes.rows[0].m) + 1;

  await ctx.db.query(
    `INSERT INTO tally_money_flow_links(owner_id,currency,id,flow_id,event_id,parent_link_id,role,allocated_minor,step_order,note)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      ctx.owner,
      currency,
      linkId,
      input.flowId,
      input.eventId,
      input.parentLinkId ?? null,
      input.role ?? "hop",
      input.allocatedMinor ?? null,
      nextOrder,
      (input.note ?? "").trim().slice(0, 300),
    ],
  );
  await ctx.db.query("UPDATE tally_money_flows SET updated_at=now() WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, input.flowId]);
  await audit(ctx, "money_flow.link", "money_flow", input.flowId, { linkId, eventId: input.eventId, role: input.role ?? "hop" });
  const views = await loadFlowViews(ctx, currency, true);
  return views.find((f) => f.id === input.flowId)!;
}

export async function removeMoneyFlowLink(ctx: Ctx, currency: Currency, flowId: string, linkId: string): Promise<MoneyFlowView> {
  const r = await ctx.db.query(
    "DELETE FROM tally_money_flow_links WHERE owner_id=$1 AND currency=$2 AND flow_id=$3 AND id=$4",
    [ctx.owner, currency, flowId, linkId],
  );
  if (!r.rowCount) notFound("Money flow step");
  await ctx.db.query("UPDATE tally_money_flows SET updated_at=now() WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, flowId]);
  await audit(ctx, "money_flow.unlink", "money_flow", flowId, { linkId });
  const views = await loadFlowViews(ctx, currency, true);
  return views.find((f) => f.id === flowId)!;
}

export async function deleteMoneyFlow(ctx: Ctx, currency: Currency, id: string) {
  const r = await ctx.db.query("DELETE FROM tally_money_flows WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  if (!r.rowCount) notFound("Money flow");
  await audit(ctx, "money_flow.delete", "money_flow", id);
  return { deleted: true };
}

export async function dismissFlowSuggestion(ctx: Ctx, currency: Currency, key: string) {
  const clean = key.trim();
  if (!clean) fail("invalid_args", "Suggestion key is required.");
  const current = (await getSetting<string[]>(ctx, `flow_dismissed:${currency}`)) ?? [];
  if (!current.includes(clean)) {
    const next = [...current.slice(-199), clean];
    await setSetting(ctx, `flow_dismissed:${currency}`, next);
  }
  return { dismissed: true, key: clean };
}

export async function getMoneyFlow(
  ctx: Ctx,
  currency: Currency,
  opts: { from: string; to: string; accountId?: string; excludePassThrough?: boolean; includeEvents?: boolean },
): Promise<MoneyFlowGraph & { eventsById?: Record<string, FlowEventSnapshot> }> {
  if (!isISODate(opts.from) || !isISODate(opts.to)) fail("invalid_date", "Date range must use YYYY-MM-DD.");
  const params: unknown[] = [ctx.owner, currency, opts.from, opts.to];
  let accountClause = "";
  if (opts.accountId) {
    params.push(opts.accountId);
    accountClause = `AND EXISTS (SELECT 1 FROM tally_journal_postings p WHERE p.owner_id=e.owner_id AND p.currency=e.currency AND p.event_id=e.id AND p.financial_account_id=$${params.length})`;
  }
  const evIdsRes = await ctx.db.query(
    `SELECT e.id FROM tally_journal_events e
     WHERE e.owner_id=$1 AND e.currency=$2 AND e.effective_date BETWEEN $3::date AND $4::date
       AND e.event_kind NOT IN ('opening','opening_correction','reconciliation','reversal')
       AND NOT EXISTS (SELECT 1 FROM tally_journal_events r WHERE r.owner_id=e.owner_id AND r.currency=e.currency AND r.related_event_id=e.id AND r.event_kind='reversal')
       ${accountClause}
     ORDER BY e.effective_date ASC LIMIT 2000`,
    params,
  );
  const ids = evIdsRes.rows.map((r) => r.id as string);
  let snapshots = ids.length ? (await loadEvents(ctx, currency, ids)).map(toSnapshot) : [];

  if (opts.excludePassThrough) {
    const excl = await passThroughExclusions(ctx, currency, opts.from, opts.to);
    if (excl.byEventId.size) {
      snapshots = snapshots
        .map((s) => {
          const cut = excl.byEventId.get(s.id) ?? 0;
          if (!cut) return s;
          const remaining = Math.max(0, s.amountMinor - cut);
          if (remaining === 0) return null;
          return { ...s, amountMinor: remaining, splits: s.splits.length === 1 ? [{ ...s.splits[0], amountMinor: remaining }] : s.splits };
        })
        .filter((x): x is FlowEventSnapshot => x !== null);
    }
  }

  const accounts = await accountDocs(ctx, currency, true);
  const cats = await categoryMap(ctx);
  const graph = buildMoneyFlowGraph(snapshots, accounts, cats, opts.from, opts.to);
  if (opts.includeEvents) return { ...graph, eventsById: Object.fromEntries(snapshots.map((s) => [s.id, s])) };
  return graph;
}

/**
 * Returns non-P&L pass-through exclusions for events linked to active `exclude_from_pnl = true` flows.
 * Account balances and journals are never modified; reports subtract only these linked amounts.
 */
export async function passThroughExclusions(ctx: Ctx, currency: Currency, from: string, to: string) {
  const res = await ctx.db.query(
    `WITH linked AS (
       SELECT e.owner_id, e.currency, e.id AS event_id,
         to_char(e.effective_date,'YYYY-MM') AS month,
         e.event_kind AS kind,
         e.payee_id,
         bool_or(l.allocated_minor IS NULL) AS has_full_link,
         coalesce(sum(l.allocated_minor), 0) AS partial_allocated
       FROM tally_money_flow_links l
       JOIN tally_money_flows f ON f.owner_id=l.owner_id AND f.currency=l.currency AND f.id=l.flow_id
       JOIN tally_journal_events e ON e.owner_id=l.owner_id AND e.currency=l.currency AND e.id=l.event_id
       WHERE l.owner_id=$1 AND l.currency=$2
         AND f.exclude_from_pnl = true
         AND f.status <> 'archived'
         AND e.event_kind IN ('income','expense','refund')
         AND e.effective_date BETWEEN $3::date AND $4::date
         AND NOT EXISTS (
           SELECT 1 FROM tally_journal_events r
           WHERE r.owner_id=e.owner_id AND r.currency=e.currency AND r.related_event_id=e.id AND r.event_kind='reversal'
         )
       GROUP BY e.owner_id, e.currency, e.id, e.effective_date, e.event_kind, e.payee_id
     )
     SELECT lk.event_id, lk.month, lk.kind, lk.payee_id,
       lk.has_full_link, lk.partial_allocated,
       min(p.category_id) AS category_id,
       coalesce(sum(p.amount_minor), 0) AS event_amount
     FROM linked lk
     JOIN tally_journal_postings p
       ON p.owner_id=lk.owner_id AND p.currency=lk.currency AND p.event_id=lk.event_id AND p.role IN ('income','expense')
     GROUP BY lk.event_id, lk.month, lk.kind, lk.payee_id, lk.has_full_link, lk.partial_allocated`,
    [ctx.owner, currency, from, to],
  );

  const byEventId = new Map<string, number>();
  const byMonth = new Map<string, { incomeMinor: number; expenseMinor: number }>();
  const byCategory = new Map<string, number>();
  const byPayee = new Map<string, number>();
  let totalIncomeMinor = 0;
  let totalExpenseMinor = 0;

  for (const r of res.rows) {
    const eventAmt = num(r.event_amount);
    const excluded = r.has_full_link ? eventAmt : Math.min(eventAmt, num(r.partial_allocated));
    if (excluded <= 0) continue;
    byEventId.set(r.event_id as string, excluded);
    const m = r.month as string;
    const mEntry = byMonth.get(m) ?? { incomeMinor: 0, expenseMinor: 0 };
    const catId = r.category_id as string | null;

    if (r.kind === "income") {
      mEntry.incomeMinor += excluded;
      totalIncomeMinor += excluded;
      if (catId) byCategory.set(`income:${catId}`, (byCategory.get(`income:${catId}`) ?? 0) + excluded);
    } else if (r.kind === "expense") {
      mEntry.expenseMinor += excluded;
      totalExpenseMinor += excluded;
      if (catId) byCategory.set(`expense:${catId}`, (byCategory.get(`expense:${catId}`) ?? 0) + excluded);
      if (r.payee_id) byPayee.set(r.payee_id as string, (byPayee.get(r.payee_id as string) ?? 0) + excluded);
    } else if (r.kind === "refund") {
      // A refund posted as a credit to expense reduced expense; excluding it restores expense.
      mEntry.expenseMinor -= excluded;
      totalExpenseMinor -= excluded;
      if (catId) byCategory.set(`expense:${catId}`, (byCategory.get(`expense:${catId}`) ?? 0) - excluded);
      if (r.payee_id) byPayee.set(r.payee_id as string, (byPayee.get(r.payee_id as string) ?? 0) - excluded);
    }
    byMonth.set(m, mEntry);
  }

  return { byEventId, byMonth, byCategory, byPayee, totalIncomeMinor, totalExpenseMinor };
}
