/** Indian income-tax estimate for salaried individuals (resident, under 60). Amounts in minor units. Estimates only. */
export type Regime = "new" | "old";
type Slab = { upToMinor: number | null; ratePct: number };
type Rules = { slabs: Record<Regime, Slab[]>; standardDeductionMinor: Record<Regime, number>; rebate: Record<Regime, { incomeLimitMinor: number; maxMinor: number }>; cessPct: number };
const L = 100_000 * 100;
const RULES: Record<string, Rules> = {
  "2025-26": {
    slabs: {
      new: [{ upToMinor: 4 * L, ratePct: 0 }, { upToMinor: 8 * L, ratePct: 5 }, { upToMinor: 12 * L, ratePct: 10 }, { upToMinor: 16 * L, ratePct: 15 }, { upToMinor: 20 * L, ratePct: 20 }, { upToMinor: 24 * L, ratePct: 25 }, { upToMinor: null, ratePct: 30 }],
      old: [{ upToMinor: 2.5 * L, ratePct: 0 }, { upToMinor: 5 * L, ratePct: 5 }, { upToMinor: 10 * L, ratePct: 20 }, { upToMinor: null, ratePct: 30 }],
    },
    standardDeductionMinor: { new: 75_000 * 100, old: 50_000 * 100 },
    rebate: { new: { incomeLimitMinor: 12 * L, maxMinor: 60_000 * 100 }, old: { incomeLimitMinor: 5 * L, maxMinor: 12_500 * 100 } },
    cessPct: 4,
  },
  "2024-25": {
    slabs: {
      new: [{ upToMinor: 3 * L, ratePct: 0 }, { upToMinor: 7 * L, ratePct: 5 }, { upToMinor: 10 * L, ratePct: 10 }, { upToMinor: 12 * L, ratePct: 15 }, { upToMinor: 15 * L, ratePct: 20 }, { upToMinor: null, ratePct: 30 }],
      old: [{ upToMinor: 2.5 * L, ratePct: 0 }, { upToMinor: 5 * L, ratePct: 5 }, { upToMinor: 10 * L, ratePct: 20 }, { upToMinor: null, ratePct: 30 }],
    },
    standardDeductionMinor: { new: 75_000 * 100, old: 50_000 * 100 },
    rebate: { new: { incomeLimitMinor: 7 * L, maxMinor: 25_000 * 100 }, old: { incomeLimitMinor: 5 * L, maxMinor: 12_500 * 100 } },
    cessPct: 4,
  },
};
export function rulesFor(fy: string): { fy: string; rules: Rules; assumed: boolean } {
  if (RULES[fy]) return { fy, rules: RULES[fy], assumed: false };
  const latest = Object.keys(RULES).sort().at(-1)!;
  return { fy, rules: RULES[latest], assumed: true };
}
function slabTax(taxable: number, slabs: Slab[]) {
  let tax = 0, lower = 0;
  const breakdown: Array<{ fromMinor: number; toMinor: number | null; ratePct: number; taxMinor: number }> = [];
  for (const slab of slabs) {
    const upper = slab.upToMinor ?? Infinity;
    const portion = Math.max(0, Math.min(taxable, upper) - lower);
    const t = Math.round((portion * slab.ratePct) / 100);
    if (portion > 0) breakdown.push({ fromMinor: lower, toMinor: slab.upToMinor, ratePct: slab.ratePct, taxMinor: t });
    tax += t;
    lower = upper;
    if (taxable <= upper) break;
  }
  return { tax, breakdown };
}
function surcharge(taxable: number, tax: number, regime: Regime) {
  const crore = 100 * L;
  let pct = 0;
  if (taxable > 5 * crore) pct = regime === "new" ? 25 : 37;
  else if (taxable > 2 * crore) pct = 25;
  else if (taxable > crore) pct = 15;
  else if (taxable > 50 * L) pct = 10;
  return Math.round((tax * pct) / 100);
}
export type TaxInput = { fy: string; grossSalaryMinor: number; otherIncomeMinor?: number; deductionsOldRegimeMinor?: number; hraExemptMinor?: number; tdsPaidMinor?: number; advanceTaxMinor?: number };
export function estimateTax(input: TaxInput, regime: Regime) {
  const { rules, assumed } = rulesFor(input.fy);
  const gross = input.grossSalaryMinor + (input.otherIncomeMinor ?? 0);
  const std = Math.min(rules.standardDeductionMinor[regime], input.grossSalaryMinor);
  const deductions = regime === "old" ? (input.deductionsOldRegimeMinor ?? 0) + (input.hraExemptMinor ?? 0) : 0;
  const taxable = Math.max(0, gross - std - deductions);
  const { tax: slab, breakdown } = slabTax(taxable, rules.slabs[regime]);
  let rebate = 0;
  const r = rules.rebate[regime];
  if (taxable <= r.incomeLimitMinor) rebate = Math.min(slab, r.maxMinor);
  else if (regime === "new") {
    // marginal relief: tax cannot exceed income above the rebate limit
    const excess = taxable - r.incomeLimitMinor;
    if (slab > excess) rebate = slab - excess;
  }
  const afterRebate = Math.max(0, slab - rebate);
  const sur = surcharge(taxable, afterRebate, regime);
  const cess = Math.round(((afterRebate + sur) * rules.cessPct) / 100);
  const total = afterRebate + sur + cess;
  const paid = (input.tdsPaidMinor ?? 0) + (input.advanceTaxMinor ?? 0);
  return { regime, fy: input.fy, rulesAssumed: assumed, grossMinor: gross, standardDeductionMinor: std, deductionsMinor: deductions, taxableMinor: taxable, slabTaxMinor: slab, rebateMinor: rebate, surchargeMinor: sur, cessMinor: cess, totalTaxMinor: total, paidMinor: paid, balanceMinor: total - paid, effectiveRatePct: gross ? Math.round((total / gross) * 1000) / 10 : 0, breakdown };
}
export function compareRegimes(input: TaxInput) {
  const n = estimateTax(input, "new"), o = estimateTax(input, "old");
  return { new: n, old: o, recommended: n.totalTaxMinor <= o.totalTaxMinor ? "new" : "old", savingMinor: Math.abs(n.totalTaxMinor - o.totalTaxMinor) };
}
