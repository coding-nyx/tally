// One-time, idempotent data migration from the v2 workspace document and Phase-B
// statement tables into the v3 tables. Safe to re-run; never deletes anything.
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
pg.types.setTypeParser(1082, (v) => v);

const connectionString = process.env.TALLY_AGENT_DATABASE_URL_FILE ? (await readFile(process.env.TALLY_AGENT_DATABASE_URL_FILE, "utf8")).trim() : process.env.TALLY_AGENT_DATABASE_URL;
if (!connectionString) { console.error("Set TALLY_AGENT_DATABASE_URL or _FILE"); process.exit(1); }
const pool = new pg.Pool({ connectionString, max: 1 });
const db = await pool.connect();
const NOISE = new Set(["upi","upiout","upiin","neft","nft","imps","rtgs","pos","atm","ach","nach","ecs","mb","ib","txn","ref","to","from","by","transfer","payment","dr","cr","debit","credit","ltd","pvt","limited","private","india","in","the","and","of"]);
function merchantTokens(text) {
  const raw = text.normalize("NFKC").toLowerCase().replace(/[\\/|,;:()[\]{}*#_-]+/g, " ");
  const out = [];
  for (const token of raw.split(/\s+/).flatMap((t) => t.split("@")[0].split(".")).map((t) => t.trim()).filter(Boolean)) {
    if (NOISE.has(token) || /^\d+$/.test(token) || /^[a-z]{1,2}$/.test(token) || /\d{6,}/.test(token)) continue;
    const alpha = token.replace(/\d+/g, "");
    if (alpha.length < 3) continue;
    out.push(alpha.slice(0, 32));
    if (out.length >= 4) break;
  }
  return out;
}
const normalize = (t) => t.normalize("NFKC").toLowerCase().replace(/[^a-z0-9@. ]+/g, " ").replace(/\s+/g, " ").trim();
function fingerprint(accountId, date, movementMinor, description, reference) {
  const key = reference && reference.replace(/\D/g, "").length >= 6 ? `ref:${reference.replace(/\s+/g, "").toLowerCase()}` : `desc:${merchantTokens(description).slice(0, 3).join(" ") || normalize(description).slice(0, 40)}`;
  return createHash("sha256").update(`${accountId}|${date}|${movementMinor}|${key}`).digest("hex");
}
const summary = { owners: 0, categories: 0, budgets: 0, cardBills: 0, investments: 0, imports: 0, rows: 0, legacyTransactions: 0, linkedEvents: 0 };
try {
  await db.query("BEGIN");
  const workspaces = await db.query("SELECT owner_id, document FROM tally_agent_workspaces");
  for (const { owner_id: owner, document } of workspaces.rows) {
    summary.owners += 1;
    const prefs = document.preferences ?? {};
    const settingsRow = await db.query("SELECT value FROM tally_settings WHERE owner_id=$1 AND key='settings'", [owner]);
    const settings = settingsRow.rows[0]?.value ?? {};
    const goals = settings.savingsGoal ?? {};
    for (const currency of ["INR", "USD"]) {
      const ledger = document.ledgers?.[currency];
      if (!ledger) continue;
      // categories (ids shared across currencies)
      let sort = 1000;
      for (const c of ledger.categories ?? []) {
        const r = await db.query("INSERT INTO tally_categories(owner_id,id,kind,name,archived,builtin,sort) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(owner_id,id) DO NOTHING", [owner, c.id, c.kind, c.name, !!c.archived, !!c.builtIn, sort++]).catch(() => ({ rowCount: 0 }));
        summary.categories += r.rowCount ?? 0;
      }
      // budgets + savings goal
      const months = Object.entries(ledger.data?.settingsByMonth ?? {}).sort();
      for (const [month, s] of months) {
        for (const [name, limit] of Object.entries(s.categoryBudgets ?? {})) {
          const cat = (ledger.categories ?? []).find((c) => c.kind === "expense" && c.name === name);
          if (!cat || !Number.isSafeInteger(limit) || limit <= 0) continue;
          const r = await db.query("INSERT INTO tally_budgets(owner_id,currency,month,category_id,limit_minor) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [owner, currency, month, cat.id, limit]);
          summary.budgets += r.rowCount ?? 0;
        }
      }
      const latest = months.at(-1)?.[1];
      if (latest && !goals[currency]) goals[currency] = { name: latest.goalName, targetMinor: latest.goalTargetCents };
      // legacy budget transactions → journal on an "Unassigned" cash account
      const legacy = ledger.data?.transactions ?? [];
      if (legacy.length) {
        const already = await db.query("SELECT count(*) AS n FROM tally_journal_events WHERE owner_id=$1 AND currency=$2 AND source='legacy'", [owner, currency]);
        if (Number(already.rows[0].n) === 0) {
          let acct = (await db.query("SELECT id FROM tally_financial_accounts WHERE owner_id=$1 AND currency=$2 AND document->>'name'='Unassigned (legacy)'", [owner, currency])).rows[0]?.id;
          if (!acct) { acct = randomUUID(); await db.query("INSERT INTO tally_financial_accounts(owner_id,currency,id,account_type,document) VALUES($1,$2,$3,'cash',$4)", [owner, currency, acct, JSON.stringify({ id: acct, currency, type: "cash", name: "Unassigned (legacy)", archived: false, createdAt: Date.now(), notes: "Entries migrated from the old budget dashboard. Move them to real accounts when known." })]); }
          for (const t of legacy) {
            const cat = (ledger.categories ?? []).find((c) => c.kind === t.kind && c.name === t.category);
            const id = randomUUID();
            const doc = { id, currency, kind: t.kind, date: t.date, note: t.note ?? "", createdAt: t.createdAt ?? Date.now(), actorId: "migration" };
            await db.query("INSERT INTO tally_journal_events(owner_id,currency,id,effective_date,event_kind,document,note,source) VALUES($1,$2,$3,$4,$5,$6,$7,'legacy')", [owner, currency, id, t.date, t.kind, JSON.stringify(doc), t.note ?? ""]);
            const role = t.kind;
            const catId = cat?.id ?? (t.kind === "expense" ? "expense:Uncategorised" : "income:Other");
            await db.query("INSERT INTO tally_journal_postings(owner_id,currency,event_id,ordinal,financial_account_id,role,category_id,side,amount_minor) VALUES($1,$2,$3,0,NULL,$4,$5,$6,$7)", [owner, currency, id, role, catId, t.kind === "expense" ? "debit" : "credit", t.amountCents]);
            await db.query("INSERT INTO tally_journal_postings(owner_id,currency,event_id,ordinal,financial_account_id,side,amount_minor) VALUES($1,$2,$3,1,$4,$5,$6)", [owner, currency, id, acct, t.kind === "expense" ? "credit" : "debit", t.amountCents]);
            summary.legacyTransactions += 1;
          }
        }
      }
      // investments (old book) → investment accounts + holdings + valuations
      const book = ledger.investments;
      if (book?.accounts?.length) {
        for (const a of book.accounts) {
          let acct = (await db.query("SELECT id FROM tally_financial_accounts WHERE owner_id=$1 AND currency=$2 AND document->>'name'=$3", [owner, currency, a.name])).rows[0]?.id;
          if (!acct) { acct = randomUUID(); await db.query("INSERT INTO tally_financial_accounts(owner_id,currency,id,account_type,document) VALUES($1,$2,$3,'investment',$4)", [owner, currency, acct, JSON.stringify({ id: acct, currency, type: "investment", name: a.name, institution: a.institution, archived: !!a.archived, createdAt: Date.now() })]); summary.investments += 1; }
          for (const h of (book.holdings ?? []).filter((h) => h.accountId === a.id)) {
            const exists = (await db.query("SELECT id FROM tally_holdings WHERE owner_id=$1 AND currency=$2 AND account_id=$3 AND name=$4", [owner, currency, acct, h.name])).rows[0]?.id;
            if (exists) continue;
            const hid = randomUUID();
            await db.query("INSERT INTO tally_holdings(owner_id,currency,id,account_id,type,name,identifier,archived) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", [owner, currency, hid, acct, ["mutual_fund","gold","stock","recurring_deposit"].includes(h.type) ? h.type : "other", h.name, h.identifier ?? null, !!h.archived]);
            for (const v of (book.valuations ?? []).filter((v) => v.holdingId === h.id)) await db.query("INSERT INTO tally_valuations(owner_id,currency,id,holding_id,date,units,cost_minor,value_minor,note) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)", [owner, currency, randomUUID(), hid, v.date, Number(v.quantity) || null, v.costMinor ?? 0, v.valueMinor ?? 0, v.note ?? ""]);
          }
        }
      }
    }
    await db.query("INSERT INTO tally_settings(owner_id,key,value) VALUES($1,'settings',$2) ON CONFLICT(owner_id,key) DO UPDATE SET value=excluded.value", [owner, JSON.stringify({ ...settings, defaultCurrency: settings.defaultCurrency ?? prefs.currency ?? "INR", savingsGoal: goals })]);
  }
  // card bills kept inside account documents → table
  const accounts = await db.query("SELECT owner_id, currency, id, document FROM tally_financial_accounts WHERE account_type='credit_card'");
  for (const a of accounts.rows) {
    for (const b of a.document.cardBills ?? []) {
      const r = await db.query("INSERT INTO tally_card_bills(owner_id,currency,id,account_id,statement_date,due_date,total_due_minor,minimum_due_minor) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING", [a.owner_id, a.currency, b.id ?? randomUUID(), a.id, b.statementDate, b.dueDate, b.totalDueMinor, b.minimumDueMinor ?? 0]);
      summary.cardBills += r.rowCount ?? 0;
    }
  }
  // Phase-B statements → imports (committed) + rows, linking fingerprints onto posted events
  const statements = await db.query("SELECT s.owner_id, s.currency, s.id, s.account_id, s.source_file_id, s.document FROM tally_statements s WHERE NOT EXISTS (SELECT 1 FROM tally_statements n WHERE n.owner_id=s.owner_id AND n.currency=s.currency AND n.previous_id=s.id)");
  for (const s of statements.rows) {
    const doc = s.document;
    const existing = await db.query("SELECT 1 FROM tally_imports WHERE owner_id=$1 AND currency=$2 AND id=$3", [s.owner_id, s.currency, s.id]);
    if (existing.rows.length) continue;
    const accountType = (await db.query("SELECT account_type FROM tally_financial_accounts WHERE owner_id=$1 AND currency=$2 AND id=$3", [s.owner_id, s.currency, s.account_id])).rows[0]?.account_type ?? "bank";
    await db.query("INSERT INTO tally_imports(owner_id,currency,id,account_id,file_id,kind,status,profile,headers,mapping,period_from,period_to,opening_minor,closing_minor,row_count,created_at,committed_at) VALUES($1,$2,$3,$4,$5,$6,'committed',$7,$8,NULL,$9,$10,$11,$12,$13,to_timestamp($14/1000.0),to_timestamp($14/1000.0))",
      [s.owner_id, s.currency, s.id, s.account_id, s.source_file_id, accountType === "credit_card" ? "card" : "bank", "Migrated from v2 statement", JSON.stringify(doc.table?.headers ?? []), doc.periodFrom ?? null, doc.periodTo ?? null, doc.openingMinor ?? null, doc.closingMinor ?? null, doc.table?.rows?.length ?? 0, doc.createdAt ?? Date.now()]);
    summary.imports += 1;
    const obs = await db.query("SELECT o.id, o.document, es.event_id, es.document AS decision FROM tally_statement_observations o LEFT JOIN tally_event_sources es ON es.owner_id=o.owner_id AND es.currency=o.currency AND es.observation_id=o.id WHERE o.owner_id=$1 AND o.currency=$2 AND o.statement_id=$3 ORDER BY (o.document->>'rowNumber')::int", [s.owner_id, s.currency, s.id]);
    for (const o of obs.rows) {
      const d = o.document;
      const fp = d.date && d.movementMinor !== undefined ? fingerprint(s.account_id, d.date, d.movementMinor, d.description ?? "", d.providerReference ?? null) : null;
      const status = o.event_id ? "posted" : o.decision?.disposition === "excluded" ? "excluded" : d.error ? "error" : "excluded";
      await db.query("INSERT INTO tally_import_rows(owner_id,currency,id,import_id,row_number,raw,date,movement_minor,description,reference,fingerprint,status,error,event_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT DO NOTHING",
        [s.owner_id, s.currency, o.id, s.id, d.rowNumber ?? 0, JSON.stringify(d.values ?? []), d.date ?? null, d.movementMinor ?? null, (d.description ?? "").slice(0, 500), d.providerReference ?? null, fp, status, d.error ?? null, o.event_id ?? null]);
      summary.rows += 1;
      if (o.event_id && fp) {
        const r = await db.query("UPDATE tally_journal_events SET source_fingerprint=coalesce(source_fingerprint,$4), import_row_id=coalesce(import_row_id,$5), source=CASE WHEN source='manual' THEN 'import' ELSE source END WHERE owner_id=$1 AND currency=$2 AND id=$3", [s.owner_id, s.currency, o.event_id, fp, o.id]);
        summary.linkedEvents += r.rowCount ?? 0;
      }
    }
  }
  // journal metadata backfill
  await db.query("UPDATE tally_journal_events SET note=coalesce(document->>'note','') WHERE note IS NULL OR (note='' AND coalesce(document->>'note','')<>'')");
  await db.query("COMMIT");
  console.log("Core data migration complete:", JSON.stringify(summary));
} catch (error) {
  await db.query("ROLLBACK").catch(() => undefined);
  console.error("Core data migration failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  db.release();
  await pool.end();
}
