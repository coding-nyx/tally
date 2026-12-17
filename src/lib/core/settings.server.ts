import type { Ctx } from "./db.server.ts";
import { num, audit } from "./db.server.ts";
import { fail } from "./errors.ts";
import type { Currency } from "./money.ts";
import { requireCategory } from "./categories.server.ts";

export type NetWorthSettings = {
  includeLoans: boolean;
  includeCreditCards: boolean;
  includeInvestments: boolean;
};
export type Settings = {
  defaultCurrency: Currency;
  savingsGoal: Partial<Record<Currency, { name: string; targetMinor: number }>>;
  ai: { provider: "deepseek" | "openai-compatible"; baseUrl: string; model: string; hasKey: boolean; shareNotes: boolean };
  monthStartDay: number;
  theme: "system" | "light" | "dark";
  netWorth: NetWorthSettings;
};
const DEFAULTS: Omit<Settings, "ai"> & { ai: Omit<Settings["ai"], "hasKey"> } = {
  defaultCurrency: "INR",
  savingsGoal: {},
  ai: { provider: "deepseek", baseUrl: "https://api.deepseek.com", model: "deepseek-chat", shareNotes: true },
  monthStartDay: 1,
  theme: "system",
  netWorth: { includeLoans: false, includeCreditCards: true, includeInvestments: true },
};
export async function getSetting<T>(ctx: Ctx, key: string): Promise<T | null> {
  const r = await ctx.db.query("SELECT value FROM tally_settings WHERE owner_id=$1 AND key=$2", [ctx.owner, key]);
  return r.rows[0] ? (r.rows[0].value as T) : null;
}
export async function setSetting(ctx: Ctx, key: string, value: unknown) {
  await ctx.db.query("INSERT INTO tally_settings(owner_id,key,value,updated_at) VALUES($1,$2,$3,now()) ON CONFLICT(owner_id,key) DO UPDATE SET value=excluded.value, updated_at=now()", [ctx.owner, key, JSON.stringify(value)]);
}
export async function getSettings(ctx: Ctx, env = process.env): Promise<Settings> {
  const stored = (await getSetting<Partial<Settings>>(ctx, "settings")) ?? {};
  const aiKey = (await getSetting<string>(ctx, "ai_api_key")) || env.TALLY_AI_API_KEY?.trim() || "";
  return {
    ...DEFAULTS, ...stored,
    ai: { ...DEFAULTS.ai, ...(stored.ai ?? {}), hasKey: !!aiKey },
    savingsGoal: stored.savingsGoal ?? {},
    netWorth: { ...DEFAULTS.netWorth, ...(stored.netWorth ?? {}) },
  };
}
export async function updateSettings(ctx: Ctx, patch: Partial<Omit<Settings, "ai" | "netWorth">> & { ai?: Partial<Omit<Settings["ai"], "hasKey">> & { apiKey?: string | null }; netWorth?: Partial<NetWorthSettings> }) {
  const current = (await getSetting<Partial<Settings>>(ctx, "settings")) ?? {};
  const { ai, netWorth, ...rest } = patch;
  const next: any = { ...current, ...rest };
  if (netWorth) {
    next.netWorth = { ...DEFAULTS.netWorth, ...(current.netWorth ?? {}), ...netWorth };
  }
  if (ai) {
    const { apiKey, ...aiRest } = ai;
    if (aiRest.baseUrl !== undefined) {
      try { const u = new URL(aiRest.baseUrl); if (u.protocol !== "https:" && u.hostname !== "localhost" && u.hostname !== "127.0.0.1") fail("invalid_args", "AI base URL must use https."); } catch (e) { if (e instanceof Error && e.name === "AppError") throw e; fail("invalid_args", "AI base URL is not a valid URL."); }
      aiRest.baseUrl = aiRest.baseUrl.replace(/\/+$/, "");
    }
    next.ai = { ...(current.ai ?? {}), ...aiRest };
    if (apiKey !== undefined) {
      if (apiKey === null || apiKey === "") await ctx.db.query("DELETE FROM tally_settings WHERE owner_id=$1 AND key='ai_api_key'", [ctx.owner]);
      else await setSetting(ctx, "ai_api_key", apiKey.trim());
    }
  }
  await setSetting(ctx, "settings", next);
  await audit(ctx, "settings.update", "settings", null, { ...rest, ...(netWorth ? { netWorth: next.netWorth } : {}), ai: ai ? { ...ai, apiKey: ai.apiKey === undefined ? undefined : ai.apiKey ? "set" : "removed" } : undefined });
  return getSettings(ctx);
}
const CORE_PROVIDER_BASE_URLS: Record<string, string> = {
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  openai: "https://api.openai.com/v1",
  deepseek: "https://api.deepseek.com",
  openrouter: "https://openrouter.ai/api/v1",
  groq: "https://api.groq.com/openai/v1",
  xai: "https://api.x.ai/v1",
};

async function fetchCoreAiPort(
  moduleId: string,
  env: Record<string, string | undefined>,
): Promise<{ enabled: boolean; provider: string; baseUrl: string; model: string; apiKey: string | null } | null> {
  const url = env.ALMANAC_CORE_AI_CONFIG_URL?.trim();
  const token = env.ALMANAC_INTERNAL_IPC_TOKEN?.trim();
  if (!url || !token) return null;
  try {
    const res = await fetch(`${url}?module=${encodeURIComponent(moduleId)}`, {
      headers: { "x-almanac-internal-token": token },
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; config?: any };
    return data.ok && data.config ? data.config : null;
  } catch {
    return null;
  }
}

export async function aiCredentials(ctx: Ctx, env = process.env) {
  const s = await getSettings(ctx, env);
  let key = (await getSetting<string>(ctx, "ai_api_key")) || env.TALLY_AI_API_KEY?.trim() || "";
  let baseUrl = (env.TALLY_AI_BASE_URL?.trim() || s.ai.baseUrl).replace(/\/+$/, "");
  let model = env.TALLY_AI_MODEL?.trim() || s.ai.model;
  let provider = s.ai.provider;

  if (!key) {
    const core = await fetchCoreAiPort("tally", env);
    if (core && core.enabled && core.apiKey) {
      key = core.apiKey;
      baseUrl = (core.baseUrl || CORE_PROVIDER_BASE_URLS[core.provider] || baseUrl).replace(/\/+$/, "");
      if (core.model) model = core.model;
      provider = core.provider === "deepseek" ? "deepseek" : "openai-compatible";
    }
  }
  return { apiKey: key, baseUrl, model, provider, shareNotes: s.ai.shareNotes };
}

// ---------- budgets ----------
export type BudgetLine = { categoryId: string; categoryName: string; limitMinor: number; spentMinor: number; month: string; inherited: boolean };
export async function setBudget(ctx: Ctx, currency: Currency, input: { month: string; categoryId: string; limitMinor: number | null }) {
  if (!/^(\*|\d{4}-(0[1-9]|1[0-2]))$/.test(input.month)) fail("invalid_args", "Month must be YYYY-MM or * for every month.");
  await requireCategory(ctx, input.categoryId, "expense");
  await audit(ctx, "budget.set", "budget", `${input.month}:${input.categoryId}`, { limitMinor: input.limitMinor });
  if (input.limitMinor === null || input.limitMinor <= 0) {
    await ctx.db.query("DELETE FROM tally_budgets WHERE owner_id=$1 AND currency=$2 AND month=$3 AND category_id=$4", [ctx.owner, currency, input.month, input.categoryId]);
    return { removed: true };
  }
  if (!Number.isSafeInteger(input.limitMinor)) fail("invalid_amount", "Budget limit must be a whole number of minor units.");
  await ctx.db.query("INSERT INTO tally_budgets(owner_id,currency,month,category_id,limit_minor) VALUES($1,$2,$3,$4,$5) ON CONFLICT(owner_id,currency,month,category_id) DO UPDATE SET limit_minor=excluded.limit_minor", [ctx.owner, currency, input.month, input.categoryId, input.limitMinor]);
  return { removed: false };
}
export async function budgetsForMonth(ctx: Ctx, currency: Currency, month: string): Promise<BudgetLine[]> {
  const r = await ctx.db.query(
    `WITH lim AS (
       SELECT DISTINCT ON (category_id) category_id, limit_minor, month FROM tally_budgets WHERE owner_id=$1 AND currency=$2 AND month IN ($3,'*') ORDER BY category_id, (month='*')
     ), spent AS (
       SELECT p.category_id, sum(CASE WHEN p.side='debit' THEN p.amount_minor ELSE -p.amount_minor END) AS spent
       FROM tally_journal_postings p JOIN tally_journal_events e ON e.owner_id=p.owner_id AND e.currency=p.currency AND e.id=p.event_id
       WHERE p.owner_id=$1 AND p.currency=$2 AND p.role='expense' AND to_char(e.effective_date,'YYYY-MM')=$3 GROUP BY 1)
     SELECT c.id, c.name, lim.limit_minor, lim.month AS lim_month, coalesce(spent.spent,0) AS spent FROM tally_categories c
     LEFT JOIN lim ON lim.category_id=c.id LEFT JOIN spent ON spent.category_id=c.id
     WHERE c.owner_id=$1 AND c.kind='expense' AND (lim.limit_minor IS NOT NULL OR coalesce(spent.spent,0)<>0) AND NOT c.archived ORDER BY lim.limit_minor IS NULL, c.sort, c.name`,
    [ctx.owner, currency, month],
  );
  return r.rows.map((row) => ({ categoryId: row.id, categoryName: row.name, limitMinor: num(row.limit_minor), spentMinor: num(row.spent), month, inherited: row.lim_month === "*" }));
}
