import { addDays, addMonthsAnchored, daysBetween } from "./dates.ts";
import { merchantKey, titleCase } from "./text.ts";

export type SubscriptionFrequency = "weekly" | "monthly" | "quarterly" | "yearly";
export type SubscriptionStatus = "active" | "paused" | "cancelled";
export type SubscriptionHealth = "ok" | "due_soon" | "overdue" | "price_increased" | "zombie";

export type SubscriptionRecord = {
  id: string;
  name: string;
  merchantKey: string;
  accountId: string | null;
  categoryId: string;
  amountMinor: number;
  frequency: SubscriptionFrequency;
  anchorDay: number;
  nextBillingDate: string;
  lastBilledDate: string | null;
  status: SubscriptionStatus;
  autoPay: boolean;
  trialEndsOn: string | null;
  notes: string;
  createdAt: string;
  updatedAt: string;
};

export type LedgerCharge = {
  id: string;
  date: string;
  amountMinor: number;
  accountId: string | null;
  categoryId: string | null;
  payeeName: string | null;
  note: string;
};

export type SubscriptionCycleEval = {
  lastChargedDate: string | null;
  lastChargedMinor: number | null;
  paidCurrentCycle: boolean;
  effectiveNextBillingDate: string;
  priceDeltaMinor: number | null;
  spent12mMinor: number;
  chargeCount12m: number;
  zombieCharge: { eventId: string; date: string; amountMinor: number } | null;
  health: SubscriptionHealth;
};

export type SubscriptionCandidate = {
  merchantKey: string;
  suggestedName: string;
  frequency: SubscriptionFrequency;
  amountMinor: number;
  minAmountMinor: number;
  maxAmountMinor: number;
  accountId: string | null;
  categoryId: string;
  lastDate: string;
  nextDate: string;
  occurrences: number;
  confidence: number;
  reason: string;
};

export function monthlyEquivalentMinor(amountMinor: number, frequency: SubscriptionFrequency): number {
  switch (frequency) {
    case "weekly":
      return Math.round((amountMinor * 52) / 12);
    case "monthly":
      return amountMinor;
    case "quarterly":
      return Math.round(amountMinor / 3);
    case "yearly":
      return Math.round(amountMinor / 12);
  }
}

export function annualEquivalentMinor(amountMinor: number, frequency: SubscriptionFrequency): number {
  switch (frequency) {
    case "weekly":
      return amountMinor * 52;
    case "monthly":
      return amountMinor * 12;
    case "quarterly":
      return amountMinor * 4;
    case "yearly":
      return amountMinor;
  }
}

export function advanceBillingDate(date: string, frequency: SubscriptionFrequency, anchorDay = Number(date.slice(8, 10))): string {
  switch (frequency) {
    case "weekly":
      return addDays(date, 7);
    case "monthly":
      return addMonthsAnchored(date, 1, anchorDay);
    case "quarterly":
      return addMonthsAnchored(date, 3, anchorDay);
    case "yearly":
      return addMonthsAnchored(date, 12, anchorDay);
  }
}

export function cadenceDays(frequency: SubscriptionFrequency): number {
  return frequency === "weekly" ? 7 : frequency === "monthly" ? 30 : frequency === "quarterly" ? 91 : 365;
}

export function normalizeSubscriptionMerchant(name: string): string {
  const key = merchantKey(name);
  if (key) return key;
  const fallback = name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 32);
  return fallback || "subscription";
}

export function evaluateSubscriptionCycle(
  sub: Pick<SubscriptionRecord, "amountMinor" | "frequency" | "anchorDay" | "nextBillingDate" | "lastBilledDate" | "status" | "updatedAt">,
  matchedCharges: LedgerCharge[],
  asOf: string,
): SubscriptionCycleEval {
  const sorted = [...matchedCharges].sort((a, b) => a.date.localeCompare(b.date));
  const latest = sorted.at(-1) ?? null;
  const cutoff12m = addDays(asOf, -365);
  const recent12m = sorted.filter((c) => c.date >= cutoff12m && c.date <= asOf);
  const spent12mMinor = recent12m.reduce((s, c) => s + c.amountMinor, 0);

  const lastChargedDate = latest?.date ?? sub.lastBilledDate ?? null;
  const lastChargedMinor = latest?.amountMinor ?? null;

  const updatedDate = sub.updatedAt.slice(0, 10);
  const zombieHit =
    sub.status === "cancelled" && latest && latest.date > updatedDate
      ? { eventId: latest.id, date: latest.date, amountMinor: latest.amountMinor }
      : null;

  // Determine whether the billing cycle containing sub.nextBillingDate has already been paid.
  const windowDays = sub.frequency === "weekly" ? 3 : sub.frequency === "monthly" ? 10 : sub.frequency === "quarterly" ? 20 : 40;
  let effectiveNext = sub.nextBillingDate;
  let paidCurrentCycle = false;

  if (sub.status === "active" && lastChargedDate) {
    let guard = 0;
    while (guard < 24) {
      guard += 1;
      const gapToDue = daysBetween(lastChargedDate, effectiveNext);
      const sameMonthMonthly = sub.frequency === "monthly" && lastChargedDate.slice(0, 7) === effectiveNext.slice(0, 7);
      if (lastChargedDate >= effectiveNext || sameMonthMonthly || (gapToDue >= 0 && gapToDue <= windowDays)) {
        if (effectiveNext === sub.nextBillingDate) paidCurrentCycle = true;
        effectiveNext = advanceBillingDate(effectiveNext, sub.frequency, sub.anchorDay);
      } else {
        break;
      }
    }
  }

  const priceDeltaMinor =
    sub.status === "active" && lastChargedMinor !== null && lastChargedMinor !== sub.amountMinor
      ? lastChargedMinor - sub.amountMinor
      : null;

  let health: SubscriptionHealth = "ok";
  if (zombieHit) {
    health = "zombie";
  } else if (sub.status === "active") {
    const daysUntil = daysBetween(asOf, effectiveNext);
    if (priceDeltaMinor !== null && priceDeltaMinor > 0) health = "price_increased";
    else if (daysUntil < 0) health = "overdue";
    else if (daysUntil <= 7) health = "due_soon";
  }

  return {
    lastChargedDate,
    lastChargedMinor,
    paidCurrentCycle,
    effectiveNextBillingDate: effectiveNext,
    priceDeltaMinor,
    spent12mMinor,
    chargeCount12m: recent12m.length,
    zombieCharge: zombieHit,
    health,
  };
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

const CADENCE_SPECS: Array<{
  frequency: SubscriptionFrequency;
  target: number;
  minMedian: number;
  maxMedian: number;
  tolerance: number;
  minCharges: number;
}> = [
  { frequency: "weekly", target: 7, minMedian: 5, maxMedian: 9, tolerance: 2, minCharges: 3 },
  { frequency: "monthly", target: 30, minMedian: 25, maxMedian: 35, tolerance: 5, minCharges: 2 },
  { frequency: "quarterly", target: 91, minMedian: 82, maxMedian: 100, tolerance: 9, minCharges: 2 },
  { frequency: "yearly", target: 365, minMedian: 350, maxMedian: 380, tolerance: 12, minCharges: 2 },
];

export function detectSubscriptionCandidates(
  expenses: LedgerCharge[],
  trackedMerchantKeys: Set<string>,
  dismissedMerchantKeys: Set<string>,
  asOf: string,
): SubscriptionCandidate[] {
  const groups = new Map<string, LedgerCharge[]>();
  for (const e of expenses) {
    if (e.amountMinor <= 0 || e.date > asOf) continue;
    const key = merchantKey(e.payeeName || e.note);
    if (!key) continue;
    if (trackedMerchantKeys.has(key) || dismissedMerchantKeys.has(key)) continue;
    const arr = groups.get(key);
    if (arr) arr.push(e);
    else groups.set(key, [e]);
  }

  const out: SubscriptionCandidate[] = [];

  for (const [key, rawCharges] of groups.entries()) {
    const charges = [...rawCharges].sort((a, b) => a.date.localeCompare(b.date));
    const latest = charges.at(-1)!;
    const isSubCategory = charges.some((c) => c.categoryId === "expense:Subscriptions");

    // Deduplicate multiple charges on the exact same date when computing cadence gaps.
    const uniqueByDate: LedgerCharge[] = [];
    for (const c of charges) {
      const prev = uniqueByDate.at(-1);
      if (prev && prev.date === c.date) {
        if (c.amountMinor > prev.amountMinor) uniqueByDate[uniqueByDate.length - 1] = c;
      } else {
        uniqueByDate.push(c);
      }
    }

    const amounts = uniqueByDate.map((c) => c.amountMinor);
    const medAmt = median(amounts);
    const minAmt = Math.min(...amounts);
    const maxAmt = Math.max(...amounts);

    let matchedSpec: (typeof CADENCE_SPECS)[number] | null = null;
    let regularity = 0;

    if (uniqueByDate.length >= 2) {
      const gaps: number[] = [];
      for (let i = 1; i < uniqueByDate.length; i += 1) {
        gaps.push(daysBetween(uniqueByDate[i - 1].date, uniqueByDate[i].date));
      }
      const medGap = median(gaps);
      for (const spec of CADENCE_SPECS) {
        if (uniqueByDate.length < spec.minCharges) continue;
        if (medGap < spec.minMedian || medGap > spec.maxMedian) continue;
        const inBand = gaps.filter((g) => Math.abs(g - spec.target) <= spec.tolerance).length;
        const ratio = inBand / gaps.length;
        if (ratio >= 0.6) {
          matchedSpec = spec;
          regularity = ratio;
          break;
        }
      }
    }

    if (matchedSpec) {
      // Check amount stability (allow up to 25% drift for FX/price changes, reject random-amount merchants like groceries).
      const stableCount = amounts.filter((a) => Math.abs(a - medAmt) <= Math.max(500, Math.round(medAmt * 0.25))).length;
      const stability = stableCount / amounts.length;
      if (stability < 0.7) continue;

      // Ignore stale patterns whose last charge is older than 2x cadence (+15d grace).
      const staleLimit = cadenceDays(matchedSpec.frequency) * 2 + 15;
      if (daysBetween(latest.date, asOf) > staleLimit) continue;

      const anchorDay = Number(latest.date.slice(8, 10));
      let nextDate = advanceBillingDate(latest.date, matchedSpec.frequency, anchorDay);
      let guard = 0;
      while (nextDate < asOf && guard < 12) {
        guard += 1;
        nextDate = advanceBillingDate(nextDate, matchedSpec.frequency, anchorDay);
      }

      const confidence = Math.min(
        98,
        Math.round(55 + regularity * 20 + stability * 15 + Math.min(uniqueByDate.length, 4) * 2 + (isSubCategory ? 8 : 0)),
      );
      const suggestedName = latest.payeeName?.trim() || titleCase(key);
      out.push({
        merchantKey: key,
        suggestedName,
        frequency: matchedSpec.frequency,
        amountMinor: latest.amountMinor,
        minAmountMinor: minAmt,
        maxAmountMinor: maxAmt,
        accountId: latest.accountId,
        categoryId: latest.categoryId ?? "expense:Subscriptions",
        lastDate: latest.date,
        nextDate,
        occurrences: uniqueByDate.length,
        confidence,
        reason: `${uniqueByDate.length} ${matchedSpec.frequency} charges`,
      });
    } else if (isSubCategory && daysBetween(latest.date, asOf) <= 370) {
      // Surface recent untracked entries explicitly categorised under Subscriptions (e.g. a single annual renewal).
      const anchorDay = Number(latest.date.slice(8, 10));
      const freq: SubscriptionFrequency = uniqueByDate.length === 1 && latest.amountMinor >= 200_000 ? "yearly" : "monthly";
      let nextDate = advanceBillingDate(latest.date, freq, anchorDay);
      if (nextDate < asOf) nextDate = advanceBillingDate(asOf, freq, anchorDay);
      out.push({
        merchantKey: key,
        suggestedName: latest.payeeName?.trim() || titleCase(key),
        frequency: freq,
        amountMinor: latest.amountMinor,
        minAmountMinor: minAmt,
        maxAmountMinor: maxAmt,
        accountId: latest.accountId,
        categoryId: "expense:Subscriptions",
        lastDate: latest.date,
        nextDate,
        occurrences: uniqueByDate.length,
        confidence: 65,
        reason: "Categorised as Subscriptions",
      });
    }
  }

  return out.sort((a, b) => b.confidence - a.confidence || b.amountMinor - a.amountMinor);
}
