import { randomUUID } from "node:crypto";
import type { Ctx } from "./db.server.ts";
import { audit, num, nullableNum } from "./db.server.ts";
import { fail, notFound } from "./errors.ts";
import { MAX_MINOR, sumMinor, type Currency } from "./money.ts";
import { isISODate, todayISO } from "./dates.ts";
import { requireCategory, upsertPayee, categoryMap } from "./categories.server.ts";
import { INTEREST_EXPENSE, FEES_EXPENSE, UNCATEGORISED_EXPENSE, OTHER_INCOME, UNCATEGORISED_CATEGORY_IDS, REFUND_INCOME } from "./defaults.ts";

export type AccountType = "bank" | "cash" | "credit_card" | "loan" | "investment";
export type AccountDoc = {
  id: string; currency: Currency; type: AccountType; name: string; institution?: string; lastFour?: string; archived: boolean; createdAt: number;
  color?: string; icon?: string; notes?: string; includeInNetWorth?: boolean;
  cardTerms?: { creditLimitMinor?: number; statementDay?: number; dueDay?: number };
  opening?: { date: string; timing: "start_of_day" | "end_of_day"; balanceMinor: number; eventId?: string };
};
export type AccountView = AccountDoc & { balanceMinor: number; openingKnown: boolean; lastActivity: string | null; marketValueMinor: number | null; liability: boolean };
export type Split = { categoryId: string; categoryName?: string; amountMinor: number; component?: "interest" | "fee" | "principal" };
export type TransactionView = {
  id: string; date: string; kind: string; note: string; currency: Currency;
  payee: { id: string; name: string } | null;
  amountMinor: number;
  loanAccountId: string | null;
  accountId: string | null; accountName: string | null; accountType: AccountType | null;
  counterAccountId: string | null; counterAccountName: string | null; counterAccountType: AccountType | null;
  categoryId: string | null; categoryName: string | null;
  splits: Split[];
  source: string; importRowId: string | null; fingerprint: string | null; createdAt: string;
  reversed: boolean; reversedBy: string | null; reversalOf: string | null;
  postings: Array<{ accountId: string | null; role: string | null; categoryId: string | null; component: string | null; side: "debit" | "credit"; amountMinor: number }>;
};
export const LIABILITY_TYPES: AccountType[] = ["credit_card", "loan"];
export const isLiability = (type: AccountType) => LIABILITY_TYPES.includes(type);

function checkMinor(value: unknown, label = "Amount", allowZero = false) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > MAX_MINOR || (!allowZero && value === 0)) fail("invalid_amount", `${label} must be a positive whole number of minor units (paise/cents).`);
  return value;
}
function checkDate(value: unknown) {
  if (typeof value !== "string" || !isISODate(value)) fail("invalid_date", "Use a calendar date in YYYY-MM-DD form.");
  return value;
}

// ---------- accounts ----------
export async function accountDocs(ctx: Ctx, currency: Currency, includeArchived = true): Promise<AccountDoc[]> {
  const r = await ctx.db.query("SELECT document FROM tally_financial_accounts WHERE owner_id=$1 AND currency=$2 ORDER BY document->>'name'", [ctx.owner, currency]);
  return r.rows.map((row) => row.document as AccountDoc).filter((a) => includeArchived || !a.archived);
}
export async function requireAccount(ctx: Ctx, currency: Currency, id: string, types?: AccountType[], allowArchived = false): Promise<AccountDoc> {
  const r = await ctx.db.query("SELECT document FROM tally_financial_accounts WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id]);
  if (!r.rows[0]) notFound("Account");
  const doc = r.rows[0].document as AccountDoc;
  if (doc.archived && !allowArchived) fail("archived_account", `${doc.name} is archived. Restore it first.`);
  if (types && !types.includes(doc.type)) fail("invalid_account_type", `${doc.name} is a ${doc.type.replace("_", " ")} account, which cannot be used here.`);
  return doc;
}
async function saveAccountDoc(ctx: Ctx, doc: AccountDoc) {
  await ctx.db.query(
    `INSERT INTO tally_financial_accounts(owner_id,currency,id,account_type,document) VALUES($1,$2,$3,$4,$5)
     ON CONFLICT(owner_id,currency,id) DO UPDATE SET document=excluded.document`,
    [ctx.owner, doc.currency, doc.id, doc.type, JSON.stringify(doc)],
  );
}
/** Signed balances for every account as of a date, in the account's own sign convention (debt is positive for liabilities). */
export async function balances(ctx: Ctx, currency: Currency, asOf = todayISO()) {
  const r = await ctx.db.query(
    `SELECT p.financial_account_id AS id, a.account_type AS type,
       sum(CASE WHEN p.side='debit' THEN p.amount_minor ELSE -p.amount_minor END) AS net,
       max(e.effective_date) AS last_date
     FROM tally_journal_postings p
     JOIN tally_journal_events e ON e.owner_id=p.owner_id AND e.currency=p.currency AND e.id=p.event_id
     JOIN tally_financial_accounts a ON a.owner_id=p.owner_id AND a.currency=p.currency AND a.id=p.financial_account_id
     WHERE p.owner_id=$1 AND p.currency=$2 AND p.financial_account_id IS NOT NULL AND e.effective_date<=$3
     GROUP BY 1,2`,
    [ctx.owner, currency, asOf],
  );
  const map = new Map<string, { balanceMinor: number; lastDate: string | null }>();
  for (const row of r.rows) {
    const net = num(row.net);
    map.set(row.id, { balanceMinor: isLiability(row.type) ? -net : net, lastDate: row.last_date ? String(row.last_date).slice(0, 10) : null });
  }
  return map;
}
/** Latest valuation per holding, aggregated per investment account, as of a date. */
export async function investmentValues(ctx: Ctx, currency: Currency, asOf = todayISO()) {
  const r = await ctx.db.query(
    `SELECT h.account_id, sum(v.value_minor) AS value, sum(v.cost_minor) AS cost, count(*) AS holdings
     FROM tally_holdings h
     JOIN LATERAL (SELECT value_minor, cost_minor FROM tally_valuations v WHERE v.owner_id=h.owner_id AND v.currency=h.currency AND v.holding_id=h.id AND v.date<=$3 ORDER BY v.date DESC, v.created_at DESC LIMIT 1) v ON true
     WHERE h.owner_id=$1 AND h.currency=$2 AND NOT h.archived GROUP BY 1`,
    [ctx.owner, currency, asOf],
  );
  return new Map<string, { valueMinor: number; costMinor: number; holdings: number }>(r.rows.map((row) => [row.account_id, { valueMinor: num(row.value), costMinor: num(row.cost), holdings: num(row.holdings) }]));
}
export async function listAccounts(ctx: Ctx, currency: Currency, opts: { includeArchived?: boolean; asOf?: string } = {}): Promise<AccountView[]> {
  const asOf = opts.asOf ?? todayISO();
  const docs = await accountDocs(ctx, currency, true);
  const bal = await balances(ctx, currency, asOf);
  const values = await investmentValues(ctx, currency, asOf);
  return docs
    .filter((d) => opts.includeArchived || !d.archived)
    .map((d) => {
      const b = bal.get(d.id);
      const v = values.get(d.id);
      return {
        ...d,
        liability: isLiability(d.type),
        balanceMinor: b?.balanceMinor ?? 0,
        openingKnown: !!d.opening || d.type === "credit_card" || d.type === "loan" || d.type === "investment",
        lastActivity: b?.lastDate ?? null,
        marketValueMinor: d.type === "investment" ? (v ? v.valueMinor : null) : null,
      };
    })
    .sort((a, b) => Number(a.archived) - Number(b.archived) || typeOrder(a.type) - typeOrder(b.type) || a.name.localeCompare(b.name));
}
const typeOrder = (t: AccountType) => ["bank", "cash", "investment", "credit_card", "loan"].indexOf(t);
export async function getAccount(ctx: Ctx, currency: Currency, id: string) {
  const all = await listAccounts(ctx, currency, { includeArchived: true });
  return all.find((a) => a.id === id) ?? notFound("Account");
}
export type NewAccount = { type: AccountType; name: string; institution?: string; lastFour?: string; color?: string; icon?: string; notes?: string; creditLimitMinor?: number; statementDay?: number; dueDay?: number; openingBalanceMinor?: number; openingDate?: string };
export async function createAccount(ctx: Ctx, currency: Currency, input: NewAccount) {
  const name = input.name.trim();
  if (!name || name.length > 80) fail("invalid_args", "Account name must be 1–80 characters.");
  const docs = await accountDocs(ctx, currency);
  if (docs.some((d) => d.name.toLowerCase() === name.toLowerCase())) fail("account_conflict", "An account with this name already exists.", 409);
  if (input.lastFour && !/^\d{2,4}$/.test(input.lastFour)) fail("invalid_args", "Last digits must be 2–4 numbers.");
  const doc: AccountDoc = {
    id: randomUUID(), currency, type: input.type, name, archived: false, createdAt: Date.now(),
    ...(input.institution?.trim() ? { institution: input.institution.trim().slice(0, 80) } : {}),
    ...(input.lastFour ? { lastFour: input.lastFour } : {}),
    ...(input.color ? { color: input.color } : {}),
    ...(input.icon ? { icon: input.icon } : {}),
    ...(input.notes ? { notes: input.notes.slice(0, 500) } : {}),
  };
  if (input.type === "credit_card") {
    doc.cardTerms = {
      ...(input.creditLimitMinor ? { creditLimitMinor: checkMinor(input.creditLimitMinor, "Credit limit") } : {}),
      ...(input.statementDay ? { statementDay: checkDay(input.statementDay) } : {}),
      ...(input.dueDay ? { dueDay: checkDay(input.dueDay) } : {}),
    };
  } else if (input.creditLimitMinor || input.statementDay || input.dueDay) fail("invalid_args", "Card terms apply only to credit cards.");
  await saveAccountDoc(ctx, doc);
  await audit(ctx, "account.create", "account", doc.id, { name, type: doc.type });
  if (input.openingBalanceMinor !== undefined && input.openingBalanceMinor !== null) await setOpeningBalance(ctx, currency, doc.id, input.openingDate ?? todayISO(), input.openingBalanceMinor);
  return getAccount(ctx, currency, doc.id);
}
const checkDay = (d: number) => { if (!Number.isInteger(d) || d < 1 || d > 31) fail("invalid_args", "Day of month must be 1–31."); return d; };
export async function updateAccount(ctx: Ctx, currency: Currency, id: string, patch: Partial<Omit<NewAccount, "type" | "openingBalanceMinor" | "openingDate">> & { archived?: boolean; includeInNetWorth?: boolean }) {
  const doc = await requireAccount(ctx, currency, id, undefined, true);
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name || name.length > 80) fail("invalid_args", "Account name must be 1–80 characters.");
    const docs = await accountDocs(ctx, currency);
    if (docs.some((d) => d.id !== id && d.name.toLowerCase() === name.toLowerCase())) fail("account_conflict", "An account with this name already exists.", 409);
    doc.name = name;
  }
  if (patch.institution !== undefined) doc.institution = patch.institution.trim() || undefined;
  if (patch.lastFour !== undefined) { if (patch.lastFour && !/^\d{2,4}$/.test(patch.lastFour)) fail("invalid_args", "Last digits must be 2–4 numbers."); doc.lastFour = patch.lastFour || undefined; }
  if (patch.color !== undefined) doc.color = patch.color || undefined;
  if (patch.icon !== undefined) doc.icon = patch.icon || undefined;
  if (patch.notes !== undefined) doc.notes = patch.notes.slice(0, 500) || undefined;
  if (patch.includeInNetWorth !== undefined) doc.includeInNetWorth = patch.includeInNetWorth;
  if (patch.creditLimitMinor !== undefined || patch.statementDay !== undefined || patch.dueDay !== undefined) {
    if (doc.type !== "credit_card") fail("invalid_args", "Card terms apply only to credit cards.");
    doc.cardTerms = { ...doc.cardTerms };
    if (patch.creditLimitMinor !== undefined) doc.cardTerms.creditLimitMinor = patch.creditLimitMinor ? checkMinor(patch.creditLimitMinor, "Credit limit") : undefined;
    if (patch.statementDay !== undefined) doc.cardTerms.statementDay = patch.statementDay ? checkDay(patch.statementDay) : undefined;
    if (patch.dueDay !== undefined) doc.cardTerms.dueDay = patch.dueDay ? checkDay(patch.dueDay) : undefined;
  }
  if (patch.archived !== undefined) doc.archived = patch.archived;
  await saveAccountDoc(ctx, doc);
  await audit(ctx, "account.update", "account", id, patch);
  return getAccount(ctx, currency, id);
}
/** Records or corrects the opening balance so the balance on `date` equals `balanceMinor` before any later movement. */
export async function setOpeningBalance(ctx: Ctx, currency: Currency, accountId: string, date: string, balanceMinor: number) {
  const doc = await requireAccount(ctx, currency, accountId, undefined, true);
  checkDate(date);
  if (!Number.isSafeInteger(balanceMinor) || Math.abs(balanceMinor) > MAX_MINOR) fail("invalid_amount", "Opening balance is out of range.");
  const liability = isLiability(doc.type);
  let delta: number;
  let kind: "opening" | "opening_correction";
  if (!doc.opening) {
    kind = "opening";
    delta = balanceMinor;
  } else {
    kind = "opening_correction";
    const existing = await ctx.db.query(
      `SELECT coalesce(sum(CASE WHEN p.side='debit' THEN p.amount_minor ELSE -p.amount_minor END),0) AS net
       FROM tally_journal_postings p JOIN tally_journal_events e ON e.owner_id=p.owner_id AND e.currency=p.currency AND e.id=p.event_id
       WHERE p.owner_id=$1 AND p.currency=$2 AND p.financial_account_id=$3 AND e.event_kind IN ('opening','opening_correction')`,
      [ctx.owner, currency, accountId],
    );
    const current = liability ? -num(existing.rows[0].net) : num(existing.rows[0].net);
    delta = balanceMinor - current;
    if (date < doc.opening.date) date = doc.opening.date;
  }
  doc.opening = { date: kind === "opening" ? date : doc.opening!.date, timing: "start_of_day", balanceMinor, ...(doc.opening?.eventId ? { eventId: doc.opening.eventId } : {}) };
  if (delta !== 0) {
    const side = delta > 0 !== liability ? "debit" : "credit";
    const eventId = await insertEvent(ctx, currency, { kind, date, note: kind === "opening" ? "Opening balance" : "Opening balance correction", source: "manual", relatedEventId: kind === "opening_correction" ? doc.opening.eventId : undefined }, [
      { accountId, side, amountMinor: Math.abs(delta) },
      { role: "opening_equity", side: side === "debit" ? "credit" : "debit", amountMinor: Math.abs(delta) },
    ]);
    if (kind === "opening") doc.opening.eventId = eventId;
  }
  await saveAccountDoc(ctx, doc);
  await audit(ctx, "account.opening", "account", accountId, { date, balanceMinor, kind });
  return getAccount(ctx, currency, accountId);
}

/** Posts a balanced non-P&L balance reconciliation adjustment against opening_equity. */
export async function postReconciliationAdjustment(
  ctx: Ctx,
  currency: Currency,
  accountId: string,
  date: string,
  deltaMinor: number,
  note = "Balance reconciliation adjustment",
) {
  const doc = await requireAccount(ctx, currency, accountId);
  const when = checkDate(date);
  if (!Number.isSafeInteger(deltaMinor) || deltaMinor === 0 || Math.abs(deltaMinor) > MAX_MINOR) {
    fail("invalid_amount", "Reconciliation adjustment must be a non-zero whole number of minor units.");
  }
  const liability = isLiability(doc.type);
  const side = deltaMinor > 0 !== liability ? "debit" : "credit";
  const amountMinor = Math.abs(deltaMinor);
  const id = await insertEvent(
    ctx,
    currency,
    { kind: "reconciliation", date: when, note: note.trim() || "Balance reconciliation adjustment", source: "reconciliation" },
    [
      { accountId, side, amountMinor },
      { role: "opening_equity", side: side === "debit" ? "credit" : "debit", amountMinor },
    ],
  );
  await audit(ctx, "account.reconciliation", "event", id, { accountId, date: when, deltaMinor });
  return getTransaction(ctx, currency, id);
}

// ---------- journal primitives ----------
type PostingInput = { accountId?: string; role?: "income" | "expense" | "opening_equity"; categoryId?: string; component?: "interest" | "fee"; side: "debit" | "credit"; amountMinor: number };
type EventMeta = { kind: string; date: string; note: string; source: string; payeeId?: string | null; fingerprint?: string | null; importRowId?: string | null; relatedEventId?: string; loanAccountId?: string };
/** Serialize loan balance/term changes against confirmed EMI allocation checks. */
export async function lockLoanAccounts(ctx: Ctx, currency: Currency, ids: string[]) {
  if (!ids.length) return;
  await ctx.db.query("SELECT id FROM tally_financial_accounts WHERE owner_id=$1 AND currency=$2 AND account_type='loan' AND id=ANY($3::uuid[]) ORDER BY id FOR UPDATE", [ctx.owner, currency, ids]);
}
async function insertEvent(ctx: Ctx, currency: Currency, meta: EventMeta, postings: PostingInput[]) {
  await lockLoanAccounts(ctx, currency, postings.flatMap((p) => p.accountId ? [p.accountId] : []));
  if (postings.length < 2 || postings.length > 100) fail("invalid_postings", "A journal needs between 2 and 100 postings.");
  const balance = sumMinor(postings.map((p) => (p.side === "debit" ? p.amountMinor : -p.amountMinor)));
  if (balance !== 0) fail("unbalanced", "Debits and credits do not balance.");
  for (const p of postings) checkMinor(p.amountMinor, "Posting amount");
  const id = randomUUID();
  const now = Date.now();
  const document = { id, currency, kind: meta.kind, date: meta.date, note: meta.note.slice(0, 500), createdAt: now, actorId: ctx.actor, ...(meta.relatedEventId ? { relatedEventId: meta.relatedEventId } : {}), ...(meta.loanAccountId ? { loanAccountId: meta.loanAccountId } : {}) };
  await ctx.db.query(
    `INSERT INTO tally_journal_events(owner_id,currency,id,effective_date,event_kind,related_event_id,document,note,payee_id,source,source_fingerprint,import_row_id)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [ctx.owner, currency, id, meta.date, meta.kind, meta.relatedEventId ?? null, JSON.stringify(document), meta.note.slice(0, 500), meta.payeeId ?? null, meta.source, meta.fingerprint ?? null, meta.importRowId ?? null],
  );
  let ordinal = 0;
  for (const p of postings) {
    await ctx.db.query(
      `INSERT INTO tally_journal_postings(owner_id,currency,event_id,ordinal,financial_account_id,role,category_id,component,side,amount_minor) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [ctx.owner, currency, id, ordinal++, p.accountId ?? null, p.role ?? null, p.categoryId ?? null, p.component ?? null, p.side, p.amountMinor],
    );
  }
  return id;
}

// ---------- transactions ----------
export type SplitInput = { categoryId: string; amountMinor: number; component?: "interest" | "fee" };
export type NewTransaction =
  | { kind: "expense"; accountId: string; amountMinor?: number; categoryId?: string; splits?: SplitInput[]; date: string; note?: string; payee?: string }
  | { kind: "income"; accountId: string; amountMinor?: number; categoryId?: string; splits?: SplitInput[]; date: string; note?: string; payee?: string }
  | { kind: "transfer"; fromAccountId: string; toAccountId: string; amountMinor: number; date: string; note?: string; payee?: string }
  | { kind: "card_payment"; fromAccountId: string; toAccountId: string; amountMinor: number; date: string; note?: string; payee?: string }
  | { kind: "loan_borrowing"; loanAccountId: string; toAccountId: string; amountMinor: number; date: string; note?: string; payee?: string }
  | { kind: "loan_payment"; fromAccountId: string; loanAccountId: string; principalMinor?: number; interestMinor?: number; feeMinor?: number; emiMinor?: number; confirmedPrincipalMinor?: number; confirmedInterestMinor?: number; interestCategoryId?: string; feeCategoryId?: string; date: string; note?: string; payee?: string }
  | { kind: "refund"; accountId: string; amountMinor: number; categoryId?: string; date: string; note?: string; payee?: string };
export type TransactionOptions = { source?: string; fingerprint?: string | null; importRowId?: string | null; learn?: boolean };

export async function createTransaction(ctx: Ctx, currency: Currency, input: NewTransaction, opts: TransactionOptions = {}) {
  const date = checkDate(input.date);
  const note = (input.note ?? "").trim();
  const postings: PostingInput[] = [];
  let payeeHint: { categoryId?: string | null; accountId?: string | null } = {};
  const splitsOf = async (role: "income" | "expense", raw: { amountMinor?: number; categoryId?: string; splits?: SplitInput[] }, fallback: string) => {
    const splits = raw.splits?.length ? raw.splits : [{ categoryId: raw.categoryId ?? fallback, amountMinor: raw.amountMinor ?? 0 }];
    for (const s of splits) {
      checkMinor(s.amountMinor, "Amount");
      await requireCategory(ctx, s.categoryId, role);
    }
    const total = sumMinor(splits.map((s) => s.amountMinor));
    if (raw.amountMinor !== undefined && raw.splits?.length && raw.amountMinor !== total) fail("invalid_amount", "Split amounts must add up to the total.");
    return { splits, total };
  };
  let kind: string = input.kind;
  if (input.kind === "expense") {
    await requireAccount(ctx, currency, input.accountId, ["bank", "cash", "credit_card"]);
    const { splits, total } = await splitsOf("expense", input, UNCATEGORISED_EXPENSE);
    for (const s of splits) postings.push({ role: "expense", categoryId: s.categoryId, side: "debit", amountMinor: s.amountMinor, ...(s.component ? { component: s.component } : {}) });
    postings.push({ accountId: input.accountId, side: "credit", amountMinor: total });
    payeeHint = { categoryId: splits[0].categoryId, accountId: input.accountId };
  } else if (input.kind === "income") {
    await requireAccount(ctx, currency, input.accountId, ["bank", "cash", "investment"]);
    const { splits, total } = await splitsOf("income", input, OTHER_INCOME);
    for (const s of splits) postings.push({ role: "income", categoryId: s.categoryId, side: "credit", amountMinor: s.amountMinor });
    postings.push({ accountId: input.accountId, side: "debit", amountMinor: total });
    payeeHint = { categoryId: splits[0].categoryId, accountId: input.accountId };
  } else if (input.kind === "transfer" || input.kind === "card_payment") {
    checkMinor(input.amountMinor);
    if (input.fromAccountId === input.toAccountId) fail("invalid_args", "Choose two different accounts.");
    const from = await requireAccount(ctx, currency, input.fromAccountId);
    const to = await requireAccount(ctx, currency, input.toAccountId);
    if (from.type === "credit_card") fail("invalid_account_type", "Money cannot be transferred out of a credit card. Record a cash advance as an expense instead.");
    if (from.type === "loan") return createTransaction(ctx, currency, { kind: "loan_borrowing", loanAccountId: from.id, toAccountId: to.id, amountMinor: input.amountMinor, date, note, payee: input.payee }, opts);
    if (to.type === "loan") return createTransaction(ctx, currency, { kind: "loan_payment", fromAccountId: from.id, loanAccountId: to.id, principalMinor: input.amountMinor, date, note, payee: input.payee }, opts);
    kind = to.type === "credit_card" ? "card_payment" : "transfer";
    postings.push({ accountId: from.id, side: "credit", amountMinor: input.amountMinor });
    postings.push({ accountId: to.id, side: "debit", amountMinor: input.amountMinor });
  } else if (input.kind === "loan_borrowing") {
    checkMinor(input.amountMinor);
    await requireAccount(ctx, currency, input.loanAccountId, ["loan"]);
    await requireAccount(ctx, currency, input.toAccountId, ["bank", "cash", "investment"]);
    postings.push({ accountId: input.toAccountId, side: "debit", amountMinor: input.amountMinor });
    postings.push({ accountId: input.loanAccountId, side: "credit", amountMinor: input.amountMinor });
  } else if (input.kind === "loan_payment") {
    await requireAccount(ctx, currency, input.fromAccountId, ["bank", "cash"]);
    await requireAccount(ctx, currency, input.loanAccountId, ["loan"]);
    const fee = checkMinor(input.feeMinor ?? 0, "Fee", true);
    let principal: number;
    let interest: number;
    if (input.emiMinor !== undefined) {
      if (ctx.actor === "ai" || ctx.actor.startsWith("mcp:")) fail("confirmation_required", "Estimated loan allocations require manual human confirmation; record explicit statement amounts instead.");
      await lockLoanAccounts(ctx, currency, [input.loanAccountId]);
      if (input.principalMinor !== undefined || input.interestMinor !== undefined) fail("invalid_args", "Pass either an EMI total or explicit principal/interest, not both.");
      const total = checkMinor(input.emiMinor, "EMI amount");
      if (fee > total) fail("invalid_amount", "Fees cannot exceed the total EMI.");
      const confirmedPrincipal = checkMinor(input.confirmedPrincipalMinor, "Reviewed principal", true);
      const confirmedInterest = checkMinor(input.confirmedInterestMinor, "Reviewed interest", true);
      if (confirmedPrincipal + confirmedInterest + fee !== total) fail("invalid_amount", "Reviewed principal, interest and fee must add up to the EMI total.");
      const { computeLoanSplit } = await import("./loans.server.ts");
      const split = await computeLoanSplit(ctx, currency, input.loanAccountId, total, date, fee);
      if (split.principalMinor !== confirmedPrincipal || split.interestMinor !== confirmedInterest) fail("allocation_changed", "The loan balance or terms changed after review. Refresh the allocation and confirm the updated amounts.", 409, split);
      principal = split.principalMinor;
      interest = split.interestMinor;
    } else {
      principal = checkMinor(input.principalMinor ?? 0, "Principal", true);
      interest = checkMinor(input.interestMinor ?? 0, "Interest", true);
    }
    if (principal + interest + fee === 0) fail("invalid_amount", "Enter at least one of principal, interest or fee.");
    if (principal) postings.push({ accountId: input.loanAccountId, side: "debit", amountMinor: principal });
    if (interest) { const c = await requireCategory(ctx, input.interestCategoryId ?? INTEREST_EXPENSE, "expense"); postings.push({ role: "expense", categoryId: c.id, component: "interest", side: "debit", amountMinor: interest }); }
    if (fee) { const c = await requireCategory(ctx, input.feeCategoryId ?? FEES_EXPENSE, "expense"); postings.push({ role: "expense", categoryId: c.id, component: "fee", side: "debit", amountMinor: fee }); }
    postings.push({ accountId: input.fromAccountId, side: "credit", amountMinor: principal + interest + fee });
  } else if (input.kind === "refund") {
    checkMinor(input.amountMinor);
    await requireAccount(ctx, currency, input.accountId, ["bank", "cash", "credit_card"]);
    const category = await requireCategory(ctx, input.categoryId ?? UNCATEGORISED_EXPENSE, "expense");
    postings.push({ accountId: input.accountId, side: "debit", amountMinor: input.amountMinor });
    postings.push({ role: "expense", categoryId: category.id, side: "credit", amountMinor: input.amountMinor });
    payeeHint = { categoryId: category.id, accountId: input.accountId };
  } else fail("invalid_args", "Unsupported transaction kind.");
  const payee = input.payee?.trim() ? await upsertPayee(ctx, currency, input.payee, { ...payeeHint, date }) : null;
  const id = await insertEvent(ctx, currency, { kind, date, note, source: opts.source ?? "manual", payeeId: payee?.id ?? null, fingerprint: opts.fingerprint ?? null, importRowId: opts.importRowId ?? null, ...(input.kind === "loan_payment" ? { loanAccountId: input.loanAccountId } : {}) }, postings);
  await audit(ctx, "transaction.create", "event", id, { kind, date, source: opts.source ?? "manual" });
  return getTransaction(ctx, currency, id);
}
export async function reverseTransaction(ctx: Ctx, currency: Currency, eventId: string, note = "Reversed", date?: string) {
  const original = await loadEvents(ctx, currency, [eventId]);
  const event = original[0] ?? notFound("Transaction");
  if (event.kind === "reversal") fail("invalid_args", "A reversal cannot be reversed; record the entry again instead.");
  if (event.reversed) fail("already_reversed", "This transaction is already reversed.", 409);
  const when = date ? checkDate(date) : event.date;
  if (when < event.date) fail("invalid_date", "A reversal cannot be dated before the original entry.");
  const id = await insertEvent(ctx, currency, { kind: "reversal", date: when, note: note || `Reversal of ${event.note || event.kind}`, source: "manual", relatedEventId: event.id, payeeId: event.payee?.id ?? null, ...(event.loanAccountId ? { loanAccountId: event.loanAccountId } : {}) }, event.postings.map((p) => ({ accountId: p.accountId ?? undefined, role: (p.role as any) ?? undefined, categoryId: p.categoryId ?? undefined, component: (p.component as any) ?? undefined, side: p.side === "debit" ? "credit" : "debit", amountMinor: p.amountMinor })));
  if (event.kind === "opening") {
    const doc = await requireAccount(ctx, currency, event.accountId!, undefined, true);
    delete doc.opening;
    await saveAccountDoc(ctx, doc);
  }
  await audit(ctx, "transaction.reverse", "event", eventId, { reversalId: id });
  return getTransaction(ctx, currency, id);
}
export type TransactionPatch = { note?: string; payee?: string | null; categoryId?: string; splits?: SplitInput[]; date?: string; amountMinor?: number; principalMinor?: number; interestMinor?: number; feeMinor?: number; emiMinor?: number; confirmedPrincipalMinor?: number; confirmedInterestMinor?: number; accountId?: string; counterAccountId?: string };
/** Note, payee and category change in place. Amount, date or account changes reverse the original and re-post. */
export async function updateTransaction(ctx: Ctx, currency: Currency, id: string, patch: TransactionPatch, opts: { learn?: boolean } = {}) {
  const current = await getTransaction(ctx, currency, id);
  if (current.reversed || current.kind === "reversal") fail("invalid_args", "Reversed entries cannot be edited.");
  if (patch.emiMinor !== undefined && (patch.principalMinor !== undefined || patch.interestMinor !== undefined)) fail("invalid_args", "Pass either an EMI total or explicit principal/interest, not both.");
  if (patch.emiMinor !== undefined && (patch.confirmedPrincipalMinor === undefined || patch.confirmedInterestMinor === undefined)) fail("confirmation_required", "Provide the exact reviewed principal and interest allocation.");
  const structural =
    patch.date !== undefined ||
    patch.amountMinor !== undefined ||
    patch.principalMinor !== undefined ||
    patch.interestMinor !== undefined ||
    patch.feeMinor !== undefined ||
    patch.emiMinor !== undefined ||
    patch.accountId !== undefined ||
    patch.counterAccountId !== undefined ||
    patch.splits !== undefined;
  if (structural) {
    if (["opening", "opening_correction", "reconciliation"].includes(current.kind)) fail("invalid_args", "Reverse and re-reconcile or change the opening balance from the account page instead.");
    if (patch.splits !== undefined) {
      if (!["expense", "income"].includes(current.kind)) fail("invalid_args", "Only income and expense entries can be split.");
      const total = sumMinor(patch.splits.map((s) => s.amountMinor));
      if (total !== (patch.amountMinor ?? current.amountMinor)) fail("invalid_amount", "Split amounts must add up to the entry total.");
    }
    const lockIds = [current.loanAccountId, patch.counterAccountId].filter((x): x is string => !!x);
    if (lockIds.length) await lockLoanAccounts(ctx, currency, lockIds);
    const latest = await getTransaction(ctx, currency, id);
    if (latest.reversed || latest.kind === "reversal") fail("already_reversed", "This transaction is already reversed.", 409);
    const rebuilt = rebuildInput(latest, patch);
    const reversal = await reverseTransaction(ctx, currency, id, "Edited");
    const created = await createTransaction(ctx, currency, rebuilt, { source: latest.source, fingerprint: latest.fingerprint, importRowId: latest.importRowId });
    await ctx.db.query("UPDATE tally_import_rows SET event_id=$3 WHERE owner_id=$1 AND currency=$2 AND event_id=$4", [ctx.owner, currency, created.id, id]);
    await ctx.db.query(
      "UPDATE tally_money_flow_links SET event_id=$3, allocated_minor=CASE WHEN allocated_minor IS NOT NULL AND allocated_minor>$5 THEN $5 ELSE allocated_minor END WHERE owner_id=$1 AND currency=$2 AND event_id=$4",
      [ctx.owner, currency, created.id, id, created.amountMinor],
    );
    await audit(ctx, "transaction.edit", "event", id, { reversalId: reversal.id, replacementId: created.id });
    return created;
  }
  if (patch.note !== undefined) await ctx.db.query("UPDATE tally_journal_events SET note=$4, document=jsonb_set(document,'{note}',to_jsonb($4::text)), updated_at=now() WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id, patch.note.trim().slice(0, 500)]);
  if (patch.payee !== undefined) {
    const payee = patch.payee?.trim() ? await upsertPayee(ctx, currency, patch.payee, { categoryId: patch.categoryId ?? current.categoryId, accountId: current.accountId, date: current.date }) : null;
    await ctx.db.query("UPDATE tally_journal_events SET payee_id=$4, updated_at=now() WHERE owner_id=$1 AND currency=$2 AND id=$3", [ctx.owner, currency, id, payee?.id ?? null]);
  }
  const role = current.kind === "income" ? "income" : "expense";
  if (patch.categoryId !== undefined) {
    if (!["expense", "income", "refund", "loan_payment"].includes(current.kind)) fail("invalid_args", "This entry has no category.");
    await requireCategory(ctx, patch.categoryId, role);
    await ctx.db.query("UPDATE tally_journal_postings SET category_id=$4 WHERE owner_id=$1 AND currency=$2 AND event_id=$3 AND role=$5 AND (component IS NULL OR $6)", [ctx.owner, currency, id, patch.categoryId, role, current.kind !== "loan_payment"]);
  }
  if (opts.learn && (patch.categoryId !== undefined || patch.payee)) {
    const { learnFromDecision } = await import("./categories.server.ts");
    await learnFromDecision(ctx, currency, current.note, { categoryId: patch.categoryId ?? null, payeeName: patch.payee ?? null });
  }
  await audit(ctx, "transaction.update", "event", id, patch);
  return getTransaction(ctx, currency, id);
}
function rebuildInput(current: TransactionView, patch: TransactionPatch): NewTransaction {
  const date = patch.date ?? current.date;
  const note = patch.note ?? current.note;
  const payee = patch.payee === undefined ? current.payee?.name : (patch.payee ?? undefined);
  const amountMinor = patch.amountMinor ?? current.amountMinor;
  const splits = patch.splits ?? (patch.amountMinor !== undefined && current.splits.length > 1 ? undefined : current.splits.map((s) => ({ categoryId: s.categoryId, amountMinor: s.amountMinor, component: s.component === "interest" || s.component === "fee" ? s.component : undefined })));
  const categoryId = patch.categoryId ?? current.categoryId ?? undefined;
  const accountId = patch.accountId ?? current.accountId!;
  const counter = patch.counterAccountId ?? current.counterAccountId ?? undefined;
  switch (current.kind) {
    case "expense":
    case "income":
      return splits && splits.length > 1 && (patch.splits !== undefined || patch.amountMinor === undefined)
        ? { kind: current.kind, accountId, splits, date, note, payee } as NewTransaction
        : { kind: current.kind, accountId, amountMinor, categoryId: patch.categoryId ?? splits?.[0]?.categoryId ?? categoryId, date, note, payee } as NewTransaction;
    case "refund":
      return { kind: "refund", accountId, amountMinor, categoryId, date, note, payee };
    case "transfer":
    case "card_payment":
      return { kind: "transfer", fromAccountId: accountId, toAccountId: counter!, amountMinor, date, note, payee };
    case "loan_borrowing":
      return { kind: "loan_borrowing", loanAccountId: counter!, toAccountId: accountId, amountMinor, date, note, payee };
    case "loan_payment": {
      const principal = current.splits.find((s) => s.component === "principal")?.amountMinor ?? 0;
      const interest = current.splits.find((s) => s.component === "interest");
      const fee = current.splits.find((s) => s.component === "fee");
      if (patch.emiMinor !== undefined && patch.principalMinor === undefined && patch.interestMinor === undefined) {
        return { kind: "loan_payment", fromAccountId: accountId, loanAccountId: counter!, emiMinor: patch.emiMinor, confirmedPrincipalMinor: patch.confirmedPrincipalMinor, confirmedInterestMinor: patch.confirmedInterestMinor, feeMinor: patch.feeMinor ?? 0, interestCategoryId: interest?.categoryId, feeCategoryId: fee?.categoryId, date, note, payee };
      }
      if (patch.principalMinor !== undefined || patch.interestMinor !== undefined || patch.feeMinor !== undefined) {
        return {
          kind: "loan_payment",
          fromAccountId: accountId,
          loanAccountId: counter!,
          principalMinor: patch.principalMinor ?? principal,
          interestMinor: patch.interestMinor ?? interest?.amountMinor,
          feeMinor: patch.feeMinor ?? fee?.amountMinor,
          interestCategoryId: interest?.categoryId,
          feeCategoryId: fee?.categoryId,
          date,
          note,
          payee,
        };
      }
      const scaled = patch.amountMinor !== undefined && patch.amountMinor !== current.amountMinor ? patch.amountMinor - (interest?.amountMinor ?? 0) - (fee?.amountMinor ?? 0) : principal;
      if (scaled < 0) fail("invalid_amount", "The new amount is smaller than the interest and fee parts.");
      return { kind: "loan_payment", fromAccountId: accountId, loanAccountId: counter!, principalMinor: scaled, interestMinor: interest?.amountMinor, feeMinor: fee?.amountMinor, interestCategoryId: interest?.categoryId, feeCategoryId: fee?.categoryId, date, note, payee };
    }
    default:
      return fail("invalid_args", `Entries of kind ${current.kind} cannot be edited this way.`);
  }
}

// ---------- reading ----------
const LIVE_EVENT_SQL = "e.event_kind<>'reversal' AND NOT EXISTS (SELECT 1 FROM tally_journal_events r WHERE r.owner_id=e.owner_id AND r.currency=e.currency AND r.related_event_id=e.id AND r.event_kind='reversal')";
const UNCATEGORISED_POSTING_SQL = (param: string) =>
  `EXISTS (SELECT 1 FROM tally_journal_postings p WHERE p.owner_id=e.owner_id AND p.currency=e.currency AND p.event_id=e.id AND p.category_id = ANY(${param}::text[]))`;

export async function countUncategorised(ctx: Ctx, currency: Currency): Promise<number> {
  const r = await ctx.db.query(
    `SELECT count(*) AS n FROM tally_journal_events e WHERE e.owner_id=$1 AND e.currency=$2 AND ${LIVE_EVENT_SQL} AND ${UNCATEGORISED_POSTING_SQL("$3")}`,
    [ctx.owner, currency, [...UNCATEGORISED_CATEGORY_IDS]],
  );
  return num(r.rows[0].n);
}

export type TransactionFilter = { accountId?: string; categoryId?: string; kind?: string; from?: string; to?: string; q?: string; payeeId?: string; minMinor?: number; maxMinor?: number; includeReversed?: boolean; uncategorised?: boolean; source?: string; limit?: number; offset?: number };
export async function listTransactions(ctx: Ctx, currency: Currency, f: TransactionFilter = {}) {
  const where: string[] = ["e.owner_id=$1", "e.currency=$2"];
  const params: unknown[] = [ctx.owner, currency];
  const add = (sql: string, value: unknown) => { params.push(value); return sql.replace("?", `$${params.length}`); };
  if (!f.includeReversed) where.push(LIVE_EVENT_SQL);
  if (f.accountId) where.push(add("(EXISTS (SELECT 1 FROM tally_journal_postings p WHERE p.owner_id=e.owner_id AND p.currency=e.currency AND p.event_id=e.id AND p.financial_account_id=?) OR e.document->>'loanAccountId'=$" + (params.length + 1) + "::text)", f.accountId));
  if (f.categoryId) where.push(add("EXISTS (SELECT 1 FROM tally_journal_postings p WHERE p.owner_id=e.owner_id AND p.currency=e.currency AND p.event_id=e.id AND p.category_id=?)", f.categoryId));
  if (f.uncategorised) where.push(add(UNCATEGORISED_POSTING_SQL("?"), [...UNCATEGORISED_CATEGORY_IDS]));
  if (f.kind) where.push(add("e.event_kind=?", f.kind));
  if (f.source) where.push(add("e.source=?", f.source));
  if (f.from) where.push(add("e.effective_date>=?", f.from));
  if (f.to) where.push(add("e.effective_date<=?", f.to));
  if (f.payeeId) where.push(add("e.payee_id=?", f.payeeId));
  if (f.q?.trim()) where.push(add("(e.note ILIKE '%'||?||'%' OR EXISTS (SELECT 1 FROM tally_payees py WHERE py.owner_id=e.owner_id AND py.currency=e.currency AND py.id=e.payee_id AND py.name ILIKE '%'||$" + (params.length + 1) + "||'%'))", f.q.trim()));
  const amountExpr = "(SELECT sum(p.amount_minor) FROM tally_journal_postings p WHERE p.owner_id=e.owner_id AND p.currency=e.currency AND p.event_id=e.id AND p.side='debit')";
  if (f.minMinor !== undefined) where.push(add(`${amountExpr}>=?`, f.minMinor));
  if (f.maxMinor !== undefined) where.push(add(`${amountExpr}<=?`, f.maxMinor));
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 500);
  const offset = Math.max(f.offset ?? 0, 0);
  const countSql = `SELECT count(*) AS n, coalesce(sum(CASE WHEN e.event_kind='income' AND ${LIVE_EVENT_SQL} THEN ${amountExpr} ELSE 0 END),0) AS income, coalesce(sum(CASE WHEN e.event_kind='expense' AND ${LIVE_EVENT_SQL} THEN ${amountExpr} WHEN e.event_kind='refund' AND ${LIVE_EVENT_SQL} THEN -${amountExpr} ELSE 0 END),0) AS expense FROM tally_journal_events e WHERE ${where.join(" AND ")}`;
  const totals = await ctx.db.query(countSql, params);
  const idsSql = `SELECT e.id FROM tally_journal_events e WHERE ${where.join(" AND ")} ORDER BY e.effective_date DESC, e.created_at DESC, e.id LIMIT ${limit} OFFSET ${offset}`;
  const ids = (await ctx.db.query(idsSql, params)).rows.map((r) => r.id as string);
  const items = await loadEvents(ctx, currency, ids);
  return { items, total: num(totals.rows[0].n), incomeMinor: num(totals.rows[0].income), expenseMinor: num(totals.rows[0].expense), limit, offset };
}
export async function getTransaction(ctx: Ctx, currency: Currency, id: string) {
  const [event] = await loadEvents(ctx, currency, [id]);
  return event ?? notFound("Transaction");
}
export async function loadEvents(ctx: Ctx, currency: Currency, ids: string[]): Promise<TransactionView[]> {
  if (!ids.length) return [];
  const events = await ctx.db.query(
    `SELECT e.id, e.effective_date::text AS date, e.event_kind AS kind, e.note, e.payee_id, e.source, e.source_fingerprint, e.import_row_id, e.related_event_id, e.created_at, e.document->>'loanAccountId' AS loan_account_id,
       py.name AS payee_name,
       (SELECT r.id FROM tally_journal_events r WHERE r.owner_id=e.owner_id AND r.currency=e.currency AND r.related_event_id=e.id AND r.event_kind='reversal' LIMIT 1) AS reversed_by
     FROM tally_journal_events e LEFT JOIN tally_payees py ON py.owner_id=e.owner_id AND py.currency=e.currency AND py.id=e.payee_id
     WHERE e.owner_id=$1 AND e.currency=$2 AND e.id = ANY($3::uuid[])`,
    [ctx.owner, currency, ids],
  );
  const postings = await ctx.db.query(
    `SELECT p.event_id, p.ordinal, p.financial_account_id, p.role, p.category_id, p.component, p.side, p.amount_minor FROM tally_journal_postings p WHERE p.owner_id=$1 AND p.currency=$2 AND p.event_id = ANY($3::uuid[]) ORDER BY p.event_id, p.ordinal`,
    [ctx.owner, currency, ids],
  );
  const docs = new Map((await accountDocs(ctx, currency)).map((d) => [d.id, d]));
  const cats = await categoryMap(ctx);
  const byEvent = new Map<string, any[]>();
  for (const p of postings.rows) {
    if (!byEvent.has(p.event_id)) byEvent.set(p.event_id, []);
    byEvent.get(p.event_id)!.push(p);
  }
  const order = new Map(ids.map((id, i) => [id, i]));
  return events.rows
    .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    .map((e) => {
      const ps = (byEvent.get(e.id) ?? []).map((p) => ({ accountId: p.financial_account_id as string | null, role: p.role as string | null, categoryId: p.category_id as string | null, component: p.component as string | null, side: p.side as "debit" | "credit", amountMinor: num(p.amount_minor) }));
      const accountPostings = ps.filter((p) => p.accountId);
      const rolePostings = ps.filter((p) => p.role === "income" || p.role === "expense");
      // Signed effect on each account's displayed balance.
      const effects = accountPostings.map((p) => {
        const doc = docs.get(p.accountId!);
        const liability = doc ? isLiability(doc.type) : false;
        const sign = (p.side === "debit") !== liability ? 1 : -1;
        return { ...p, effect: sign * p.amountMinor, doc };
      });
      let primary: (typeof effects)[number] | undefined = effects[0];
      let counter: (typeof effects)[number] | undefined = effects[1];
      const kind = e.kind as string;
      if (kind === "transfer" || kind === "card_payment" || kind === "loan_payment") {
        primary = effects.find((x) => x.doc && !isLiability(x.doc.type) && x.effect < 0) ?? effects[0];
        counter = effects.find((x) => x !== primary);
      } else if (kind === "loan_borrowing") {
        primary = effects.find((x) => x.doc && !isLiability(x.doc.type)) ?? effects[0];
        counter = effects.find((x) => x !== primary);
      }
      const associatedLoan = e.loan_account_id ? docs.get(e.loan_account_id as string) : undefined;
      if (kind === "reversal" && associatedLoan) {
        primary = effects.find((x) => x.doc?.type !== "loan") ?? effects[0];
        counter = effects.find((x) => x.doc?.type === "loan");
      }
      if (associatedLoan && (!counter || counter.doc?.type !== "loan")) {
        counter = { accountId: associatedLoan.id, role: null, categoryId: null, component: null, side: kind === "reversal" ? "credit" : "debit", amountMinor: 0, effect: 0, doc: associatedLoan };
      }
      let amount: number;
      if (rolePostings.length && kind !== "loan_payment") amount = sumMinor(rolePostings.map((p) => p.amountMinor));
      else amount = primary ? Math.abs(primary.effect) : sumMinor(ps.filter((p) => p.side === "debit").map((p) => p.amountMinor));
      const splits: Split[] = rolePostings.map((p) => ({ categoryId: p.categoryId!, categoryName: cats.get(p.categoryId!)?.name, amountMinor: p.amountMinor, ...(p.component ? { component: p.component as any } : {}) }));
      const principalPosting = effects.find((x) => x.doc?.type === "loan" && (!e.loan_account_id || x.accountId === e.loan_account_id));
      if (kind === "loan_payment" && principalPosting?.amountMinor) splits.unshift({ categoryId: "", categoryName: "Principal", amountMinor: principalPosting.amountMinor, component: "principal" });
      return {
        id: e.id, date: e.date, kind, note: e.note ?? "", currency,
        payee: e.payee_id ? { id: e.payee_id, name: e.payee_name } : null,
        amountMinor: amount, loanAccountId: (e.loan_account_id as string | null) ?? (kind === "loan_payment" && counter?.doc?.type === "loan" ? counter.accountId : null),
        accountId: primary?.accountId ?? null, accountName: primary?.doc?.name ?? null, accountType: primary?.doc?.type ?? null,
        counterAccountId: counter?.accountId ?? null, counterAccountName: counter?.doc?.name ?? null, counterAccountType: counter?.doc?.type ?? null,
        categoryId: rolePostings[0]?.categoryId ?? null, categoryName: rolePostings[0]?.categoryId ? (cats.get(rolePostings[0].categoryId)?.name ?? null) : null,
        splits,
        source: e.source, importRowId: e.import_row_id, fingerprint: e.source_fingerprint, createdAt: new Date(e.created_at).toISOString(),
        reversed: !!e.reversed_by, reversedBy: e.reversed_by, reversalOf: kind === "reversal" ? e.related_event_id : null,
        postings: ps,
      };
    });
}
/** Entries on the same account with the same amount within ±days: candidates for a duplicate warning. */
export async function findSimilar(ctx: Ctx, currency: Currency, probe: { accountId: string; amountMinor: number; date: string; days?: number; excludeId?: string }) {
  const days = probe.days ?? 3;
  const r = await ctx.db.query(
    `SELECT e.id FROM tally_journal_events e
     WHERE e.owner_id=$1 AND e.currency=$2 AND e.event_kind<>'reversal' AND e.effective_date BETWEEN ($3::date - $4::int) AND ($3::date + $4::int)
       AND ($6::uuid IS NULL OR e.id<>$6)
       AND NOT EXISTS (SELECT 1 FROM tally_journal_events r WHERE r.owner_id=e.owner_id AND r.currency=e.currency AND r.related_event_id=e.id AND r.event_kind='reversal')
       AND EXISTS (SELECT 1 FROM tally_journal_postings p WHERE p.owner_id=e.owner_id AND p.currency=e.currency AND p.event_id=e.id AND p.financial_account_id=$5 AND p.amount_minor=$7)
     ORDER BY abs(e.effective_date - $3::date) LIMIT 5`,
    [ctx.owner, currency, probe.date, days, probe.accountId, probe.excludeId ?? null, probe.amountMinor],
  );
  return loadEvents(ctx, currency, r.rows.map((x) => x.id));
}
export async function bulkCategorise(ctx: Ctx, currency: Currency, ids: string[], categoryId: string, learn = false) {
  let updated = 0;
  for (const id of ids) {
    await updateTransaction(ctx, currency, id, { categoryId }, { learn });
    updated += 1;
  }
  return { updated };
}
export { nullableNum, REFUND_INCOME };
