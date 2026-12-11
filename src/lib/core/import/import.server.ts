import { createHash, randomUUID } from "node:crypto";
import type { Ctx } from "../db.server.ts";
import { audit, num, nullableNum } from "../db.server.ts";
import { fail, notFound } from "../errors.ts";
import type { Currency } from "../money.ts";
import { isISODate, todayISO } from "../dates.ts";
import { tableFromText, type RawTable } from "./csv.ts";
import { detectProfile, suggestMapping, type Mapping } from "./detect.ts";
import { buildRows, fingerprint, inferPeriod, type DraftRow } from "./rows.ts";
import { tableFromPdfRuns, type PdfTextRun } from "./pdf.ts";
import { accountDocs, requireAccount, createTransaction, isLiability, loadEvents, type AccountDoc, type NewTransaction } from "../ledger.server.ts";
import { buildCategoriser, learnFromDecision, requireCategory, type Categoriser } from "../categories.server.ts";
import { recordCardBill } from "../cards.server.ts";
import { tokenSimilarity, merchantKey, titleCase } from "../text.ts";
import { OTHER_INCOME, REFUND_INCOME, UNCATEGORISED_EXPENSE } from "../defaults.ts";

const UNRESOLVED_LOAN_PREFIX = "Loan allocation unresolved:";
const unresolvedLoanError = (message: string) => `${UNRESOLVED_LOAN_PREFIX} ${message}`;

export type ImportRow = {
  id: string; rowNumber: number; raw: string[]; date: string | null; movementMinor: number | null; description: string; reference: string | null; balanceMinor: number | null;
  fingerprint: string | null; status: "new" | "duplicate" | "matched" | "excluded" | "posted" | "error"; error: string | null; reviewReason: string | null;
  kind: string | null; categoryId: string | null; payeeName: string | null; counterAccountId: string | null; matchEventId: string | null; matchConfidence: number | null; eventId: string | null;
};
export type ImportView = {
  id: string; accountId: string; accountName: string; accountType: string; kind: string; status: string; profile: string | null; headers: string[]; mapping: Mapping | null;
  periodFrom: string | null; periodTo: string | null; openingMinor: number | null; closingMinor: number | null; bill: { statementDate: string; dueDate: string; totalDueMinor: number; minimumDueMinor: number } | null;
  warnings: string[]; rowCount: number; createdAt: string; committedAt: string | null; fileId: string | null; fileName: string | null;
  summary: { new: number; duplicate: number; matched: number; excluded: number; posted: number; error: number; inMinor: number; outMinor: number };
  reconciliation: { closingMinor: number | null; computedMinor: number | null; differenceMinor: number | null; basis: string } | null;
};
const rowToView = (r: any): ImportRow => ({ id: r.id, rowNumber: r.row_number, raw: r.raw ?? [], date: r.date ? String(r.date).slice(0, 10) : null, movementMinor: nullableNum(r.movement_minor), description: r.description, reference: r.reference, balanceMinor: nullableNum(r.balance_minor), fingerprint: r.fingerprint, status: r.status, error: r.error, reviewReason: r.review_reason ?? null, kind: r.kind, categoryId: r.category_id, payeeName: r.payee_name, counterAccountId: r.counter_account_id, matchEventId: r.match_event_id, matchConfidence: r.match_confidence, eventId: r.event_id });

// ---------- files ----------
export async function storeFile(ctx: Ctx, currency: Currency, name: string, mime: string, bytes: Buffer) {
  if (!bytes.length || bytes.length > 10 * 1024 * 1024) fail("invalid_file", "Files must be between 1 byte and 10 MB.");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const existing = await ctx.db.query("SELECT id FROM tally_source_files WHERE owner_id=$1 AND currency=$2 AND sha256=$3", [ctx.owner, currency, sha256]);
  if (existing.rows[0]) return { id: existing.rows[0].id as string, sha256, existing: true };
  const id = randomUUID();
  const safeMime = ["text/csv", "application/pdf", "application/json", "text/plain"].includes(mime) ? mime : "text/plain";
  await ctx.db.query("INSERT INTO tally_source_files(owner_id,currency,id,sha256,mime,name,bytes,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", [ctx.owner, currency, id, sha256, safeMime, name.slice(0, 200), bytes, Date.now()]);
  return { id, sha256, existing: false };
}
export async function getFile(ctx: Ctx, currency: Currency, id: string) {
  const r = await ctx.db.query("SELECT id, name, mime, bytes FROM tally_source_files WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  if (!r.rows[0]) notFound("File");
  return { id: r.rows[0].id as string, name: r.rows[0].name as string, mime: r.rows[0].mime as string, bytes: r.rows[0].bytes as Buffer };
}
async function extractPdf(bytes: Buffer): Promise<{ headers: string[]; rows: string[][]; warnings: string[] }> {
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") fail("invalid_pdf", "This is not a PDF file.");
  await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: Uint8Array.from(bytes), useSystemFonts: false });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 100) fail("unsupported_pdf", "PDFs with more than 100 pages are unsupported. Split the statement first.");
    const runs: PdfTextRun[] = [];
    for (let n = 1; n <= pdf.numPages; n += 1) {
      const page = await pdf.getPage(n);
      const text = await page.getTextContent();
      for (const item of text.items) if ("str" in item && item.str.trim()) runs.push({ page: n, x: item.transform[4], y: item.transform[5], width: item.width, text: item.str });
      page.cleanup();
      if (runs.length > 200_000) fail("unsupported_pdf", "This PDF has too much text. Split it first.");
    }
    if (!runs.length) fail("unsupported_pdf", "No selectable text found. Scanned statements are not supported; use the bank's CSV export.");
    return tableFromPdfRuns(runs);
  } catch (error) {
    if (error instanceof Error && error.name === "AppError") throw error;
    const message = error instanceof Error ? error.message : "";
    if (/password/i.test(message) || (error instanceof Error && error.name === "PasswordException")) fail("unsupported_pdf", "This PDF is password protected. Save an unlocked copy and try again.");
    if (/Could not recognise/.test(message)) fail("unsupported_pdf", message);
    fail("unsupported_pdf", "The PDF could not be read. Use the bank's CSV export or paste the rows as text.");
  } finally {
    await task.destroy();
  }
}
export async function parseFile(ctx: Ctx, currency: Currency, fileId: string): Promise<RawTable & { warnings: string[] }> {
  const file = await getFile(ctx, currency, fileId);
  if (file.mime === "application/pdf") {
    const t = await extractPdf(file.bytes);
    return { headers: t.headers, rows: t.rows, delimiter: "pdf", headerRow: 0, preamble: [], footer: [], warnings: t.warnings };
  }
  const table = tableFromText(file.bytes.toString("utf8"));
  return { ...table, warnings: [] };
}

// ---------- imports ----------
export type NewImport = { accountId: string; fileId?: string; text?: string; fileName?: string; mapping?: Mapping; periodFrom?: string; periodTo?: string; openingMinor?: number | null; closingMinor?: number | null; bill?: ImportView["bill"] };
export async function createImport(ctx: Ctx, currency: Currency, input: NewImport): Promise<ImportView> {
  const account = await requireAccount(ctx, currency, input.accountId);
  let fileId = input.fileId ?? null;
  if (!fileId) {
    if (!input.text?.trim()) fail("invalid_args", "Upload a file or paste statement text.");
    fileId = (await storeFile(ctx, currency, input.fileName ?? "pasted.csv", "text/csv", Buffer.from(input.text, "utf8"))).id;
  }
  const table = await parseFile(ctx, currency, fileId);
  const profile = detectProfile(table.headers);
  const mapping = input.mapping ?? suggestMapping(table.headers, table.rows, account.type);
  const id = randomUUID();
  const kind = account.type === "credit_card" ? "card" : account.type === "loan" ? "loan" : account.type === "investment" ? "investment" : "bank";
  await ctx.db.query(
    `INSERT INTO tally_imports(owner_id,currency,id,account_id,file_id,kind,profile,headers,mapping,warnings,row_count) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [ctx.owner, currency, id, account.id, fileId, kind, profile?.label ?? null, JSON.stringify(table.headers), mapping ? JSON.stringify(mapping) : null, JSON.stringify([...table.warnings, ...(mapping ? [] : ["Columns could not be detected automatically. Choose the date and amount columns."])]), table.rows.length],
  );
  await ctx.db.query("INSERT INTO tally_settings(owner_id,key,value) VALUES($1,$2,$3) ON CONFLICT(owner_id,key) DO UPDATE SET value=excluded.value", [ctx.owner, `import_table:${id}`, JSON.stringify({ headers: table.headers, rows: table.rows })]);
  await audit(ctx, "import.create", "import", id, { accountId: account.id, rows: table.rows.length, profile: profile?.id ?? null });
  if (mapping) await rebuildRows(ctx, currency, id, { periodFrom: input.periodFrom, periodTo: input.periodTo, openingMinor: input.openingMinor, closingMinor: input.closingMinor, bill: input.bill });
  return getImport(ctx, currency, id);
}
async function importRow(ctx: Ctx, currency: Currency, id: string) {
  const r = await ctx.db.query("SELECT i.*, f.name AS file_name FROM tally_imports i LEFT JOIN tally_source_files f ON f.owner_id=i.owner_id AND f.currency=i.currency AND f.id=i.file_id WHERE i.owner_id=$1 AND i.currency=$2 AND i.id=$3", [ctx.owner, currency, id]);
  return r.rows[0] ?? notFound("Import");
}
async function storedTable(ctx: Ctx, id: string): Promise<{ headers: string[]; rows: string[][] }> {
  const r = await ctx.db.query("SELECT value FROM tally_settings WHERE owner_id=$1 AND key=$2", [ctx.owner, `import_table:${id}`]);
  return r.rows[0]?.value ?? { headers: [], rows: [] };
}
export async function previewTable(ctx: Ctx, currency: Currency, id: string, limit = 15) {
  await importRow(ctx, currency, id);
  const t = await storedTable(ctx, id);
  if (!t.headers.length) fail("not_available", "The raw table for this import was not retained (imports migrated from v2 keep only their rows).", 404);
  return { headers: t.headers, rows: t.rows.slice(0, limit), total: t.rows.length };
}
/** Re-parses rows from the stored table with the current mapping and recomputes duplicate/match/category suggestions. */
async function rebuildRows(ctx: Ctx, currency: Currency, id: string, overrides: { periodFrom?: string; periodTo?: string; openingMinor?: number | null; closingMinor?: number | null; bill?: ImportView["bill"] } = {}) {
  const imp = await importRow(ctx, currency, id);
  if (imp.status !== "draft") fail("import_locked", "This import is already committed.", 409);
  const mapping: Mapping | null = imp.mapping;
  if (!mapping) return;
  const account = await requireAccount(ctx, currency, imp.account_id, undefined, true);
  const table = await storedTable(ctx, id);
  const drafts = buildRows(table, mapping, isLiability(account.type));
  const period = inferPeriod(drafts);
  const periodFrom = overrides.periodFrom ?? imp.period_from?.toString().slice(0, 10) ?? period.periodFrom;
  const periodTo = overrides.periodTo ?? imp.period_to?.toString().slice(0, 10) ?? period.periodTo;
  const openingMinor = overrides.openingMinor !== undefined ? overrides.openingMinor : (nullableNum(imp.opening_minor) ?? period.openingMinor);
  const closingMinor = overrides.closingMinor !== undefined ? overrides.closingMinor : (nullableNum(imp.closing_minor) ?? period.closingMinor);
  const bill = overrides.bill !== undefined ? overrides.bill : imp.bill;
  await ctx.db.query("DELETE FROM tally_import_rows WHERE owner_id=$1 AND currency=$2 AND import_id=$3", [ctx.owner, currency, id]);
  const categorise = await buildCategoriser(ctx, currency);
  const accounts = await accountDocs(ctx, currency, false);
  const analysed = await analyseRows(ctx, currency, account, drafts, categorise, accounts);
  for (const row of analysed) {
    await ctx.db.query(
      `INSERT INTO tally_import_rows(owner_id,currency,id,import_id,row_number,raw,date,movement_minor,description,reference,balance_minor,fingerprint,status,error,review_reason,kind,category_id,payee_name,counter_account_id,match_event_id,match_confidence)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
      [ctx.owner, currency, randomUUID(), id, row.rowNumber, JSON.stringify(row.raw), row.date, row.movementMinor, row.description.slice(0, 500), row.reference, row.balanceMinor, row.fingerprint, row.status, row.error, row.reviewReason, row.kind, row.categoryId, row.payeeName, row.counterAccountId, row.matchEventId, row.matchConfidence],
    );
  }
  await ctx.db.query("UPDATE tally_imports SET period_from=$4, period_to=$5, opening_minor=$6, closing_minor=$7, bill=$8, row_count=$9 WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id, periodFrom, periodTo, openingMinor, closingMinor, bill ? JSON.stringify(bill) : null, drafts.length]);
}
type Analysed = DraftRow & { fingerprint: string | null; status: ImportRow["status"]; reviewReason: string | null; kind: string | null; categoryId: string | null; payeeName: string | null; counterAccountId: string | null; matchEventId: string | null; matchConfidence: number | null };
async function analyseRows(ctx: Ctx, currency: Currency, account: AccountDoc, drafts: DraftRow[], categorise: Categoriser, accounts: AccountDoc[]): Promise<Analysed[]> {
  const liability = isLiability(account.type);
  const dated = drafts.filter((d) => d.date && d.movementMinor !== null && !d.error);
  const from = dated.length ? dated.map((d) => d.date!).sort()[0] : null;
  const to = dated.length ? dated.map((d) => d.date!).sort().at(-1)! : null;
  // Existing movements on this account around the period, with their fingerprint link state.
  const existing = from && to
    ? await ctx.db.query(
        `SELECT e.id, e.effective_date::text AS date, e.note, e.event_kind AS kind, e.source_fingerprint, py.name AS payee,
           sum(CASE WHEN p.side='debit' THEN p.amount_minor ELSE -p.amount_minor END) AS net,
           (SELECT array_agg(DISTINCT q.financial_account_id::text) FROM tally_journal_postings q WHERE q.owner_id=$1 AND q.currency=$2 AND q.event_id=e.id AND q.financial_account_id IS NOT NULL AND q.financial_account_id<>$3) AS others
         FROM tally_journal_events e JOIN tally_journal_postings p ON p.owner_id=e.owner_id AND p.currency=e.currency AND p.event_id=e.id AND p.financial_account_id=$3
         LEFT JOIN tally_payees py ON py.owner_id=e.owner_id AND py.currency=e.currency AND py.id=e.payee_id
         WHERE e.owner_id=$1 AND e.currency=$2 AND e.event_kind<>'reversal' AND e.effective_date BETWEEN $4::date AND $5::date
           AND NOT EXISTS (SELECT 1 FROM tally_journal_events r WHERE r.owner_id=e.owner_id AND r.currency=e.currency AND r.related_event_id=e.id AND r.event_kind='reversal')
         GROUP BY e.id, e.effective_date, e.note, e.event_kind, e.source_fingerprint, py.name`,
        [ctx.owner, currency, account.id, from, to],
      )
    : { rows: [] as any[] };
  const candidates = existing.rows.map((r) => ({ id: r.id as string, date: r.date as string, note: (r.note ?? "") as string, kind: r.kind as string, fingerprint: r.source_fingerprint as string | null, payee: r.payee as string | null, effect: (liability ? -1 : 1) * num(r.net), others: (r.others ?? []) as string[] }));
  const excludedBefore = new Set<string>((await ctx.db.query("SELECT r.fingerprint FROM tally_import_rows r JOIN tally_imports i ON i.owner_id=r.owner_id AND i.currency=r.currency AND i.id=r.import_id WHERE r.owner_id=$1 AND r.currency=$2 AND i.account_id=$3 AND i.status='committed' AND r.status='excluded' AND r.fingerprint IS NOT NULL", [ctx.owner, currency, account.id])).rows.map((x) => x.fingerprint as string));
  const byFingerprint = new Map<string, typeof candidates>();
  for (const c of candidates) if (c.fingerprint) byFingerprint.set(c.fingerprint, [...(byFingerprint.get(c.fingerprint) ?? []), c]);
  const claimed = new Set<string>();
  const cards = accounts.filter((a) => a.type === "credit_card");
  const loans = accounts.filter((a) => a.type === "loan");
  const banks = accounts.filter((a) => a.type === "bank");
  const seenInFile = new Map<string, number>();
  return drafts.map((d) => {
    const base: Analysed = { ...d, fingerprint: null, status: d.error ? "error" : "new", reviewReason: account.type === "loan" ? "loan_payment" : null, kind: null, categoryId: null, payeeName: null, counterAccountId: null, matchEventId: null, matchConfidence: null };
    if (d.error || !d.date || d.movementMinor === null) return base;
    const fp = fingerprint(account.id, d.date, d.movementMinor, d.description, d.reference);
    base.fingerprint = fp;
    const repeat = seenInFile.get(fp) ?? 0;
    seenInFile.set(fp, repeat + 1);
    const direction = (liability ? -d.movementMinor : d.movementMinor) > 0 ? "in" : "out";
    const s = account.type === "loan" ? { categoryId: null, payeeName: null, transferAccountId: null, confidence: 0 } : categorise(d.description, direction, account.id);
    const payee = s.payeeName ?? (merchantKey(d.description) ? titleCase(merchantKey(d.description)!) : null);
    let kind: string | null = null;
    let categoryId = s.categoryId;
    let counter = s.transferAccountId;
    const text = d.description.toLowerCase();
    if (account.type !== "loan") {
      if (counter && accounts.some((a) => a.id === counter)) {
        const targetType = accounts.find((a) => a.id === counter)!.type;
        kind = targetType === "credit_card" ? "card_payment" : targetType === "loan" ? "loan_payment" : "transfer";
      } else if (liability) {
        if (direction === "in") {
          const looksLikePayment = /payment|received|thank ?you|bbps|neft|imps|upi|autopay|cred|auto ?debit|billdesk|paid/.test(text) && !/refund|reversal|cashback|credit adj/.test(text);
          if (looksLikePayment && banks.length) { kind = "card_payment"; counter = banks[0].id; } else { kind = "refund"; categoryId = categoryId?.startsWith("expense") ? categoryId : UNCATEGORISED_EXPENSE; }
        } else kind = "expense";
      } else if (direction === "out") {
        const cardHit = cards.find((c) => c.name && text.includes(c.name.toLowerCase().split(" ")[0]) && /card|cc|credit|payment|bill/.test(text)) ?? (cards.length === 1 && /credit ?card|cc payment|card payment|cred club|cred\b|billdesk/.test(text) ? cards[0] : undefined);
        const explicitLoanTerm = /\bemi\b|\bloan\b|loan\s*(emi|repayment|installment|instalment|recovery|debit)/.test(text);
        const loanHit = !cardHit
          ? (loans.find((l) => {
              const name = l.name.trim().toLowerCase();
              if (!name) return false;
              if (text.includes(name) && /emi|loan|nach|ecs/.test(text)) return true;
              const firstWord = name.split(/\s+/)[0];
              return firstWord.length >= 3 && text.includes(firstWord) && explicitLoanTerm;
            }) ?? (loans.length === 1 && /\bemi\b|loan emi|loan repayment/.test(text) ? loans[0] : undefined))
          : undefined;
        if (cardHit) { kind = "card_payment"; counter = cardHit.id; }
        else if (loanHit) { kind = "loan_payment"; counter = loanHit.id; }
        else kind = "expense";
      } else {
        kind = "income";
        if (/refund|reversal|cashback|chargeback/.test(text)) categoryId = categoryId?.startsWith("income") ? categoryId : REFUND_INCOME;
      }
      if (kind === "expense" && !categoryId) categoryId = UNCATEGORISED_EXPENSE;
      if (kind === "income" && !categoryId) categoryId = OTHER_INCOME;
      if (kind === "card_payment" || kind === "transfer" || kind === "loan_payment") categoryId = null;
    }
    const isLoanRow = account.type === "loan" || kind === "loan_payment";
    const reviewReason = isLoanRow ? "loan_payment" : null;
    if (excludedBefore.has(fp) && repeat === 0) return { ...base, status: "excluded", reviewReason, kind, counterAccountId: counter };
    const exact = (byFingerprint.get(fp) ?? []).find((c) => !claimed.has(c.id));
    if (exact) {
      claimed.add(exact.id);
      return { ...base, status: "duplicate", reviewReason: reviewReason ?? (exact.kind === "loan_payment" ? "loan_payment" : null), matchEventId: exact.id, matchConfidence: 100 };
    }
    // Exact-date match: same account, exact date, same signed movement, not linked elsewhere.
    let best: { c: (typeof candidates)[number]; score: number } | null = null;
    for (const c of candidates) {
      if (claimed.has(c.id) || c.fingerprint || c.effect !== d.movementMinor || c.date !== d.date) continue;
      if (isLoanRow && c.kind !== "loan_payment") continue;
      const sim = Math.max(tokenSimilarity(c.note, d.description), c.payee ? tokenSimilarity(c.payee, d.description) : 0);
      const score = 85 + Math.round(sim * 20);
      if (!best || score > best.score) best = { c, score };
    }
    if (best) {
      claimed.add(best.c.id);
      return {
        ...base,
        status: "matched",
        reviewReason: reviewReason ?? (best.c.kind === "loan_payment" ? "loan_payment" : null),
        matchEventId: best.c.id,
        matchConfidence: Math.min(99, best.score),
        kind: best.c.kind,
        counterAccountId: best.c.others[0] ?? counter ?? null,
      };
    }
    if (account.type === "loan") {
      return { ...base, status: "error", reviewReason: "loan_payment", error: unresolvedLoanError("record the actual principal/interest allocation manually and match this row, or exclude it.") };
    }
    if (kind === "loan_payment") {
      return { ...base, status: "error", reviewReason: "loan_payment", error: unresolvedLoanError("record the actual payment manually and match this row, or exclude it."), kind, categoryId, payeeName: payee, counterAccountId: counter, matchConfidence: s.confidence || null };
    }
    return { ...base, status: "new", reviewReason: null, kind, categoryId, payeeName: payee, counterAccountId: counter, matchConfidence: s.confidence || null };
  });
}
export async function getImport(ctx: Ctx, currency: Currency, id: string): Promise<ImportView> {
  const imp = await importRow(ctx, currency, id);
  const account = await requireAccount(ctx, currency, imp.account_id, undefined, true);
  const s = await ctx.db.query(
    `SELECT status, count(*) AS n, coalesce(sum(CASE WHEN movement_minor>0 THEN movement_minor ELSE 0 END),0) AS inflow, coalesce(sum(CASE WHEN movement_minor<0 THEN -movement_minor ELSE 0 END),0) AS outflow FROM tally_import_rows WHERE owner_id=$1 AND currency=$2 AND import_id=$3 GROUP BY status`,
    [ctx.owner, currency, id],
  );
  const summary = { new: 0, duplicate: 0, matched: 0, excluded: 0, posted: 0, error: 0, inMinor: 0, outMinor: 0 };
  for (const r of s.rows) { (summary as any)[r.status] = num(r.n); if (["new", "matched", "posted", "duplicate"].includes(r.status)) { summary.inMinor += num(r.inflow); summary.outMinor += num(r.outflow); } }
  let reconciliation: ImportView["reconciliation"] = null;
  const closing = nullableNum(imp.closing_minor);
  if (closing !== null && imp.period_to) {
    const bal = await ctx.db.query(
      `SELECT coalesce(sum(CASE WHEN p.side='debit' THEN p.amount_minor ELSE -p.amount_minor END),0) AS net FROM tally_journal_postings p JOIN tally_journal_events e ON e.owner_id=p.owner_id AND e.currency=p.currency AND e.id=p.event_id WHERE p.owner_id=$1 AND p.currency=$2 AND p.financial_account_id=$3 AND e.effective_date<=$4`,
      [ctx.owner, currency, imp.account_id, imp.period_to],
    );
    const computed = (isLiability(account.type) ? -1 : 1) * num(bal.rows[0].net);
    const pendingSql = await ctx.db.query("SELECT coalesce(sum(movement_minor),0) AS m FROM tally_import_rows WHERE owner_id=$1 AND currency=$2 AND import_id=$3 AND status='new'", [ctx.owner, currency, id]);
    const projected = computed + (imp.status === "draft" ? num(pendingSql.rows[0].m) : 0);
    reconciliation = { closingMinor: closing, computedMinor: projected, differenceMinor: closing - projected, basis: imp.status === "draft" ? "Recorded balance plus rows marked new" : "Recorded balance at period end" };
  }
  return {
    id: imp.id, accountId: imp.account_id, accountName: account.name, accountType: account.type, kind: imp.kind, status: imp.status, profile: imp.profile, headers: imp.headers ?? [], mapping: imp.mapping,
    periodFrom: imp.period_from ? String(imp.period_from).slice(0, 10) : null, periodTo: imp.period_to ? String(imp.period_to).slice(0, 10) : null,
    openingMinor: nullableNum(imp.opening_minor), closingMinor: closing, bill: imp.bill, warnings: imp.warnings ?? [], rowCount: imp.row_count,
    createdAt: new Date(imp.created_at).toISOString(), committedAt: imp.committed_at ? new Date(imp.committed_at).toISOString() : null, fileId: imp.file_id, fileName: imp.file_name,
    summary, reconciliation,
  };
}
export async function listImports(ctx: Ctx, currency: Currency, opts: { status?: string; accountId?: string; limit?: number } = {}) {
  const r = await ctx.db.query(`SELECT id FROM tally_imports WHERE owner_id=$1 AND currency=$2 ${opts.status ? "AND status=$3" : "AND $3::text IS NULL"} ${opts.accountId ? "AND account_id=$4" : "AND $4::uuid IS NULL"} ORDER BY created_at DESC LIMIT $5`, [ctx.owner, currency, opts.status ?? null, opts.accountId ?? null, opts.limit ?? 30]);
  const out: ImportView[] = [];
  for (const row of r.rows) out.push(await getImport(ctx, currency, row.id));
  return out;
}
export async function listImportRows(ctx: Ctx, currency: Currency, id: string, opts: { status?: string; limit?: number; offset?: number } = {}) {
  const imp = await importRow(ctx, currency, id);
  const importAccount = await requireAccount(ctx, currency, imp.account_id, undefined, true);
  const liability = isLiability(importAccount.type);
  const r = await ctx.db.query(`SELECT * FROM tally_import_rows WHERE owner_id=$1 AND currency=$2 AND import_id=$3 ${opts.status ? "AND status=$4" : "AND $4::text IS NULL"} ORDER BY date NULLS LAST, row_number LIMIT $5 OFFSET $6`, [ctx.owner, currency, id, opts.status ?? null, Math.min(opts.limit ?? 500, 2000), opts.offset ?? 0]);
  const rows = r.rows.map(rowToView);
  const candidateMap: Record<string, string[]> = {};
  const allEventIds = new Set<string>(rows.map((x) => x.matchEventId).filter((x): x is string => !!x));
  if (imp.status === "draft") {
    const dated = rows.filter((x) => x.date && x.movementMinor !== null);
    if (dated.length) {
      const dates = dated.map((x) => x.date!).sort();
      const claimedRows = await ctx.db.query(
        "SELECT id, match_event_id FROM tally_import_rows WHERE owner_id=$1 AND currency=$2 AND import_id=$3 AND status='matched' AND match_event_id IS NOT NULL",
        [ctx.owner, currency, id],
      );
      const claimedByRow = new Map<string, string>(claimedRows.rows.map((x) => [x.match_event_id as string, x.id as string]));
      const candRes = await ctx.db.query(
        `SELECT e.id, e.effective_date::text AS date, e.event_kind AS kind, e.source_fingerprint, e.import_row_id,
           sum(CASE WHEN p.side='debit' THEN p.amount_minor ELSE -p.amount_minor END) AS net
         FROM tally_journal_events e
         JOIN tally_journal_postings p ON p.owner_id=e.owner_id AND p.currency=e.currency AND p.event_id=e.id AND p.financial_account_id=$3
         WHERE e.owner_id=$1 AND e.currency=$2 AND e.event_kind<>'reversal' AND e.effective_date BETWEEN $4::date AND $5::date
           AND NOT EXISTS (SELECT 1 FROM tally_journal_events r WHERE r.owner_id=e.owner_id AND r.currency=e.currency AND r.related_event_id=e.id AND r.event_kind='reversal')
         GROUP BY e.id, e.effective_date, e.event_kind, e.source_fingerprint, e.import_row_id`,
        [ctx.owner, currency, imp.account_id, dates[0], dates.at(-1)!],
      );
      const candidates = candRes.rows.map((c) => ({
        id: c.id as string,
        date: c.date as string,
        kind: c.kind as string,
        linked: Boolean(c.source_fingerprint || c.import_row_id),
        effect: (liability ? -1 : 1) * num(c.net),
      }));
      for (const row of dated) {
        const loanOnly = importAccount.type === "loan" || row.reviewReason === "loan_payment" || row.kind === "loan_payment";
        const hits = candidates
          .filter((c) => {
            if (c.date !== row.date || c.effect !== row.movementMinor) return false;
            if (loanOnly && c.kind !== "loan_payment") return false;
            if (c.linked && c.id !== row.matchEventId) return false;
            const ownerRow = claimedByRow.get(c.id);
            if (ownerRow && ownerRow !== row.id) return false;
            return true;
          })
          .map((c) => c.id);
        if (hits.length) {
          candidateMap[row.id] = hits;
          for (const cid of hits) allEventIds.add(cid);
        }
      }
    }
  }
  const matched = allEventIds.size ? await loadEvents(ctx, currency, [...allEventIds]) : [];
  return { rows, matched: Object.fromEntries(matched.map((m) => [m.id, m])), matchCandidates: candidateMap };
}
export async function updateImport(ctx: Ctx, currency: Currency, id: string, patch: { mapping?: Mapping; accountId?: string; periodFrom?: string | null; periodTo?: string | null; openingMinor?: number | null; closingMinor?: number | null; bill?: ImportView["bill"] | null }) {
  const imp = await importRow(ctx, currency, id);
  if (imp.status !== "draft") fail("import_locked", "This import is already committed.", 409);
  if (patch.accountId) await requireAccount(ctx, currency, patch.accountId);
  for (const d of [patch.periodFrom, patch.periodTo]) if (d && !isISODate(d)) fail("invalid_date", "Period dates must be YYYY-MM-DD.");
  if (patch.bill) { if (!isISODate(patch.bill.statementDate) || !isISODate(patch.bill.dueDate)) fail("invalid_date", "Bill dates must be YYYY-MM-DD."); }
  await ctx.db.query(
    `UPDATE tally_imports SET mapping=coalesce($4,mapping), account_id=coalesce($5,account_id), kind=CASE WHEN $5::uuid IS NULL THEN kind ELSE (SELECT CASE account_type WHEN 'credit_card' THEN 'card' WHEN 'loan' THEN 'loan' WHEN 'investment' THEN 'investment' ELSE 'bank' END FROM tally_financial_accounts a WHERE a.owner_id=$1 AND a.currency=$2 AND a.id=$5) END,
       period_from=CASE WHEN $6::boolean THEN $7::date ELSE period_from END, period_to=CASE WHEN $8::boolean THEN $9::date ELSE period_to END,
       opening_minor=CASE WHEN $10::boolean THEN $11 ELSE opening_minor END, closing_minor=CASE WHEN $12::boolean THEN $13 ELSE closing_minor END,
       bill=CASE WHEN $14::boolean THEN $15::jsonb ELSE bill END WHERE owner_id=$1 AND currency=$2 AND id=$3`,
    [ctx.owner, currency, id, patch.mapping ? JSON.stringify(patch.mapping) : null, patch.accountId ?? null, patch.periodFrom !== undefined, patch.periodFrom ?? null, patch.periodTo !== undefined, patch.periodTo ?? null, patch.openingMinor !== undefined, patch.openingMinor ?? null, patch.closingMinor !== undefined, patch.closingMinor ?? null, patch.bill !== undefined, patch.bill ? JSON.stringify(patch.bill) : null],
  );
  if (patch.mapping || patch.accountId) await rebuildRows(ctx, currency, id);
  await audit(ctx, "import.update", "import", id, { mapping: !!patch.mapping, accountId: patch.accountId ?? null });
  return getImport(ctx, currency, id);
}
export type RowDecision = { id: string; status?: "new" | "excluded" | "duplicate" | "matched"; categoryId?: string | null; payeeName?: string | null; kind?: string | null; counterAccountId?: string | null; matchEventId?: string | null; learn?: boolean; date?: string; movementMinor?: number; description?: string };
export async function decideRows(ctx: Ctx, currency: Currency, id: string, decisions: RowDecision[]) {
  const imp = await importRow(ctx, currency, id);
  if (imp.status !== "draft") fail("import_locked", "This import is already committed.", 409);
  const importAccount = await requireAccount(ctx, currency, imp.account_id, undefined, true);
  let updated = 0;
  for (const d of decisions) {
    const current = await ctx.db.query("SELECT * FROM tally_import_rows WHERE owner_id=$1 AND currency=$2 AND import_id=$3 AND id=$4", [ctx.owner, currency, id, d.id]);
    const row = current.rows[0];
    if (!row) continue;
    if (d.categoryId) await requireCategory(ctx, d.categoryId);
    if (d.counterAccountId) await requireAccount(ctx, currency, d.counterAccountId);
    if (d.date && !isISODate(d.date)) fail("invalid_date", "Row date must be YYYY-MM-DD.");
    const isLoanReview = importAccount.type === "loan" || row.review_reason === "loan_payment" || (row.status === "error" && String(row.error ?? "").startsWith(UNRESOLVED_LOAN_PREFIX));
    const status = d.status ?? (row.status === "error" && !isLoanReview && d.date && d.movementMinor !== undefined ? "new" : row.status);
    if (isLoanReview && ((status !== "matched" && status !== "excluded") || (d.kind !== undefined && d.kind !== null && d.kind !== "loan_payment"))) {
      fail("import_review_required", "A loan row cannot be reclassified or estimated. Match it to the manually recorded payment or exclude it.");
    }
    let matchedKind: string | null = null;
    if (status === "matched") {
      const matchId = d.matchEventId !== undefined ? d.matchEventId : row.match_event_id;
      if (!matchId) fail("invalid_match", "Choose an existing entry to match this row.");
      const [match] = await loadEvents(ctx, currency, [matchId]);
      const rowDate = d.date ?? (row.date ? String(row.date).slice(0, 10) : null);
      const movement = d.movementMinor ?? nullableNum(row.movement_minor);
      const accountPosting = match?.postings.find((p) => {
        const effect = ((p.side === "debit") !== isLiability(importAccount.type) ? 1 : -1) * p.amountMinor;
        return p.accountId === imp.account_id && effect === movement;
      });
      if (!match || match.reversed || !rowDate || movement === null || match.date !== rowDate || !accountPosting) {
        fail("invalid_match", "The matched entry must be live, on the same date and account, and have the same amount.");
      }
      if (isLoanReview && match.kind !== "loan_payment") {
        fail("invalid_match", "An unresolved loan row can only be matched to a manually recorded loan payment.");
      }
      if ((match.fingerprint || match.importRowId) && match.importRowId !== row.id) {
        fail("invalid_match", "This ledger entry is already linked to an imported statement row.");
      }
      const alreadyClaimed = await ctx.db.query(
        "SELECT 1 FROM tally_import_rows WHERE owner_id=$1 AND currency=$2 AND import_id=$3 AND id<>$4 AND status='matched' AND match_event_id=$5 LIMIT 1",
        [ctx.owner, currency, id, d.id, matchId],
      );
      if (alreadyClaimed.rowCount) {
        fail("invalid_match", "This ledger entry is already matched to another row in this import.");
      }
      matchedKind = match.kind;
    }
    const fp = d.date || d.movementMinor !== undefined || d.description ? fingerprint(imp.account_id, d.date ?? String(row.date).slice(0, 10), d.movementMinor ?? num(row.movement_minor), d.description ?? row.description, row.reference) : row.fingerprint;
    const effectiveKind = d.kind !== undefined ? d.kind : matchedKind;
    await ctx.db.query(
      `UPDATE tally_import_rows SET status=$5, category_id=CASE WHEN $6::boolean THEN $7 ELSE category_id END, payee_name=CASE WHEN $8::boolean THEN $9 ELSE payee_name END,
         kind=CASE WHEN $10::boolean THEN $11 ELSE kind END, counter_account_id=CASE WHEN $12::boolean THEN $13::uuid ELSE counter_account_id END, match_event_id=CASE WHEN $14::boolean THEN $15::uuid ELSE match_event_id END,
         date=coalesce($16::date,date), movement_minor=coalesce($17,movement_minor), description=coalesce($18,description), error=CASE WHEN $5<>'error' THEN NULL ELSE error END, fingerprint=$19,
         review_reason=CASE WHEN $20::boolean THEN 'loan_payment' ELSE review_reason END
       WHERE owner_id=$1 AND currency=$2 AND import_id=$3 AND id=$4`,
      [ctx.owner, currency, id, d.id, status, d.categoryId !== undefined, d.categoryId ?? null, d.payeeName !== undefined, d.payeeName ?? null, d.kind !== undefined || matchedKind !== null, effectiveKind ?? null, d.counterAccountId !== undefined, d.counterAccountId ?? null, d.matchEventId !== undefined, d.matchEventId ?? null, d.date ?? null, d.movementMinor ?? null, d.description ?? null, fp, isLoanReview],
    );
    updated += 1;
    if (d.learn && (d.categoryId || d.payeeName || d.counterAccountId)) await learnFromDecision(ctx, currency, d.description ?? row.description, { categoryId: d.categoryId ?? null, payeeName: d.payeeName ?? null, transferAccountId: d.counterAccountId ?? null });
  }
  await audit(ctx, "import.decide", "import", id, { updated });
  return { updated };
}
/** Applies one decision to every row that shares the merchant key with the given row (bulk "do the same for all"). */
export async function decideSimilar(ctx: Ctx, currency: Currency, id: string, rowId: string, decision: Omit<RowDecision, "id">) {
  const r = await ctx.db.query("SELECT * FROM tally_import_rows WHERE owner_id=$1 AND currency=$2 AND import_id=$3 AND id=$4", [ctx.owner, currency, id, rowId]);
  const row = r.rows[0] ?? notFound("Import row");
  const key = merchantKey(row.description);
  const all = await ctx.db.query("SELECT id, description FROM tally_import_rows WHERE owner_id=$1 AND currency=$2 AND import_id=$3 AND status IN ('new','excluded','error')", [ctx.owner, currency, id]);
  const ids = all.rows.filter((x) => x.id === rowId || (key && merchantKey(x.description) === key)).map((x) => x.id as string);
  return decideRows(ctx, currency, id, ids.map((rid) => ({ ...decision, id: rid, learn: rid === rowId ? decision.learn : false })));
}
export async function commitImport(ctx: Ctx, currency: Currency, id: string) {
  const imp = await importRow(ctx, currency, id);
  if (imp.status !== "draft") fail("import_locked", "This import is already committed.", 409);
  const account = await requireAccount(ctx, currency, imp.account_id);
  const liability = isLiability(account.type);
  const rows = (await ctx.db.query("SELECT * FROM tally_import_rows WHERE owner_id=$1 AND currency=$2 AND import_id=$3 ORDER BY date, row_number", [ctx.owner, currency, id])).rows;
  if (rows.some((row) => row.status === "error")) fail("import_review_required", "Resolve every row needing review by matching it to an existing entry or explicitly excluding it before commit.");
  if (account.type === "loan" && rows.some((row) => row.status === "new")) fail("confirmation_required", "Loan-account statement rows cannot be estimated during import. Match them to an existing entry or record an explicit principal/interest allocation.");
  const result = { posted: 0, linked: 0, skipped: 0, errors: [] as Array<{ rowNumber: number; message: string }> };
  const claimedMatches = new Set<string>();
  for (const row of rows) {
    if (row.status === "excluded" || row.status === "duplicate" || row.status === "error" || row.status === "posted") { if (row.status !== "posted") result.skipped += 1; continue; }
    const date = String(row.date).slice(0, 10);
    const movement = num(row.movement_minor);
    const amount = Math.abs(movement);
    const note = row.description as string;
    const payee = row.payee_name as string | null;
    try {
      if (row.status === "matched" && row.match_event_id) {
        if (claimedMatches.has(row.match_event_id)) {
          throw new Error("This ledger entry is matched to more than one statement row. Keep one match and exclude or re-review the other.");
        }
        const [match] = await loadEvents(ctx, currency, [row.match_event_id]);
        const accountPosting = match?.postings.find((p) => {
          const effect = ((p.side === "debit") !== liability ? 1 : -1) * p.amountMinor;
          return p.accountId === account.id && effect === movement;
        });
        if (!match || match.reversed || match.date !== date || !accountPosting || ((row.kind === "loan_payment" || row.review_reason === "loan_payment" || account.type === "loan") && match.kind !== "loan_payment")) {
          throw new Error("The matched entry was edited, reversed, or no longer exactly matches this statement row. Review the row again.");
        }
        if ((match.fingerprint || match.importRowId) && match.importRowId !== row.id) {
          throw new Error("The matched entry is already linked to another statement row.");
        }
        claimedMatches.add(row.match_event_id);
        const upd = await ctx.db.query("UPDATE tally_journal_events SET source_fingerprint=coalesce(source_fingerprint,$4), import_row_id=coalesce(import_row_id,$5) WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, row.match_event_id, row.fingerprint, row.id]);
        if (!upd.rowCount) throw new Error("Matched entry no longer exists.");
        await ctx.db.query("UPDATE tally_import_rows SET status='posted', event_id=$4 WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, row.id, row.match_event_id]);
        result.linked += 1;
        continue;
      }
      const inflow = (liability ? -movement : movement) > 0;
      let input: NewTransaction;
      const kind = row.kind as string | null;
      if (kind === "transfer" || kind === "card_payment") {
        if (!row.counter_account_id) throw new Error("Choose the other account for this transfer.");
        input = inflow
          ? { kind: "transfer", fromAccountId: row.counter_account_id, toAccountId: account.id, amountMinor: amount, date, note, payee: payee ?? undefined }
          : { kind: "transfer", fromAccountId: account.id, toAccountId: row.counter_account_id, amountMinor: amount, date, note, payee: payee ?? undefined };
        if (liability && inflow) input = { kind: "card_payment", fromAccountId: row.counter_account_id, toAccountId: account.id, amountMinor: amount, date, note, payee: payee ?? undefined };
      } else if (kind === "loan_borrowing") {
        if (!row.counter_account_id) throw new Error("Choose the loan account.");
        if (liability || !inflow) throw new Error("A loan disbursal must be a bank or cash inflow.");
        input = { kind: "loan_borrowing", loanAccountId: row.counter_account_id, toAccountId: account.id, amountMinor: amount, date, note, payee: payee ?? undefined };
      } else if (kind === "loan_payment") {
        if (!row.counter_account_id) throw new Error("Choose the loan account.");
        if (inflow) throw new Error("A bank inflow cannot be posted as a loan-payment outflow. Choose transfer in, loan disbursal, or income.");
        throw new Error("Estimated loan imports cannot be posted. Match this row to a manually recorded payment with an explicit allocation, or exclude it.");
      } else if (kind === "refund" || (liability && inflow && kind !== "income")) {
        input = { kind: "refund", accountId: account.id, amountMinor: amount, categoryId: row.category_id ?? UNCATEGORISED_EXPENSE, date, note, payee: payee ?? undefined };
      } else if (inflow) {
        if (liability) throw new Error("A credit on a card must be a payment or a refund.");
        input = { kind: "income", accountId: account.id, amountMinor: amount, categoryId: row.category_id ?? OTHER_INCOME, date, note, payee: payee ?? undefined };
      } else {
        input = { kind: "expense", accountId: account.id, amountMinor: amount, categoryId: row.category_id ?? UNCATEGORISED_EXPENSE, date, note, payee: payee ?? undefined };
      }
      const created = await createTransaction(ctx, currency, input, { source: "import", fingerprint: row.fingerprint, importRowId: row.id });
      await ctx.db.query("UPDATE tally_import_rows SET status='posted', event_id=$4 WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, row.id, created.id]);
      result.posted += 1;
    } catch (error) {
      result.errors.push({ rowNumber: row.row_number, message: error instanceof Error ? error.message : String(error) });
    }
  }
  if (result.errors.length) fail("import_rows_failed", `${result.errors.length} row(s) could not be posted. Fix them and commit again.`, 400, result);
  let billRecorded = false;
  if (imp.bill && account.type === "credit_card") {
    await recordCardBill(ctx, currency, { accountId: account.id, statementDate: imp.bill.statementDate, dueDate: imp.bill.dueDate, totalDueMinor: num(imp.bill.totalDueMinor), minimumDueMinor: imp.bill.minimumDueMinor !== undefined ? num(imp.bill.minimumDueMinor) : undefined, importId: id });
    billRecorded = true;
  }
  await ctx.db.query("UPDATE tally_imports SET status='committed', committed_at=now() WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  await audit(ctx, "import.commit", "import", id, result);
  const view = await getImport(ctx, currency, id);
  return { ...result, billRecorded, import: view };
}
export async function cancelImport(ctx: Ctx, currency: Currency, id: string) {
  const imp = await importRow(ctx, currency, id);
  if (imp.status !== "draft") fail("import_locked", "Only draft imports can be cancelled.", 409);
  await ctx.db.query("DELETE FROM tally_import_rows WHERE owner_id=$1 AND currency=$2 AND import_id=$3", [ctx.owner, currency, id]);
  await ctx.db.query("UPDATE tally_imports SET status='cancelled' WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  await ctx.db.query("DELETE FROM tally_settings WHERE owner_id=$1 AND key=$2", [ctx.owner, `import_table:${id}`]);
  await audit(ctx, "import.cancel", "import", id);
  return { cancelled: true };
}
export { todayISO };
