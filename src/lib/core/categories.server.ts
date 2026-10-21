import { randomUUID } from "node:crypto";
import type { Ctx } from "./db.server.ts";
import { audit } from "./db.server.ts";
import { DEFAULT_CATEGORIES, UNCATEGORISED_EXPENSE, OTHER_INCOME } from "./defaults.ts";
import { fail, notFound } from "./errors.ts";
import type { Currency } from "./money.ts";
import { merchantKey, merchantTokens, normalizeDescription, titleCase } from "./text.ts";

export type Category = { id: string; kind: "income" | "expense"; name: string; icon: string | null; color: string | null; parentId: string | null; archived: boolean; builtin: boolean; sort: number };
export type Payee = { id: string; name: string; defaultCategoryId: string | null; defaultAccountId: string | null; useCount: number; lastUsed: string | null };
export type Rule = { id: string; pattern: string; matchKind: "contains" | "regex" | "equals"; categoryId: string | null; payeeName: string | null; accountId: string | null; transferAccountId: string | null; priority: number; source: string; hits: number; createdAt: string };

const rowToCategory = (r: any): Category => ({ id: r.id, kind: r.kind, name: r.name, icon: r.icon, color: r.color, parentId: r.parent_id, archived: r.archived, builtin: r.builtin, sort: r.sort });

/** Idempotently seeds built-ins (by id or by same-kind name) without touching user categories. */
export async function ensureDefaultCategories(ctx: Ctx) {
  const existing = await ctx.db.query("SELECT id, kind, lower(name) AS lname FROM tally_categories WHERE owner_id=$1", [ctx.owner]);
  const ids = new Set(existing.rows.map((r) => r.id));
  const names = new Set(existing.rows.map((r) => `${r.kind}:${r.lname}`));
  let sort = 0;
  for (const c of DEFAULT_CATEGORIES) {
    sort += 10;
    if (ids.has(c.id) || names.has(`${c.kind}:${c.name.toLowerCase()}`)) continue;
    await ctx.db.query("INSERT INTO tally_categories(owner_id,id,kind,name,icon,color,builtin,sort) VALUES($1,$2,$3,$4,$5,$6,true,$7) ON CONFLICT DO NOTHING", [ctx.owner, c.id, c.kind, c.name, c.icon, c.color, sort]);
  }
}
export async function listCategories(ctx: Ctx, includeArchived = false): Promise<Category[]> {
  const r = await ctx.db.query(`SELECT * FROM tally_categories WHERE owner_id=$1 ${includeArchived ? "" : "AND NOT archived"} ORDER BY kind DESC, sort, name`, [ctx.owner]);
  return r.rows.map(rowToCategory);
}
export async function categoryMap(ctx: Ctx) {
  const all = await listCategories(ctx, true);
  return new Map(all.map((c) => [c.id, c]));
}
export async function requireCategory(ctx: Ctx, id: string, kind?: "income" | "expense") {
  const r = await ctx.db.query("SELECT * FROM tally_categories WHERE owner_id=$1 AND id=$2", [ctx.owner, id]);
  if (!r.rows[0]) notFound(`Category ${id}`);
  const c = rowToCategory(r.rows[0]);
  if (kind && c.kind !== kind) fail("invalid_category", `${c.name} is an ${c.kind} category; this entry needs an ${kind} category.`);
  return c;
}
export async function createCategory(ctx: Ctx, input: { kind: "income" | "expense"; name: string; icon?: string; color?: string; parentId?: string }) {
  const name = input.name.trim();
  if (!name) fail("invalid_args", "Category name is required.");
  const dup = await ctx.db.query("SELECT 1 FROM tally_categories WHERE owner_id=$1 AND kind=$2 AND lower(name)=lower($3)", [ctx.owner, input.kind, name]);
  if (dup.rows.length) fail("category_conflict", "A category with this name already exists.", 409);
  const id = `${input.kind}:${randomUUID()}`;
  const max = await ctx.db.query("SELECT coalesce(max(sort),0) AS m FROM tally_categories WHERE owner_id=$1", [ctx.owner]);
  await ctx.db.query("INSERT INTO tally_categories(owner_id,id,kind,name,icon,color,parent_id,sort) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", [ctx.owner, id, input.kind, name, input.icon ?? null, input.color ?? null, input.parentId ?? null, Number(max.rows[0].m) + 10]);
  await audit(ctx, "category.create", "category", id, { name });
  return requireCategory(ctx, id);
}
export async function updateCategory(ctx: Ctx, id: string, patch: { name?: string; icon?: string | null; color?: string | null; archived?: boolean; sort?: number; parentId?: string | null }) {
  const c = await requireCategory(ctx, id);
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name) fail("invalid_args", "Category name is required.");
    const dup = await ctx.db.query("SELECT 1 FROM tally_categories WHERE owner_id=$1 AND kind=$2 AND lower(name)=lower($3) AND id<>$4", [ctx.owner, c.kind, name, id]);
    if (dup.rows.length) fail("category_conflict", "A category with this name already exists.", 409);
  }
  if (patch.archived && [UNCATEGORISED_EXPENSE, OTHER_INCOME].includes(id)) fail("invalid_args", "This fallback category cannot be archived.");
  await ctx.db.query(
    `UPDATE tally_categories SET name=coalesce($3,name), icon=CASE WHEN $4::boolean THEN $5 ELSE icon END, color=CASE WHEN $6::boolean THEN $7 ELSE color END,
      archived=coalesce($8,archived), sort=coalesce($9,sort), parent_id=CASE WHEN $10::boolean THEN $11 ELSE parent_id END WHERE owner_id=$1 AND id=$2`,
    [ctx.owner, id, patch.name?.trim() ?? null, patch.icon !== undefined, patch.icon ?? null, patch.color !== undefined, patch.color ?? null, patch.archived ?? null, patch.sort ?? null, patch.parentId !== undefined, patch.parentId ?? null],
  );
  await audit(ctx, "category.update", "category", id, patch);
  return requireCategory(ctx, id);
}
/** Moves every posting from one category to another (same kind), then archives the source. */
export async function mergeCategory(ctx: Ctx, fromId: string, intoId: string) {
  const from = await requireCategory(ctx, fromId);
  const into = await requireCategory(ctx, intoId, from.kind);
  const moved = await ctx.db.query("UPDATE tally_journal_postings SET category_id=$3 WHERE owner_id=$1 AND category_id=$2", [ctx.owner, fromId, intoId]);
  await ctx.db.query("UPDATE tally_rules SET category_id=$3 WHERE owner_id=$1 AND category_id=$2", [ctx.owner, fromId, intoId]);
  await ctx.db.query("UPDATE tally_payees SET default_category_id=$3 WHERE owner_id=$1 AND default_category_id=$2", [ctx.owner, fromId, intoId]);
  await ctx.db.query("UPDATE tally_import_rows SET category_id=$3 WHERE owner_id=$1 AND category_id=$2", [ctx.owner, fromId, intoId]);
  await ctx.db.query("DELETE FROM tally_budgets WHERE owner_id=$1 AND category_id=$2", [ctx.owner, fromId]);
  if (!from.builtin) await ctx.db.query("UPDATE tally_categories SET archived=true WHERE owner_id=$1 AND id=$2", [ctx.owner, fromId]);
  else await ctx.db.query("UPDATE tally_categories SET archived=true WHERE owner_id=$1 AND id=$2 AND id NOT IN ($3,$4)", [ctx.owner, fromId, UNCATEGORISED_EXPENSE, OTHER_INCOME]);
  await audit(ctx, "category.merge", "category", fromId, { into: intoId, moved: moved.rowCount });
  return { moved: moved.rowCount ?? 0, into };
}

// ---------- payees ----------
const rowToPayee = (r: any): Payee => ({ id: r.id, name: r.name, defaultCategoryId: r.default_category_id, defaultAccountId: r.default_account_id, useCount: r.use_count, lastUsed: r.last_used ? String(r.last_used).slice(0, 10) : null });
export function normalizePayee(name: string) {
  return normalizeDescription(name).slice(0, 120);
}
export async function upsertPayee(ctx: Ctx, currency: Currency, name: string, hints: { categoryId?: string | null; accountId?: string | null; date?: string } = {}) {
  const clean = name.trim().replace(/\s+/g, " ").slice(0, 120);
  const normalized = normalizePayee(clean);
  if (!normalized) return null;
  const r = await ctx.db.query(
    `INSERT INTO tally_payees(owner_id,currency,id,name,normalized,default_category_id,default_account_id,use_count,last_used)
     VALUES($1,$2,$3,$4,$5,$6,$7,1,$8)
     ON CONFLICT(owner_id,currency,normalized) DO UPDATE SET use_count=tally_payees.use_count+1,
       last_used=greatest(tally_payees.last_used, excluded.last_used),
       default_category_id=coalesce(excluded.default_category_id, tally_payees.default_category_id),
       default_account_id=coalesce(excluded.default_account_id, tally_payees.default_account_id)
     RETURNING *`,
    [ctx.owner, currency, randomUUID(), clean, normalized, hints.categoryId ?? null, hints.accountId ?? null, hints.date ?? null],
  );
  return rowToPayee(r.rows[0]);
}
export async function searchPayees(ctx: Ctx, currency: Currency, q: string, limit = 8): Promise<Payee[]> {
  const needle = normalizePayee(q);
  const r = needle
    ? await ctx.db.query("SELECT * FROM tally_payees WHERE owner_id=$1 AND currency=$2 AND normalized LIKE '%'||$3||'%' ORDER BY (normalized LIKE $3||'%') DESC, use_count DESC, last_used DESC NULLS LAST LIMIT $4", [ctx.owner, currency, needle, limit])
    : await ctx.db.query("SELECT * FROM tally_payees WHERE owner_id=$1 AND currency=$2 ORDER BY last_used DESC NULLS LAST, use_count DESC LIMIT $3", [ctx.owner, currency, limit]);
  return r.rows.map(rowToPayee);
}
export async function updatePayee(ctx: Ctx, currency: Currency, id: string, patch: { name?: string; defaultCategoryId?: string | null; defaultAccountId?: string | null }) {
  const current = await ctx.db.query("SELECT * FROM tally_payees WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  if (!current.rows[0]) notFound("Payee");
  const name = patch.name?.trim();
  await ctx.db.query(
    `UPDATE tally_payees SET name=coalesce($4,name), normalized=coalesce($5,normalized),
       default_category_id=CASE WHEN $6::boolean THEN $7 ELSE default_category_id END,
       default_account_id=CASE WHEN $8::boolean THEN $9 ELSE default_account_id END WHERE owner_id=$1 AND currency=$2 AND id=$3`,
    [ctx.owner, currency, id, name || null, name ? normalizePayee(name) : null, patch.defaultCategoryId !== undefined, patch.defaultCategoryId ?? null, patch.defaultAccountId !== undefined, patch.defaultAccountId ?? null],
  );
  await audit(ctx, "payee.update", "payee", id, patch);
  const r = await ctx.db.query("SELECT * FROM tally_payees WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  return rowToPayee(r.rows[0]);
}

// ---------- rules + categorisation ----------
const rowToRule = (r: any): Rule => ({ id: r.id, pattern: r.pattern, matchKind: r.match_kind, categoryId: r.category_id, payeeName: r.payee_name, accountId: r.account_id, transferAccountId: r.transfer_account_id, priority: r.priority, source: r.source, hits: r.hits, createdAt: new Date(r.created_at).toISOString() });
export async function listRules(ctx: Ctx, currency: Currency): Promise<Rule[]> {
  const r = await ctx.db.query("SELECT * FROM tally_rules WHERE owner_id=$1 AND currency=$2 ORDER BY priority, created_at", [ctx.owner, currency]);
  return r.rows.map(rowToRule);
}
export async function createRule(ctx: Ctx, currency: Currency, input: { pattern: string; matchKind?: Rule["matchKind"]; categoryId?: string | null; payeeName?: string | null; accountId?: string | null; transferAccountId?: string | null; priority?: number; source?: "manual" | "learned" | "ai" }) {
  const pattern = input.matchKind === "regex" ? input.pattern.trim() : normalizeDescription(input.pattern);
  if (!pattern) fail("invalid_args", "Rule pattern is required.");
  if (input.matchKind === "regex") {
    try { new RegExp(pattern, "i"); } catch { fail("invalid_args", "Invalid regular expression."); }
  }
  if (!input.categoryId && !input.payeeName && !input.transferAccountId) fail("invalid_args", "A rule needs a category, payee name or transfer account.");
  if (input.categoryId) await requireCategory(ctx, input.categoryId);
  // A learned rule for a pattern that already has a manual rule must not override it.
  const existing = await ctx.db.query("SELECT * FROM tally_rules WHERE owner_id=$1 AND currency=$2 AND pattern=$3 AND match_kind=$4", [ctx.owner, currency, pattern, input.matchKind ?? "contains"]);
  if (existing.rows[0]) {
    if (existing.rows[0].source === "manual" && (input.source ?? "manual") !== "manual") return rowToRule(existing.rows[0]);
    await ctx.db.query("UPDATE tally_rules SET category_id=coalesce($4,category_id), payee_name=coalesce($5,payee_name), transfer_account_id=coalesce($6,transfer_account_id), source=$7, priority=coalesce($8,priority) WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, existing.rows[0].id, input.categoryId ?? null, input.payeeName ?? null, input.transferAccountId ?? null, input.source ?? "manual", input.priority ?? null]);
    const r = await ctx.db.query("SELECT * FROM tally_rules WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, existing.rows[0].id]);
    return rowToRule(r.rows[0]);
  }
  const id = randomUUID();
  await audit(ctx, "rule.create", "rule", id, { pattern, source: input.source ?? "manual" });
  await ctx.db.query("INSERT INTO tally_rules(owner_id,currency,id,pattern,match_kind,category_id,payee_name,account_id,transfer_account_id,priority,source) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)", [ctx.owner, currency, id, pattern, input.matchKind ?? "contains", input.categoryId ?? null, input.payeeName?.trim() || null, input.accountId ?? null, input.transferAccountId ?? null, input.priority ?? (input.source === "learned" ? 200 : 100), input.source ?? "manual"]);
  const r = await ctx.db.query("SELECT * FROM tally_rules WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  return rowToRule(r.rows[0]);
}
export async function deleteRule(ctx: Ctx, currency: Currency, id: string) {
  const r = await ctx.db.query("DELETE FROM tally_rules WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  if (!r.rowCount) notFound("Rule");
  await audit(ctx, "rule.delete", "rule", id);
  return { deleted: true };
}
/** Remember "this description belongs to this category/payee" after a user decision. */
export async function learnFromDecision(ctx: Ctx, currency: Currency, description: string, decision: { categoryId?: string | null; payeeName?: string | null; transferAccountId?: string | null }) {
  const key = merchantKey(description);
  if (!key || key.length < 3) return null;
  if (!decision.categoryId && !decision.payeeName && !decision.transferAccountId) return null;
  return createRule(ctx, currency, { pattern: key, matchKind: "contains", categoryId: decision.categoryId ?? null, payeeName: decision.payeeName ?? null, transferAccountId: decision.transferAccountId ?? null, source: "learned", priority: 200 });
}

const regexCache = new Map<string, RegExp>();
/** Short keywords must match whole words so "lic" never hits "slice" or "amznlpa" never becomes "lpa". */
function keywordRegex(keyword: string) {
  let re = regexCache.get(keyword);
  if (!re) { re = new RegExp(`(?:^|[^a-z0-9])${keyword.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i"); regexCache.set(keyword, re); }
  return re;
}
export type Suggestion = { categoryId: string | null; payeeName: string | null; transferAccountId: string | null; confidence: number; basis: "rule" | "payee" | "keyword" | "none"; ruleId?: string };
export type Categoriser = (description: string, direction: "in" | "out", accountId?: string) => Suggestion;

/** Builds an in-memory categoriser for one currency: rules, then payee memory, then built-in keywords. */
export async function buildCategoriser(ctx: Ctx, currency: Currency): Promise<Categoriser> {
  const rules = await listRules(ctx, currency);
  const compiled = rules.map((r) => ({ rule: r, test: r.matchKind === "regex" ? new RegExp(r.pattern, "i") : null }));
  const payees = await ctx.db.query("SELECT name, normalized, default_category_id FROM tally_payees WHERE owner_id=$1 AND currency=$2 AND default_category_id IS NOT NULL AND length(normalized) >= 3", [ctx.owner, currency]);
  const payeeList = payees.rows as Array<{ name: string; normalized: string; default_category_id: string }>;
  const categories = await listCategories(ctx, true);
  const active = new Set(categories.filter((c) => !c.archived).map((c) => c.id));
  const keywordRows = DEFAULT_CATEGORIES.filter((c) => active.has(c.id)).flatMap((c) => c.keywords.map((k) => ({ keyword: k.toLowerCase(), categoryId: c.id, kind: c.kind })));
  return (description, direction, accountId) => {
    const normalized = normalizeDescription(description);
    const raw = description.toLowerCase();
    for (const { rule, test } of compiled) {
      if (rule.accountId && accountId && rule.accountId !== accountId) continue;
      const hit = rule.matchKind === "regex" ? test!.test(description) : rule.matchKind === "equals" ? normalized === rule.pattern : normalized.includes(rule.pattern);
      if (!hit) continue;
      const categoryId = rule.categoryId && active.has(rule.categoryId) ? rule.categoryId : null;
      if (categoryId && !categoryId.startsWith(direction === "in" ? "income" : "expense") && !rule.transferAccountId) continue;
      return { categoryId, payeeName: rule.payeeName, transferAccountId: rule.transferAccountId, confidence: rule.source === "manual" ? 95 : 85, basis: "rule", ruleId: rule.id };
    }
    const tokens = merchantTokens(description);
    for (const p of payeeList) {
      if (!p.default_category_id.startsWith(direction === "in" ? "income" : "expense")) continue;
      if (normalized.includes(p.normalized) || tokens.some((t) => p.normalized === t)) {
        if (!active.has(p.default_category_id)) continue;
        return { categoryId: p.default_category_id, payeeName: p.name, transferAccountId: null, confidence: 75, basis: "payee" };
      }
    }
    const wantKind = direction === "in" ? "income" : "expense";
    let best: { categoryId: string; len: number } | null = null;
    for (const row of keywordRows) {
      if (row.kind !== wantKind) continue;
      const hit = row.keyword.length >= 7 ? raw.includes(row.keyword) || normalized.includes(row.keyword) : keywordRegex(row.keyword).test(normalized) || keywordRegex(row.keyword).test(raw);
      if (hit && (!best || row.keyword.length > best.len)) best = { categoryId: row.categoryId, len: row.keyword.length };
    }
    if (best) return { categoryId: best.categoryId, payeeName: tokens[0] ? titleCase(tokens[0]) : null, transferAccountId: null, confidence: 55, basis: "keyword" };
    return { categoryId: null, payeeName: tokens[0] ? titleCase(tokens[0]) : null, transferAccountId: null, confidence: 0, basis: "none" };
  };
}
