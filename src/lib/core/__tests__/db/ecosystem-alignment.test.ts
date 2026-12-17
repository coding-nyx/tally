import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { todayISO } from "../../dates.ts";

const testUrl = process.env.TEST_DATABASE_URL?.trim();
if (!testUrl) throw new Error("TEST_DATABASE_URL is required for database tests.");
const parsed = new URL(testUrl);
if (!new Set(["127.0.0.1", "localhost", "::1"]).has(parsed.hostname)) {
  throw new Error("Database tests only run against a loopback PostgreSQL URL.");
}

const guard = new pg.Client({ connectionString: testUrl });
await guard.connect();
try {
  const identity = await guard.query(
    "SELECT current_database() AS database, current_user AS role, to_regclass('public.tally_disposable_test_marker') AS marker_table",
  );
  const row = identity.rows[0];
  if (row.database !== "tally_test" || row.role !== "tally_test") {
    throw new Error("Refusing database tests: expected the exact tally_test database and role.");
  }
  if (!row.marker_table) {
    throw new Error("Refusing database tests: independently provision public.tally_disposable_test_marker first.");
  }
  const marker = await guard.query(
    "SELECT 1 FROM public.tally_disposable_test_marker WHERE marker=$1",
    ["TALLY_AGENT_TEST_ONLY"],
  );
  if (marker.rowCount !== 1) {
    throw new Error("Refusing database tests: disposable-test marker is missing.");
  }
} finally {
  await guard.end();
}

process.env.TALLY_AGENT_DATABASE_URL = testUrl;
const { runOp } = await import("../../ops.ts");
const { getPool } = await import("../../db.server.ts");
const { syncPull } = await import("../../sync.server.ts");

test("tally sync_seq triggers and external links work cleanly alongside double-entry triggers", async () => {
  const owner = `eco-align-${randomUUID()}`;
  const call = <T = any>(name: string, args: Record<string, unknown> = {}) =>
    runOp(name, { currency: "INR", ...args }, { owner, actor: "test" }) as Promise<T>;

  const curMonth = todayISO().slice(0, 7);
  const openDate = `${curMonth}-01`;

  const bank = await call<any>("create_account", {
    type: "bank",
    name: "HDFC Checking",
    openingBalanceMinor: 100_000,
    openingDate: openDate,
  });

  const externalSapphireId = randomUUID();
  const link = await call<any>("upsert_external_link", {
    sourceType: "account",
    sourceId: bank.id,
    app: "sapphire",
    entityType: "project",
    externalId: externalSapphireId,
    relation: "funds_project",
    label: "Sapphire Cloud Hosting",
    urlPath: `/notes/projects/${externalSapphireId}`,
  });
  assert.equal(link.relation, "funds_project");
  assert.ok(link.syncSeq > 0);

  const listed = await call<any>("list_external_links", {
    sourceType: "account",
    sourceId: bank.id,
  });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].externalId, externalSapphireId);

  const pool = getPool();
  const client = await pool.connect();
  try {
    const pull1 = await syncPull({ db: client, owner, actor: "test" }, { cursor: 0, limit: 200, currency: "INR" });
    assert.equal(pull1.ok, true);
    assert.ok(pull1.cursor > 0);
    assert.ok(pull1.accounts.some((a: any) => a.id === bank.id));
    assert.ok(pull1.externalLinks.some((l: any) => l.id === link.id));

    await call("delete_external_link", { id: link.id });
    const afterDeleteList = await call<any>("list_external_links", { sourceType: "account", sourceId: bank.id });
    assert.equal(afterDeleteList.length, 0);

    const pull2 = await syncPull({ db: client, owner, actor: "test" }, { cursor: pull1.cursor - 1, limit: 200, currency: "INR" });
    const deletedLink = pull2.externalLinks.find((l: any) => l.id === link.id);
    assert.ok(deletedLink);
    assert.ok(deletedLink.deletedAt !== null);
  } finally {
    client.release();
  }
});
