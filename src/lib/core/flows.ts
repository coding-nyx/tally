import { daysBetween } from "./dates.ts";
import { merchantKey, titleCase } from "./text.ts";

export type MoneyFlowKind = "transfer_chain" | "pass_through" | "investment_route" | "reimbursement" | "other";
export type MoneyFlowStatus = "open" | "settled" | "archived";
export type MoneyFlowLinkRole = "source" | "hop" | "destination" | "return";

export type FlowEventSnapshot = {
  id: string;
  date: string;
  kind: string;
  note: string;
  amountMinor: number;
  reversed: boolean;
  payeeName: string | null;
  accountId: string | null;
  accountName: string | null;
  accountType: string | null;
  counterAccountId: string | null;
  counterAccountName: string | null;
  counterAccountType: string | null;
  categoryId: string | null;
  categoryName: string | null;
  splits: Array<{ categoryId: string; categoryName?: string; amountMinor: number; component?: string }>;
};

export type ResolvedFlowLink = {
  id: string;
  flowId: string;
  eventId: string;
  parentLinkId: string | null;
  role: MoneyFlowLinkRole;
  allocatedMinor: number | null;
  effectiveMinor: number;
  stepOrder: number;
  note: string;
  event: FlowEventSnapshot | null;
};

export type MoneyFlowSummary = {
  sourceMinor: number;
  hopMinor: number;
  destinationMinor: number;
  returnedMinor: number;
  resolvedOutMinor: number;
  remainingMinor: number;
  progressPct: number;
  settlementDirection: "to_return" | "to_receive" | "to_deploy" | "settled";
  hasReversedLinks: boolean;
  stepCount: number;
};

export type FlowNodeGroup = "source" | "account" | "destination";
export type FlowGraphNode = {
  id: string;
  label: string;
  group: FlowNodeGroup;
  nodeType: string;
  totalMinor: number;
  inMinor: number;
  outMinor: number;
  color?: string | null;
};

export type FlowGraphEdge = {
  id: string;
  fromId: string;
  toId: string;
  fromLabel: string;
  toLabel: string;
  amountMinor: number;
  count: number;
  kinds: string[];
  eventIds: string[];
  internal: boolean;
};

export type AccountFlowSummary = {
  accountId: string;
  name: string;
  type: string;
  inflowMinor: number;
  outflowMinor: number;
  internalInMinor: number;
  internalOutMinor: number;
  netMinor: number;
};

export type MoneyFlowGraph = {
  from: string;
  to: string;
  nodes: FlowGraphNode[];
  edges: FlowGraphEdge[];
  internalTransfers: FlowGraphEdge[];
  accountSummaries: AccountFlowSummary[];
  totals: {
    inflowMinor: number;
    outflowMinor: number;
    internalTransferMinor: number;
    investmentContributionMinor: number;
    debtPaymentMinor: number;
    netRetainedMinor: number;
  };
};

export type SuggestedFlowLink = {
  eventId: string;
  parentIndex: number | null;
  role: MoneyFlowLinkRole;
  allocatedMinor?: number;
  date: string;
  label: string;
  amountMinor: number;
};

export type FlowSuggestion = {
  key: string;
  kind: MoneyFlowKind;
  title: string;
  counterparty: string | null;
  excludeFromPnl: boolean;
  totalMinor: number;
  remainingMinor: number;
  reason: string;
  links: SuggestedFlowLink[];
};

export function evaluateMoneyFlow(
  flow: { kind: MoneyFlowKind; status: MoneyFlowStatus },
  links: ResolvedFlowLink[],
): MoneyFlowSummary {
  const live = links.filter((l) => l.event && !l.event.reversed);
  const hasReversedLinks = links.some((l) => !l.event || l.event.reversed);

  const sourceMinor = live.filter((l) => l.role === "source").reduce((s, l) => s + l.effectiveMinor, 0);
  const hopMinor = live.filter((l) => l.role === "hop").reduce((s, l) => s + l.effectiveMinor, 0);
  const destinationMinor = live.filter((l) => l.role === "destination").reduce((s, l) => s + l.effectiveMinor, 0);
  const returnedMinor = live.filter((l) => l.role === "return").reduce((s, l) => s + l.effectiveMinor, 0);

  const isReturnBased = flow.kind === "pass_through" || flow.kind === "reimbursement";
  const resolvedOutMinor = isReturnBased ? returnedMinor + destinationMinor : destinationMinor + returnedMinor;
  const baseline = sourceMinor > 0 ? sourceMinor : hopMinor;
  const remainingMinor = Math.max(0, baseline - resolvedOutMinor);
  const progressPct = baseline > 0 ? Math.min(100, Math.round((resolvedOutMinor / baseline) * 100)) : 0;

  let settlementDirection: MoneyFlowSummary["settlementDirection"] = "settled";
  if (remainingMinor > 0) {
    if (flow.kind === "pass_through") settlementDirection = "to_return";
    else if (flow.kind === "reimbursement") settlementDirection = "to_receive";
    else settlementDirection = "to_deploy";
  }

  return {
    sourceMinor,
    hopMinor,
    destinationMinor,
    returnedMinor,
    resolvedOutMinor,
    remainingMinor,
    progressPct,
    settlementDirection,
    hasReversedLinks,
    stepCount: live.length,
  };
}

export function buildMoneyFlowGraph(
  events: FlowEventSnapshot[],
  accounts: Array<{ id: string; name: string; type: string; color?: string | null }>,
  categories: Map<string, { name: string; color?: string | null }>,
  from: string,
  to: string,
): MoneyFlowGraph {
  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const nodeMap = new Map<string, FlowGraphNode>();
  const edgeMap = new Map<string, FlowGraphEdge>();
  const accFlow = new Map<string, AccountFlowSummary>();

  const ensureAccSummary = (id: string) => {
    let s = accFlow.get(id);
    if (!s) {
      const a = accMap.get(id);
      s = { accountId: id, name: a?.name ?? "Account", type: a?.type ?? "bank", inflowMinor: 0, outflowMinor: 0, internalInMinor: 0, internalOutMinor: 0, netMinor: 0 };
      accFlow.set(id, s);
    }
    return s;
  };

  const ensureNode = (id: string, label: string, group: FlowNodeGroup, nodeType: string, color?: string | null) => {
    let n = nodeMap.get(id);
    if (!n) {
      n = { id, label, group, nodeType, totalMinor: 0, inMinor: 0, outMinor: 0, color: color ?? null };
      nodeMap.set(id, n);
    }
    return n;
  };

  const addEdge = (
    fromNode: FlowGraphNode,
    toNode: FlowGraphNode,
    amountMinor: number,
    eventId: string,
    kind: string,
    internal: boolean,
  ) => {
    if (amountMinor <= 0 || fromNode.id === toNode.id) return;
    const key = `${fromNode.id}=>${toNode.id}${internal ? ":int" : ""}`;
    let e = edgeMap.get(key);
    if (!e) {
      e = { id: key, fromId: fromNode.id, toId: toNode.id, fromLabel: fromNode.label, toLabel: toNode.label, amountMinor: 0, count: 0, kinds: [], eventIds: [], internal };
      edgeMap.set(key, e);
    }
    e.amountMinor += amountMinor;
    e.count += 1;
    if (!e.kinds.includes(kind)) e.kinds.push(kind);
    if (!e.eventIds.includes(eventId)) e.eventIds.push(eventId);
    fromNode.outMinor += amountMinor;
    toNode.inMinor += amountMinor;
  };

  let inflowMinor = 0;
  let outflowMinor = 0;
  let internalTransferMinor = 0;
  let investmentContributionMinor = 0;
  let debtPaymentMinor = 0;

  for (const ev of events) {
    if (ev.reversed || ["opening", "opening_correction", "reconciliation", "reversal"].includes(ev.kind)) continue;

    if (ev.kind === "income") {
      if (!ev.accountId) continue;
      const acc = accMap.get(ev.accountId);
      const accNode = ensureNode(`acct:${ev.accountId}`, acc?.name ?? ev.accountName ?? "Account", "account", acc?.type ?? "bank", acc?.color);
      const splits = ev.splits.length ? ev.splits : [{ categoryId: ev.categoryId ?? "income:Other", categoryName: ev.categoryName ?? "Income", amountMinor: ev.amountMinor }];
      for (const sp of splits) {
        const cat = categories.get(sp.categoryId);
        const srcNode = ensureNode(`src:${sp.categoryId}`, cat?.name ?? sp.categoryName ?? "Income", "source", "income_category", cat?.color);
        addEdge(srcNode, accNode, sp.amountMinor, ev.id, ev.kind, false);
        inflowMinor += sp.amountMinor;
        ensureAccSummary(ev.accountId).inflowMinor += sp.amountMinor;
      }
    } else if (ev.kind === "expense") {
      if (!ev.accountId) continue;
      const acc = accMap.get(ev.accountId);
      const accNode = ensureNode(`acct:${ev.accountId}`, acc?.name ?? ev.accountName ?? "Account", "account", acc?.type ?? "bank", acc?.color);
      const splits = ev.splits.length ? ev.splits : [{ categoryId: ev.categoryId ?? "expense:Uncategorised", categoryName: ev.categoryName ?? "Expense", amountMinor: ev.amountMinor }];
      for (const sp of splits) {
        const cat = categories.get(sp.categoryId);
        const dstNode = ensureNode(`dst:${sp.categoryId}`, cat?.name ?? sp.categoryName ?? "Expense", "destination", "expense_category", cat?.color);
        addEdge(accNode, dstNode, sp.amountMinor, ev.id, ev.kind, false);
        outflowMinor += sp.amountMinor;
        ensureAccSummary(ev.accountId).outflowMinor += sp.amountMinor;
      }
    } else if (ev.kind === "refund") {
      if (!ev.accountId) continue;
      const acc = accMap.get(ev.accountId);
      const accNode = ensureNode(`acct:${ev.accountId}`, acc?.name ?? ev.accountName ?? "Account", "account", acc?.type ?? "bank", acc?.color);
      const srcNode = ensureNode("src:refunds", "Refunds & cashback", "source", "refund", "#5f7a2e");
      addEdge(srcNode, accNode, ev.amountMinor, ev.id, ev.kind, false);
      inflowMinor += ev.amountMinor;
      ensureAccSummary(ev.accountId).inflowMinor += ev.amountMinor;
    } else if (ev.kind === "transfer" || ev.kind === "card_payment") {
      if (!ev.accountId || !ev.counterAccountId) continue;
      const fromAcc = accMap.get(ev.accountId);
      const toAcc = accMap.get(ev.counterAccountId);
      const fromNode = ensureNode(`acct:${ev.accountId}`, fromAcc?.name ?? ev.accountName ?? "From", "account", fromAcc?.type ?? "bank", fromAcc?.color);

      if (toAcc?.type === "investment") {
        const dstNode = ensureNode(`dst:acct:${ev.counterAccountId}`, toAcc.name, "destination", "investment", toAcc.color);
        addEdge(fromNode, dstNode, ev.amountMinor, ev.id, ev.kind, false);
        investmentContributionMinor += ev.amountMinor;
      } else if (toAcc?.type === "loan") {
        const dstNode = ensureNode(`dst:acct:${ev.counterAccountId}`, toAcc.name, "destination", "loan", toAcc.color);
        addEdge(fromNode, dstNode, ev.amountMinor, ev.id, ev.kind, false);
        debtPaymentMinor += ev.amountMinor;
      } else if (ev.kind === "card_payment" || toAcc?.type === "credit_card") {
        const toNode = ensureNode(`acct:${ev.counterAccountId}`, toAcc?.name ?? ev.counterAccountName ?? "Card", "account", "credit_card", toAcc?.color);
        addEdge(fromNode, toNode, ev.amountMinor, ev.id, ev.kind, true);
        debtPaymentMinor += ev.amountMinor;
        internalTransferMinor += ev.amountMinor;
      } else {
        const toNode = ensureNode(`acct:${ev.counterAccountId}`, toAcc?.name ?? ev.counterAccountName ?? "To", "account", toAcc?.type ?? "bank", toAcc?.color);
        addEdge(fromNode, toNode, ev.amountMinor, ev.id, ev.kind, true);
        internalTransferMinor += ev.amountMinor;
      }
      ensureAccSummary(ev.accountId).internalOutMinor += ev.amountMinor;
      ensureAccSummary(ev.counterAccountId).internalInMinor += ev.amountMinor;
    } else if (ev.kind === "loan_borrowing") {
      if (!ev.accountId || !ev.counterAccountId) continue;
      const loanAcc = accMap.get(ev.counterAccountId);
      const bankAcc = accMap.get(ev.accountId);
      const srcNode = ensureNode(`src:loan:${ev.counterAccountId}`, `${loanAcc?.name ?? ev.counterAccountName ?? "Loan"} (disbursal)`, "source", "loan", loanAcc?.color);
      const bankNode = ensureNode(`acct:${ev.accountId}`, bankAcc?.name ?? ev.accountName ?? "Bank", "account", bankAcc?.type ?? "bank", bankAcc?.color);
      addEdge(srcNode, bankNode, ev.amountMinor, ev.id, ev.kind, false);
      inflowMinor += ev.amountMinor;
      ensureAccSummary(ev.accountId).inflowMinor += ev.amountMinor;
    } else if (ev.kind === "loan_payment") {
      if (!ev.accountId) continue;
      const bankAcc = accMap.get(ev.accountId);
      const bankNode = ensureNode(`acct:${ev.accountId}`, bankAcc?.name ?? ev.accountName ?? "Bank", "account", bankAcc?.type ?? "bank", bankAcc?.color);
      for (const sp of ev.splits) {
        if (sp.amountMinor <= 0) continue;
        if (sp.component === "principal" && ev.counterAccountId) {
          const loanAcc = accMap.get(ev.counterAccountId);
          const loanNode = ensureNode(`dst:acct:${ev.counterAccountId}`, loanAcc?.name ?? ev.counterAccountName ?? "Loan", "destination", "loan", loanAcc?.color);
          addEdge(bankNode, loanNode, sp.amountMinor, ev.id, ev.kind, false);
          debtPaymentMinor += sp.amountMinor;
          ensureAccSummary(ev.accountId).internalOutMinor += sp.amountMinor;
          ensureAccSummary(ev.counterAccountId).internalInMinor += sp.amountMinor;
        } else if (sp.categoryId) {
          const cat = categories.get(sp.categoryId);
          const dstNode = ensureNode(`dst:${sp.categoryId}`, cat?.name ?? sp.categoryName ?? "Loan cost", "destination", "expense_category", cat?.color);
          addEdge(bankNode, dstNode, sp.amountMinor, ev.id, ev.kind, false);
          outflowMinor += sp.amountMinor;
          ensureAccSummary(ev.accountId).outflowMinor += sp.amountMinor;
        }
      }
    }
  }

  for (const n of nodeMap.values()) {
    n.totalMinor = Math.max(n.inMinor, n.outMinor);
  }
  for (const s of accFlow.values()) {
    s.netMinor = s.inflowMinor + s.internalInMinor - s.outflowMinor - s.internalOutMinor;
  }

  const allEdges = [...edgeMap.values()].sort((a, b) => b.amountMinor - a.amountMinor);
  const edges = allEdges.filter((e) => !e.internal);
  const internalTransfers = allEdges.filter((e) => e.internal);
  const nodes = [...nodeMap.values()].sort((a, b) => b.totalMinor - a.totalMinor);
  const accountSummaries = [...accFlow.values()].sort((a, b) => Math.abs(b.netMinor) - Math.abs(a.netMinor));

  return {
    from,
    to,
    nodes,
    edges,
    internalTransfers,
    accountSummaries,
    totals: {
      inflowMinor,
      outflowMinor,
      internalTransferMinor,
      investmentContributionMinor,
      debtPaymentMinor,
      netRetainedMinor: inflowMinor - outflowMinor,
    },
  };
}

const NOISE_CATEGORIES = new Set([
  "expense:Groceries",
  "expense:Dining",
  "expense:Transport",
  "expense:Utilities",
  "expense:Subscriptions",
  "income:Pay",
]);

function nearEqual(a: number, b: number, pct = 0.02): boolean {
  return Math.abs(a - b) <= Math.max(500, Math.round(Math.max(a, b) * pct));
}

export function detectFlowSuggestions(
  events: FlowEventSnapshot[],
  linkedEventIds: Set<string>,
  dismissedKeys: Set<string>,
): FlowSuggestion[] {
  const live = events
    .filter((e) => !e.reversed && !linkedEventIds.has(e.id) && e.amountMinor > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  const suggestions: FlowSuggestion[] = [];
  const usedInSuggestion = new Set<string>();

  // 1. Multi-hop account -> account -> investment/account/loan chains (within 14 days)
  const transfers = live.filter((e) => (e.kind === "transfer" || e.kind === "card_payment" || e.kind === "loan_payment") && e.accountId && e.counterAccountId);

  for (const first of transfers) {
    if (usedInSuggestion.has(first.id)) continue;
    // Start only from non-investment/non-loan transfers into an intermediate bank/cash account
    if (first.counterAccountType === "investment" || first.counterAccountType === "loan" || first.counterAccountType === "credit_card") continue;

    const midAccountId = first.counterAccountId!;
    const followUps = transfers.filter(
      (t) =>
        t.id !== first.id &&
        !usedInSuggestion.has(t.id) &&
        t.accountId === midAccountId &&
        t.counterAccountId !== first.accountId &&
        t.date >= first.date &&
        daysBetween(first.date, t.date) <= 14,
    );
    if (!followUps.length) continue;

    // Try exact single follow-up first, else subset of up to 4 follow-ups summing to first.amountMinor
    let matched: FlowEventSnapshot[] = [];
    const exact = followUps.find((t) => nearEqual(t.amountMinor, first.amountMinor));
    if (exact) {
      matched = [exact];
    } else {
      // Greedy subset sum for splits (e.g. ₹1,00,000 -> ₹60,000 Zerodha + ₹40,000 PPF)
      let running = 0;
      const picked: FlowEventSnapshot[] = [];
      for (const cand of followUps) {
        if (picked.length >= 4) break;
        if (running + cand.amountMinor <= first.amountMinor + Math.max(500, Math.round(first.amountMinor * 0.02))) {
          running += cand.amountMinor;
          picked.push(cand);
          if (nearEqual(running, first.amountMinor)) {
            matched = picked;
            break;
          }
        }
      }
    }

    if (!matched.length) continue;
    const key = `chain:${first.id}:${matched.map((m) => m.id).join(",")}`;
    if (dismissedKeys.has(key)) continue;

    const toInvestment = matched.some((m) => m.counterAccountType === "investment");
    const kind: MoneyFlowKind = toInvestment ? "investment_route" : "transfer_chain";
    const destLabel = matched.length === 1 ? (matched[0].counterAccountName ?? "Destination") : `${matched.length} destinations`;
    const totalOut = matched.reduce((s, m) => s + m.amountMinor, 0);

    const links: SuggestedFlowLink[] = [
      {
        eventId: first.id,
        parentIndex: null,
        role: "source",
        date: first.date,
        label: `${first.accountName ?? "Account"} → ${first.counterAccountName ?? "Account"}`,
        amountMinor: first.amountMinor,
      },
      ...matched.map((m) => ({
        eventId: m.id,
        parentIndex: 0,
        role: "destination" as MoneyFlowLinkRole,
        date: m.date,
        label: `${m.accountName ?? "Account"} → ${m.counterAccountName ?? "Destination"}`,
        amountMinor: m.amountMinor,
      })),
    ];

    usedInSuggestion.add(first.id);
    for (const m of matched) usedInSuggestion.add(m.id);

    suggestions.push({
      key,
      kind,
      title: `${first.accountName ?? "Account"} → ${first.counterAccountName ?? "Account"} → ${destLabel}`,
      counterparty: null,
      excludeFromPnl: false,
      totalMinor: first.amountMinor,
      remainingMinor: Math.max(0, first.amountMinor - totalOut),
      reason: matched.length === 1
        ? `Transferred into ${first.counterAccountName} and moved onward within ${daysBetween(first.date, matched[0].date)} day(s).`
        : `Transferred into ${first.counterAccountName} and split across ${matched.length} onward transfers.`,
      links,
    });
  }

  // 2. Same-payee round-trip pass-through / reimbursement (within 90 days)
  const byCounterparty = new Map<string, FlowEventSnapshot[]>();
  for (const e of live) {
    if (usedInSuggestion.has(e.id)) continue;
    if (e.kind !== "income" && e.kind !== "expense" && e.kind !== "refund") continue;
    if (e.categoryId && NOISE_CATEGORIES.has(e.categoryId) && !e.payeeName) continue;
    const rawName = e.payeeName?.trim() || "";
    const mk = rawName ? (merchantKey(rawName) ?? rawName.toLowerCase()) : null;
    if (!mk) continue;
    const arr = byCounterparty.get(mk);
    if (arr) arr.push(e);
    else byCounterparty.set(mk, [e]);
  }

  for (const [mk, group] of byCounterparty.entries()) {
    const inflows = group.filter((e) => e.kind === "income" || e.kind === "refund");
    const outflows = group.filter((e) => e.kind === "expense");
    if (!inflows.length || !outflows.length) continue;

    const firstIn = inflows[0];
    const firstOut = outflows[0];
    const person = firstIn.payeeName ?? firstOut.payeeName ?? titleCase(mk);

    if (firstIn.date <= firstOut.date) {
      // Pass-through: received money first, then sent back (e.g. Dad deposited -> sent back)
      const matchedOuts = outflows.filter((o) => o.date >= firstIn.date && daysBetween(firstIn.date, o.date) <= 90);
      if (!matchedOuts.length) continue;
      const inTotal = inflows.filter((i) => daysBetween(firstIn.date, i.date) <= 90).reduce((s, i) => s + i.amountMinor, 0);
      const outTotal = matchedOuts.reduce((s, o) => s + o.amountMinor, 0);
      if (outTotal < inTotal * 0.4 || outTotal > inTotal * 1.1) continue;

      const matchedIns = inflows.filter((i) => daysBetween(firstIn.date, i.date) <= 90);
      const key = `pt:${mk}:${matchedIns.map((x) => x.id).join(",")}:${matchedOuts.map((x) => x.id).join(",")}`;
      if (dismissedKeys.has(key)) continue;

      suggestions.push({
        key,
        kind: "pass_through",
        title: `${person} pass-through`,
        counterparty: person,
        excludeFromPnl: true,
        totalMinor: inTotal,
        remainingMinor: Math.max(0, inTotal - outTotal),
        reason: `Received from ${person} and returned ${outTotal >= inTotal ? "in full" : "partially"} within 90 days.`,
        links: [
          ...matchedIns.map((i) => ({
            eventId: i.id,
            parentIndex: null,
            role: "source" as MoneyFlowLinkRole,
            date: i.date,
            label: `${person} → ${i.accountName ?? "Account"}`,
            amountMinor: i.amountMinor,
          })),
          ...matchedOuts.map((o) => ({
            eventId: o.id,
            parentIndex: 0,
            role: "return" as MoneyFlowLinkRole,
            date: o.date,
            label: `${o.accountName ?? "Account"} → ${person}`,
            amountMinor: o.amountMinor,
          })),
        ],
      });
    } else {
      // Reimbursement: paid first, then received money back
      const matchedIns = inflows.filter((i) => i.date >= firstOut.date && daysBetween(firstOut.date, i.date) <= 90);
      if (!matchedIns.length) continue;
      const matchedOuts = outflows.filter((o) => daysBetween(firstOut.date, o.date) <= 90);
      const outTotal = matchedOuts.reduce((s, o) => s + o.amountMinor, 0);
      const inTotal = matchedIns.reduce((s, i) => s + i.amountMinor, 0);
      if (inTotal < outTotal * 0.2 || inTotal > outTotal * 1.1) continue;

      const key = `reimb:${mk}:${matchedOuts.map((x) => x.id).join(",")}:${matchedIns.map((x) => x.id).join(",")}`;
      if (dismissedKeys.has(key)) continue;

      suggestions.push({
        key,
        kind: "reimbursement",
        title: `${person} reimbursement`,
        counterparty: person,
        excludeFromPnl: true,
        totalMinor: outTotal,
        remainingMinor: Math.max(0, outTotal - inTotal),
        reason: `Paid ${person} and received reimbursement back within 90 days.`,
        links: [
          ...matchedOuts.map((o) => ({
            eventId: o.id,
            parentIndex: null,
            role: "source" as MoneyFlowLinkRole,
            date: o.date,
            label: `${o.accountName ?? "Account"} → ${person}`,
            amountMinor: o.amountMinor,
          })),
          ...matchedIns.map((i) => ({
            eventId: i.id,
            parentIndex: 0,
            role: "return" as MoneyFlowLinkRole,
            date: i.date,
            label: `${person} → ${i.accountName ?? "Account"}`,
            amountMinor: i.amountMinor,
          })),
        ],
      });
    }
  }

  return suggestions.sort((a, b) => b.totalMinor - a.totalMinor);
}
