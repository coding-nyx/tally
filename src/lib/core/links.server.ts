import { randomUUID } from "node:crypto";
import { audit, num, type Ctx } from "./db.server.ts";
import { fail, notFound } from "./errors.ts";
import type { Currency } from "./money.ts";

export const LINK_APPS = ["sapphire", "almanac", "tally"] as const;
export type LinkApp = (typeof LINK_APPS)[number];

export const LINK_RELATIONS = [
  "related",
  "promotes_to",
  "promoted_from",
  "funds_project",
  "reimburses",
  "evidence_for",
  "reviewed_in",
] as const;
export type LinkRelation = (typeof LINK_RELATIONS)[number];

export const TALLY_LINK_SOURCE_TYPES = [
  "account",
  "transaction",
  "holding",
  "loan",
  "card",
  "subscription",
  "salary_fy",
  "budget",
  "money_flow",
] as const;
export type TallyLinkSourceType = (typeof TALLY_LINK_SOURCE_TYPES)[number];

export const LINK_ENTITY_TYPES_BY_APP = {
  sapphire: ["note", "work_item", "project", "cycle", "meeting", "folder"],
  almanac: ["entry", "open_loop", "review", "entity", "soul_record", "vault_item"],
  tally: ["account", "transaction", "holding", "loan", "card", "subscription", "salary_fy", "budget", "money_flow"],
} as const satisfies Record<LinkApp, readonly string[]>;

export function isValidEntityTypeForApp(app: LinkApp, entityType: string): boolean {
  return (LINK_ENTITY_TYPES_BY_APP[app] as readonly string[]).includes(entityType);
}

export type ExternalLinkView = {
  id: string;
  currency: Currency | null;
  sourceType: TallyLinkSourceType;
  sourceId: string;
  app: LinkApp;
  entityType: string;
  externalId: string;
  relation: LinkRelation;
  label: string;
  urlPath: string;
  metadata: Record<string, unknown>;
  notes: string;
  revision: number;
  syncSeq: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

export function rowToExternalLink(row: any): ExternalLinkView {
  return {
    id: row.id,
    currency: (row.currency ?? null) as Currency | null,
    sourceType: row.source_type as TallyLinkSourceType,
    sourceId: String(row.source_id),
    app: row.app as LinkApp,
    entityType: String(row.entity_type),
    externalId: String(row.external_id),
    relation: (row.relation ?? "related") as LinkRelation,
    label: String(row.label),
    urlPath: String(row.url_path ?? ""),
    metadata: row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>) : {},
    notes: String(row.notes ?? ""),
    revision: num(row.revision),
    syncSeq: num(row.sync_seq),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    deletedAt: row.deleted_at ? new Date(row.deleted_at).toISOString() : null,
  };
}

export async function listExternalLinks(
  ctx: Ctx,
  filter: {
    currency?: Currency;
    sourceType?: TallyLinkSourceType;
    sourceId?: string;
    app?: LinkApp;
    relation?: LinkRelation;
    limit?: number;
  } = {},
): Promise<ExternalLinkView[]> {
  const clauses = ["owner_id = $1", "deleted_at IS NULL"];
  const params: unknown[] = [ctx.owner];
  let idx = 2;
  if (filter.currency) {
    clauses.push(`(currency IS NULL OR currency = $${idx++})`);
    params.push(filter.currency);
  }
  if (filter.sourceType) {
    clauses.push(`source_type = $${idx++}`);
    params.push(filter.sourceType);
  }
  if (filter.sourceId) {
    clauses.push(`source_id = $${idx++}`);
    params.push(filter.sourceId);
  }
  if (filter.app) {
    clauses.push(`app = $${idx++}`);
    params.push(filter.app);
  }
  if (filter.relation) {
    clauses.push(`relation = $${idx++}`);
    params.push(filter.relation);
  }
  params.push(Math.min(Math.max(1, filter.limit ?? 100), 500));
  const r = await ctx.db.query(
    `SELECT * FROM tally_external_links WHERE ${clauses.join(" AND ")} ORDER BY updated_at DESC LIMIT $${idx}`,
    params,
  );
  return r.rows.map(rowToExternalLink);
}

export async function upsertExternalLink(
  ctx: Ctx,
  input: {
    id?: string;
    currency?: Currency | null;
    sourceType: TallyLinkSourceType;
    sourceId: string;
    app: LinkApp;
    entityType: string;
    externalId: string;
    relation?: LinkRelation;
    label: string;
    urlPath?: string;
    metadata?: Record<string, unknown>;
    notes?: string;
  },
): Promise<ExternalLinkView> {
  if (!isValidEntityTypeForApp(input.app, input.entityType)) {
    fail("invalid_args", `Entity type "${input.entityType}" is not valid for app "${input.app}".`, 400);
  }
  const relation = input.relation ?? "related";
  const existingR = await ctx.db.query(
    `SELECT * FROM tally_external_links
     WHERE owner_id = $1 AND source_type = $2 AND source_id = $3 AND app = $4 AND entity_type = $5 AND external_id = $6 AND deleted_at IS NULL`,
    [ctx.owner, input.sourceType, input.sourceId, input.app, input.entityType, input.externalId.trim()],
  );
  if (existingR.rows[0]) {
    const existing = existingR.rows[0];
    const upd = await ctx.db.query(
      `UPDATE tally_external_links
       SET relation = $3,
           label = $4,
           url_path = $5,
           metadata = $6::jsonb,
           notes = $7,
           revision = revision + 1,
           sync_seq = nextval('tally_sync_seq'),
           updated_at = now()
       WHERE owner_id = $1 AND id = $2
       RETURNING *`,
      [
        ctx.owner,
        existing.id,
        relation,
        input.label.trim(),
        input.urlPath ?? existing.url_path ?? "",
        JSON.stringify(input.metadata ?? existing.metadata ?? {}),
        input.notes ?? existing.notes ?? "",
      ],
    );
    await audit(ctx, "link.update", "external_link", existing.id, { app: input.app, entityType: input.entityType });
    return rowToExternalLink(upd.rows[0]);
  }

  const id = input.id ?? randomUUID();
  const ins = await ctx.db.query(
    `INSERT INTO tally_external_links(
       owner_id, id, currency, source_type, source_id, app, entity_type, external_id,
       relation, label, url_path, metadata, notes
     ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13)
     RETURNING *`,
    [
      ctx.owner,
      id,
      input.currency ?? null,
      input.sourceType,
      input.sourceId.trim(),
      input.app,
      input.entityType,
      input.externalId.trim(),
      relation,
      input.label.trim(),
      input.urlPath ?? "",
      JSON.stringify(input.metadata ?? {}),
      input.notes ?? "",
    ],
  );
  await audit(ctx, "link.create", "external_link", id, { app: input.app, entityType: input.entityType });
  return rowToExternalLink(ins.rows[0]);
}

export async function deleteExternalLink(ctx: Ctx, id: string): Promise<{ id: string; deleted: true }> {
  const upd = await ctx.db.query(
    `UPDATE tally_external_links
     SET deleted_at = now(), updated_at = now(), revision = revision + 1, sync_seq = nextval('tally_sync_seq')
     WHERE owner_id = $1 AND id = $2 AND deleted_at IS NULL
     RETURNING id`,
    [ctx.owner, id],
  );
  if (upd.rowCount === 0) notFound("External link");
  await audit(ctx, "link.delete", "external_link", id);
  return { id, deleted: true };
}
