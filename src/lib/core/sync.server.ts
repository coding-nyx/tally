import { num, type Ctx } from "./db.server.ts";
import { rowToExternalLink, type ExternalLinkView } from "./links.server.ts";
import type { Currency } from "./money.ts";

export type TallySyncPullResult = {
  ok: true;
  cursor: number;
  hasMore: boolean;
  serverTime: string;
  accounts: unknown[];
  events: unknown[];
  categories: unknown[];
  budgets: unknown[];
  subscriptions: unknown[];
  holdings: unknown[];
  valuations: unknown[];
  moneyFlows: unknown[];
  proposals: unknown[];
  externalLinks: ExternalLinkView[];
};

export async function syncPull(
  ctx: Ctx,
  input: { cursor?: number; limit?: number; currency?: Currency } = {},
): Promise<TallySyncPullResult> {
  const cursor = Math.max(0, Math.trunc(input.cursor ?? 0));
  const limit = Math.min(Math.max(1, Math.trunc(input.limit ?? 200)), 500);
  const currencyFilter = input.currency ?? null;

  const seqRes = await ctx.db.query(
    `SELECT id, tbl, sync_seq FROM (
       SELECT id::text AS id, 'account'::text AS tbl, sync_seq FROM tally_financial_accounts
         WHERE owner_id=$1 AND sync_seq > $2 AND ($3::text IS NULL OR currency=$3)
       UNION ALL SELECT id::text, 'event'::text, sync_seq FROM tally_journal_events
         WHERE owner_id=$1 AND sync_seq > $2 AND ($3::text IS NULL OR currency=$3)
       UNION ALL SELECT id::text, 'category'::text, sync_seq FROM tally_categories
         WHERE owner_id=$1 AND sync_seq > $2
       UNION ALL SELECT month || ':' || category_id, 'budget'::text, sync_seq FROM tally_budgets
         WHERE owner_id=$1 AND sync_seq > $2 AND ($3::text IS NULL OR currency=$3)
       UNION ALL SELECT id::text, 'subscription'::text, sync_seq FROM tally_subscriptions
         WHERE owner_id=$1 AND sync_seq > $2 AND ($3::text IS NULL OR currency=$3)
       UNION ALL SELECT id::text, 'holding'::text, sync_seq FROM tally_holdings
         WHERE owner_id=$1 AND sync_seq > $2 AND ($3::text IS NULL OR currency=$3)
       UNION ALL SELECT id::text, 'valuation'::text, sync_seq FROM tally_valuations
         WHERE owner_id=$1 AND sync_seq > $2 AND ($3::text IS NULL OR currency=$3)
       UNION ALL SELECT id::text, 'money_flow'::text, sync_seq FROM tally_money_flows
         WHERE owner_id=$1 AND sync_seq > $2 AND ($3::text IS NULL OR currency=$3)
       UNION ALL SELECT id::text, 'proposal'::text, sync_seq FROM tally_ai_proposals
         WHERE owner_id=$1 AND sync_seq > $2
       UNION ALL SELECT id::text, 'external_link'::text, sync_seq FROM tally_external_links
         WHERE owner_id=$1 AND sync_seq > $2 AND ($3::text IS NULL OR currency IS NULL OR currency=$3)
     ) u
     ORDER BY sync_seq ASC
     LIMIT $4`,
    [ctx.owner, cursor, currencyFilter, limit + 1],
  );

  const hasMore = seqRes.rows.length > limit;
  const page = seqRes.rows.slice(0, limit);
  const nextCursor = page.length ? num(page[page.length - 1]!.sync_seq) : cursor;
  const idsBy = (tbl: string) => page.filter((r) => r.tbl === tbl).map((r) => String(r.id));

  const fetchByUuid = async (table: string, ids: string[], hasCurrency = true) => {
    if (!ids.length) return [];
    const r = await ctx.db.query(
      `SELECT * FROM ${table} WHERE owner_id=$1 AND id = ANY($2::uuid[]) ${hasCurrency && currencyFilter ? "AND currency=$3" : ""} ORDER BY sync_seq ASC`,
      hasCurrency && currencyFilter ? [ctx.owner, ids, currencyFilter] : [ctx.owner, ids],
    );
    return r.rows;
  };

  const budgetKeys = idsBy("budget");
  const [
    accounts,
    events,
    categories,
    budgets,
    subscriptions,
    holdings,
    valuations,
    moneyFlows,
    proposals,
    externalLinkRows,
  ] = await Promise.all([
    fetchByUuid("tally_financial_accounts", idsBy("account")),
    fetchByUuid("tally_journal_events", idsBy("event")),
    idsBy("category").length
      ? ctx.db.query(`SELECT * FROM tally_categories WHERE owner_id=$1 AND id = ANY($2::text[]) ORDER BY sync_seq ASC`, [ctx.owner, idsBy("category")]).then((r) => r.rows)
      : Promise.resolve([]),
    budgetKeys.length
      ? ctx.db.query(
          `SELECT * FROM tally_budgets WHERE owner_id=$1 AND (month || ':' || category_id) = ANY($2::text[]) ${currencyFilter ? "AND currency=$3" : ""} ORDER BY sync_seq ASC`,
          currencyFilter ? [ctx.owner, budgetKeys, currencyFilter] : [ctx.owner, budgetKeys],
        ).then((r) => r.rows)
      : Promise.resolve([]),
    fetchByUuid("tally_subscriptions", idsBy("subscription")),
    fetchByUuid("tally_holdings", idsBy("holding")),
    fetchByUuid("tally_valuations", idsBy("valuation")),
    fetchByUuid("tally_money_flows", idsBy("money_flow")),
    fetchByUuid("tally_ai_proposals", idsBy("proposal"), false),
    fetchByUuid("tally_external_links", idsBy("external_link"), false),
  ]);

  return {
    ok: true,
    cursor: nextCursor,
    hasMore,
    serverTime: new Date().toISOString(),
    accounts: accounts.map((r) => ({ ...(r.document ?? {}), currency: r.currency, syncSeq: num(r.sync_seq) })),
    events: events.map((r) => ({
      ...(r.document ?? {}),
      currency: r.currency,
      effectiveDate: r.effective_date,
      note: r.note ?? "",
      source: r.source ?? "manual",
      syncSeq: num(r.sync_seq),
    })),
    categories: categories.map((r) => ({ id: r.id, kind: r.kind, name: r.name, archived: Boolean(r.archived), syncSeq: num(r.sync_seq) })),
    budgets: budgets.map((r) => ({ currency: r.currency, month: r.month, categoryId: r.category_id, limitMinor: num(r.limit_minor), syncSeq: num(r.sync_seq) })),
    subscriptions: subscriptions.map((r) => ({ id: r.id, currency: r.currency, name: r.name, status: r.status, amountMinor: num(r.amount_minor), nextBillingDate: r.next_billing_date, syncSeq: num(r.sync_seq) })),
    holdings: holdings.map((r) => ({ id: r.id, currency: r.currency, accountId: r.account_id, type: r.type, name: r.name, archived: Boolean(r.archived), syncSeq: num(r.sync_seq) })),
    valuations: valuations.map((r) => ({ id: r.id, currency: r.currency, holdingId: r.holding_id, date: r.date, valueMinor: num(r.value_minor), costMinor: num(r.cost_minor), syncSeq: num(r.sync_seq) })),
    moneyFlows: moneyFlows.map((r) => ({ id: r.id, currency: r.currency, title: r.title, kind: r.kind, status: r.status, syncSeq: num(r.sync_seq) })),
    proposals: proposals.map((r) => ({
      id: r.id,
      source: r.source ?? "assistant",
      summary: r.summary || r.payload?.summary || "",
      rationale: r.rationale ?? null,
      changes: Array.isArray(r.changes) && r.changes.length ? r.changes : (r.payload?.changes ?? []),
      status: r.status,
      result: r.result ?? null,
      syncSeq: num(r.sync_seq),
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date(r.created_at).toISOString(),
    })),
    externalLinks: externalLinkRows.map(rowToExternalLink),
  };
}
