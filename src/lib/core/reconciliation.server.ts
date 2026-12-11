import { randomUUID } from "node:crypto";
import type { Ctx } from "./db.server.ts";
import { audit, num } from "./db.server.ts";
import { fail } from "./errors.ts";
import { MAX_MINOR, type Currency } from "./money.ts";
import { addDays, isISODate, todayISO } from "./dates.ts";
import {
  createTransaction,
  isLiability,
  listAccounts,
  postReconciliationAdjustment,
  requireAccount,
  setOpeningBalance,
  type AccountView,
} from "./ledger.server.ts";
import { OTHER_INCOME, UNCATEGORISED_EXPENSE } from "./defaults.ts";
import {
  diagnoseDiscrepancies,
  type ReconcileAccountInput,
  type ReconcileDraftImport,
  type ReconcileRecentTx,
  type ReconciliationDiagnosis,
} from "./reconciliation.ts";

export type ReconciliationCheckpoint = {
  id: string;
  accountId: string;
  accountName: string;
  asOf: string;
  expectedMinor: number;
  ledgerMinor: number;
  differenceMinor: number;
  resolution: "matched" | "opening_adjusted" | "adjustment_posted" | "transaction_added" | "valuation_updated" | "deferred";
  eventId: string | null;
  note: string;
  createdAt: string;
};

export async function diagnoseReconciliation(
  ctx: Ctx,
  currency: Currency,
  input: { asOf?: string; balances: Array<{ accountId: string; actualBalanceMinor: number }> },
): Promise<ReconciliationDiagnosis> {
  const asOf = input.asOf ?? todayISO();
  if (!isISODate(asOf)) fail("invalid_date", "Reconciliation date must be YYYY-MM-DD.");
  if (!input.balances.length) fail("invalid_args", "Enter at least one account balance to reconcile.");

  const allAccounts = await listAccounts(ctx, currency, { asOf, includeArchived: true });
  const byId = new Map<string, AccountView>(allAccounts.map((a) => [a.id, a]));
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const b of input.balances) {
    if (seen.has(b.accountId)) fail("invalid_args", "Pass each account at most once.");
    seen.add(b.accountId);
    if (!byId.has(b.accountId)) fail("not_found", "Account not found.", 404);
    if (!Number.isSafeInteger(b.actualBalanceMinor) || Math.abs(b.actualBalanceMinor) > MAX_MINOR) {
      fail("invalid_amount", "Actual balance is out of range.");
    }
    ids.push(b.accountId);
  }

  // Earliest non-opening transaction date per account (for setting missing opening date safely before first tx)
  const earliestRes = await ctx.db.query(
    `SELECT p.financial_account_id AS account_id, min(e.effective_date)::text AS earliest
     FROM tally_journal_postings p
     JOIN tally_journal_events e ON e.owner_id=p.owner_id AND e.currency=p.currency AND e.id=p.event_id
     WHERE p.owner_id=$1 AND p.currency=$2 AND p.financial_account_id=ANY($3::uuid[])
       AND e.event_kind NOT IN ('opening','opening_correction','reversal')
     GROUP BY 1`,
    [ctx.owner, currency, ids],
  );
  const earliestByAcc = new Map<string, string>(earliestRes.rows.map((r) => [r.account_id as string, String(r.earliest).slice(0, 10)]));

  // Holdings count per investment account
  const holdRes = await ctx.db.query(
    `SELECT account_id, count(*) AS n FROM tally_holdings WHERE owner_id=$1 AND currency=$2 AND NOT archived AND account_id=ANY($3::uuid[]) GROUP BY 1`,
    [ctx.owner, currency, ids],
  );
  const holdingsCountByAcc = new Map<string, number>(holdRes.rows.map((r) => [r.account_id as string, num(r.n)]));

  // Loan terms EMI per loan account
  const loanRes = await ctx.db.query(
    `SELECT account_id, emi_minor FROM tally_loan_terms WHERE owner_id=$1 AND currency=$2 AND account_id=ANY($3::uuid[])`,
    [ctx.owner, currency, ids],
  );
  const loanEmiByAcc = new Map<string, number>(loanRes.rows.map((r) => [r.account_id as string, num(r.emi_minor)]));

  // Recent live transactions (last 60 days up to asOf) for duplicate detection
  const recentFrom = addDays(asOf, -60);
  const txRes = await ctx.db.query(
    `SELECT e.id, e.effective_date::text AS date, e.event_kind AS kind, e.note, py.name AS payee_name,
       p.financial_account_id AS account_id,
       sum(CASE WHEN p.side='debit' THEN p.amount_minor ELSE -p.amount_minor END) AS net
     FROM tally_journal_events e
     JOIN tally_journal_postings p ON p.owner_id=e.owner_id AND p.currency=e.currency AND p.event_id=e.id
     LEFT JOIN tally_payees py ON py.owner_id=e.owner_id AND py.currency=e.currency AND py.id=e.payee_id
     WHERE e.owner_id=$1 AND e.currency=$2 AND p.financial_account_id=ANY($3::uuid[])
       AND e.effective_date BETWEEN $4::date AND $5::date
       AND e.event_kind NOT IN ('opening','opening_correction','reversal','reconciliation')
       AND NOT EXISTS (
         SELECT 1 FROM tally_journal_events r
         WHERE r.owner_id=e.owner_id AND r.currency=e.currency AND r.related_event_id=e.id AND r.event_kind='reversal' AND r.effective_date<=$5::date
       )
     GROUP BY e.id, e.effective_date, e.event_kind, e.note, py.name, p.financial_account_id`,
    [ctx.owner, currency, ids, recentFrom, asOf],
  );
  const recentTransactions: ReconcileRecentTx[] = txRes.rows.map((r) => {
    const acc = byId.get(r.account_id as string)!;
    const net = num(r.net);
    const signedEffectMinor = acc.liability ? -net : net;
    return {
      id: r.id as string,
      date: r.date as string,
      kind: r.kind as string,
      accountId: r.account_id as string,
      amountMinor: Math.abs(signedEffectMinor),
      signedEffectMinor,
      label: (r.payee_name as string | null) || (r.note as string) || (r.kind as string),
    };
  });

  // Pending draft imports for these accounts
  const draftRes = await ctx.db.query(
    `SELECT i.id, i.account_id, f.name AS file_name,
       count(*) FILTER (WHERE r.status='new') AS new_count,
       count(*) FILTER (WHERE r.status='error') AS error_count,
       coalesce(sum(CASE WHEN r.status='new' THEN r.movement_minor ELSE 0 END), 0) AS net_new
     FROM tally_imports i
     LEFT JOIN tally_source_files f ON f.owner_id=i.owner_id AND f.currency=i.currency AND f.id=i.file_id
     LEFT JOIN tally_import_rows r ON r.owner_id=i.owner_id AND r.currency=i.currency AND r.import_id=i.id
     WHERE i.owner_id=$1 AND i.currency=$2 AND i.status='draft' AND i.account_id=ANY($3::uuid[])
     GROUP BY i.id, i.account_id, f.name`,
    [ctx.owner, currency, ids],
  );
  const draftImports: ReconcileDraftImport[] = draftRes.rows.map((r) => ({
    id: r.id as string,
    accountId: r.account_id as string,
    fileName: (r.file_name as string | null) ?? null,
    newCount: num(r.new_count),
    errorCount: num(r.error_count),
    netNewMinor: num(r.net_new),
  }));

  const accountInputs: ReconcileAccountInput[] = input.balances.map((b) => {
    const acc = byId.get(b.accountId)!;
    return {
      accountId: acc.id,
      name: acc.name,
      type: acc.type,
      liability: acc.liability,
      ledgerMinor: acc.balanceMinor,
      actualMinor: b.actualBalanceMinor,
      marketValueMinor: acc.marketValueMinor,
      holdingsCount: holdingsCountByAcc.get(acc.id) ?? 0,
      opening: acc.opening ? { date: acc.opening.date, balanceMinor: acc.opening.balanceMinor } : null,
      earliestTxDate: earliestByAcc.get(acc.id) ?? null,
      loanEmiMinor: loanEmiByAcc.get(acc.id) ?? null,
    };
  });

  return diagnoseDiscrepancies({ asOf, accounts: accountInputs, recentTransactions, draftImports });
}

export type ReconciliationApplyItem = {
  accountId: string;
  actualBalanceMinor: number;
  action: "confirm_matched" | "adjust_opening" | "post_adjustment" | "record_expense" | "record_income" | "defer";
  categoryId?: string;
  note?: string;
};

export async function applyReconciliation(
  ctx: Ctx,
  currency: Currency,
  input: { asOf?: string; items: ReconciliationApplyItem[] },
) {
  const asOf = input.asOf ?? todayISO();
  if (!isISODate(asOf)) fail("invalid_date", "Reconciliation date must be YYYY-MM-DD.");
  if (!input.items.length) fail("invalid_args", "Provide at least one account to reconcile.");

  const allAccounts = await listAccounts(ctx, currency, { asOf, includeArchived: true });
  const byId = new Map<string, AccountView>(allAccounts.map((a) => [a.id, a]));
  const applied: ReconciliationCheckpoint[] = [];

  const holdRes = await ctx.db.query(
    `SELECT account_id, count(*) AS n FROM tally_holdings WHERE owner_id=$1 AND currency=$2 AND NOT archived GROUP BY 1`,
    [ctx.owner, currency],
  );
  const holdingsCountByAcc = new Map<string, number>(holdRes.rows.map((r) => [r.account_id as string, num(r.n)]));

  for (const item of input.items) {
    const doc = await requireAccount(ctx, currency, item.accountId);
    const view = byId.get(item.accountId)!;
    const hasValuedHoldings = view.type === "investment" && (holdingsCountByAcc.get(item.accountId) ?? 0) > 0 && view.marketValueMinor !== null;
    const ledgerMinor = hasValuedHoldings ? view.marketValueMinor! : view.balanceMinor;
    const actualMinor = item.actualBalanceMinor;
    if (!Number.isSafeInteger(actualMinor) || Math.abs(actualMinor) > MAX_MINOR) {
      fail("invalid_amount", `Actual balance for ${doc.name} is out of range.`);
    }
    const diff = actualMinor - ledgerMinor;
    const liability = isLiability(doc.type);
    let eventId: string | null = null;
    let resolution: ReconciliationCheckpoint["resolution"];

    if (hasValuedHoldings && item.action !== "confirm_matched" && item.action !== "defer") {
      fail("invalid_args", `${doc.name} tracks individual holdings. Update holding valuations instead of posting a ledger adjustment.`);
    }

    if (item.action === "confirm_matched") {
      if (diff !== 0) {
        fail("balance_mismatch", `${doc.name} still differs from the ledger by ${diff} minor units. Refresh diagnostics before confirming.`, 409);
      }
      resolution = "matched";
    } else if (item.action === "defer") {
      resolution = "deferred";
    } else if (diff === 0) {
      resolution = "matched";
    } else if (item.action === "adjust_opening") {
      if (doc.opening && asOf < doc.opening.date) {
        fail("invalid_date", `Cannot adjust opening balance of ${doc.name} for a date earlier than its opening date (${doc.opening.date}).`);
      }
      let openDate = doc.opening?.date ?? asOf;
      if (!doc.opening) {
        const earliestRes = await ctx.db.query(
          `SELECT min(e.effective_date)::text AS earliest
           FROM tally_journal_postings p JOIN tally_journal_events e ON e.owner_id=p.owner_id AND e.currency=p.currency AND e.id=p.event_id
           WHERE p.owner_id=$1 AND p.currency=$2 AND p.financial_account_id=$3 AND e.event_kind NOT IN ('opening','opening_correction','reversal')`,
          [ctx.owner, currency, item.accountId],
        );
        const earliest = earliestRes.rows[0]?.earliest ? String(earliestRes.rows[0].earliest).slice(0, 10) : null;
        if (earliest && earliest <= asOf) openDate = addDays(earliest, -1);
      }
      const nextOpeningMinor = (doc.opening?.balanceMinor ?? 0) + diff;
      await setOpeningBalance(ctx, currency, item.accountId, openDate, nextOpeningMinor);
      resolution = "opening_adjusted";
    } else if (item.action === "post_adjustment") {
      const tx = await postReconciliationAdjustment(
        ctx,
        currency,
        item.accountId,
        asOf,
        diff,
        item.note?.trim() || `Balance reconciliation (${doc.name})`,
      );
      eventId = tx.id;
      resolution = "adjustment_posted";
    } else if (item.action === "record_expense" || item.action === "record_income") {
      if (doc.type === "loan" || doc.type === "investment") {
        fail("invalid_args", `Use balance adjustment or a dedicated transaction for ${doc.type} account ${doc.name}.`);
      }
      const cashDelta = liability ? -diff : diff;
      if (item.action === "record_expense") {
        if (cashDelta >= 0) fail("invalid_args", `${doc.name} needs an inflow/reduction, not an expense.`);
        const tx = await createTransaction(
          ctx,
          currency,
          {
            kind: "expense",
            accountId: item.accountId,
            amountMinor: Math.abs(cashDelta),
            categoryId: item.categoryId ?? UNCATEGORISED_EXPENSE,
            date: asOf,
            note: item.note?.trim() || "Unrecorded expense (balance reconciliation)",
          },
          { source: "reconciliation" },
        );
        eventId = tx.id;
      } else {
        if (cashDelta <= 0) fail("invalid_args", `${doc.name} needs an outflow/charge, not income.`);
        const tx = await createTransaction(
          ctx,
          currency,
          liability
            ? {
                kind: "refund",
                accountId: item.accountId,
                amountMinor: Math.abs(cashDelta),
                categoryId: item.categoryId ?? UNCATEGORISED_EXPENSE,
                date: asOf,
                note: item.note?.trim() || "Unrecorded refund/credit (balance reconciliation)",
              }
            : {
                kind: "income",
                accountId: item.accountId,
                amountMinor: Math.abs(cashDelta),
                categoryId: item.categoryId ?? OTHER_INCOME,
                date: asOf,
                note: item.note?.trim() || "Unrecorded income (balance reconciliation)",
              },
          { source: "reconciliation" },
        );
        eventId = tx.id;
      }
      resolution = "transaction_added";
    } else {
      fail("invalid_args", `Unsupported reconciliation action "${item.action}".`);
    }

    const id = randomUUID();
    const note = (item.note ?? "").trim().slice(0, 500);
    await ctx.db.query(
      `INSERT INTO tally_balance_reconciliations(owner_id,currency,id,account_id,as_of,expected_minor,ledger_minor,difference_minor,resolution,event_id,note)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [ctx.owner, currency, id, item.accountId, asOf, actualMinor, ledgerMinor, diff, resolution, eventId, note],
    );
    applied.push({
      id,
      accountId: item.accountId,
      accountName: doc.name,
      asOf,
      expectedMinor: actualMinor,
      ledgerMinor,
      differenceMinor: diff,
      resolution,
      eventId,
      note,
      createdAt: new Date().toISOString(),
    });
  }

  await audit(ctx, "reconciliation.apply", "reconciliation", null, { asOf, count: applied.length });
  return { asOf, applied };
}

export async function listReconciliations(
  ctx: Ctx,
  currency: Currency,
  opts: { accountId?: string; limit?: number } = {},
) {
  const limit = Math.min(opts.limit ?? 50, 200);
  const res = await ctx.db.query(
    `SELECT r.*, a.document->>'name' AS account_name
     FROM tally_balance_reconciliations r
     JOIN tally_financial_accounts a ON a.owner_id=r.owner_id AND a.currency=r.currency AND a.id=r.account_id
     WHERE r.owner_id=$1 AND r.currency=$2 ${opts.accountId ? "AND r.account_id=$4" : "AND $4::uuid IS NULL"}
     ORDER BY r.as_of DESC, r.created_at DESC
     LIMIT $3`,
    [ctx.owner, currency, limit, opts.accountId ?? null],
  );
  const items: ReconciliationCheckpoint[] = res.rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    accountName: r.account_name ?? "",
    asOf: String(r.as_of).slice(0, 10),
    expectedMinor: num(r.expected_minor),
    ledgerMinor: num(r.ledger_minor),
    differenceMinor: num(r.difference_minor),
    resolution: r.resolution,
    eventId: r.event_id ?? null,
    note: r.note ?? "",
    createdAt: new Date(r.created_at).toISOString(),
  }));

  const latestByAccount: Record<string, ReconciliationCheckpoint> = {};
  for (const item of items) {
    if (!latestByAccount[item.accountId]) latestByAccount[item.accountId] = item;
  }
  return { items, latestByAccount };
}
