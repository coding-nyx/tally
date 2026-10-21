import pg from "pg";
import { readFileSync } from "node:fs";
import { AppError } from "./errors.ts";

// Dates come back as plain YYYY-MM-DD strings; bigints as strings (converted by num()).
pg.types.setTypeParser(1082, (value: string) => value);

export type Db = pg.PoolClient;
export type Ctx = { db: Db; owner: string; actor: string };

let pool: pg.Pool | undefined;
function connectionString(env = process.env) {
  const direct = env.TALLY_AGENT_DATABASE_URL?.trim();
  if (direct) return direct;
  const file = env.TALLY_AGENT_DATABASE_URL_FILE?.trim();
  if (file) return readFileSync(file, "utf8").trim();
  throw new AppError("storage_unconfigured", "PostgreSQL is not configured (TALLY_AGENT_DATABASE_URL).", 503);
}
export function getPool(env = process.env) {
  pool ??= new pg.Pool({ connectionString: connectionString(env), max: 8, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000 });
  return pool;
}
export function setPool(custom: pg.Pool) {
  pool = custom;
}
export async function withTx<T>(owner: string, actor: string, work: (ctx: Ctx) => Promise<T>, readOnly = false): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query(readOnly ? "BEGIN READ ONLY" : "BEGIN");
    await client.query("SET LOCAL statement_timeout = '30s'");
    const result = await work({ db: client, owner, actor });
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
export async function ping() {
  const r = await getPool().query("SELECT 1 AS ok");
  return r.rows[0]?.ok === 1;
}
export function num(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = typeof value === "string" ? Number(value) : (value as number);
  return Number.isFinite(n) ? n : 0;
}
export function nullableNum(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return num(value);
}
export async function audit(ctx: Ctx, action: string, entity: string, entityId: string | null, detail?: unknown) {
  await ctx.db.query("INSERT INTO tally_audit_log(owner_id,actor,action,entity,entity_id,detail) VALUES($1,$2,$3,$4,$5,$6)", [ctx.owner, ctx.actor, action, entity, entityId, detail === undefined ? null : JSON.stringify(detail)]);
}
