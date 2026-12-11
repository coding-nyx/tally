import assert from "node:assert/strict";
import test from "node:test";
import { buildCardProjection, buildInvestmentProjection } from "../projections.ts";

test("card projections do not erase unpaid debt when no payment or spending is scheduled", () => {
  const result = buildCardProjection("card", [], 100_000, "2026-01", null, 0, 0, 3);
  assert.deepEqual(result.points.map((point) => point.projectedMinor), [100_000, 100_000, 100_000]);
});

test("card projections accumulate new recurring spend without dropping existing unpaid debt", () => {
  const result = buildCardProjection("card", [], 100_000, "2026-01", null, 0, 1_000, 3);
  assert.deepEqual(result.points.map((point) => point.projectedMinor), [101_000, 102_000, 103_000]);
});

test("negative investment rates lower the projected value instead of being silently clamped to zero", () => {
  const result = buildInvestmentProjection("investment", [], 100_000, 100_000, "2026-01", -1_000, 0, 12);
  assert.equal(result.points.at(-1)?.projectedMinor, 90_446);
});
