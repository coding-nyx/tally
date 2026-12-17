import assert from "node:assert/strict";
import test from "node:test";
import { isValidEntityTypeForApp, LINK_APPS, LINK_RELATIONS } from "../links.server.ts";
import { ops } from "../ops.ts";

test("tally external links share canonical ecosystem entity matrix", () => {
  assert.deepEqual([...LINK_APPS], ["sapphire", "almanac", "tally"]);
  assert.ok(LINK_RELATIONS.includes("funds_project"));
  assert.ok(LINK_RELATIONS.includes("reimburses"));
  assert.equal(isValidEntityTypeForApp("sapphire", "work_item"), true);
  assert.equal(isValidEntityTypeForApp("sapphire", "cycle"), true);
  assert.equal(isValidEntityTypeForApp("almanac", "vault_item"), true);
  assert.equal(isValidEntityTypeForApp("tally", "transaction"), true);
  assert.equal(isValidEntityTypeForApp("tally", "work_item"), false);
});

test("tally exposes external link operations in registry", () => {
  assert.ok(ops.list_external_links);
  assert.ok(ops.upsert_external_link);
  assert.ok(ops.delete_external_link);
});
