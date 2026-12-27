import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { normaliseTriggerRef } from "../src/lib/triggerRef";

const payload = {
  options: [
    { id: "a", correct: true },
    { id: "b", correct: false },
  ],
  wrong_actions: [{ id: "w1" }],
};

test("prefixed seed format accepted, bare normalised, correct refused", () => {
  assert.equal(normaliseTriggerRef("option:b", payload).ref, "option:b");
  assert.equal(normaliseTriggerRef("b", payload).ref, "option:b");
  assert.equal(normaliseTriggerRef("action:w1", payload).ref, "action:w1");
  assert.equal(normaliseTriggerRef("w1", payload).ref, "action:w1");
  assert.ok(normaliseTriggerRef("option:a", payload).problem);
  assert.ok(normaliseTriggerRef("option:zzz", payload).problem);
  const sim = { targets: [{ id: "t1" }], verify: [{ id: "v_skip" }] };
  assert.equal(normaliseTriggerRef("targets", sim).ref, "targets");
  assert.equal(normaliseTriggerRef("verify:v_skip", sim).ref, "verify:v_skip");
  assert.ok(normaliseTriggerRef("verify:nope", sim).problem);
});

test("every seed misconception mapping uses the canonical prefixed format", () => {
  const sql = readFileSync("prisma/seeds/03_hardware_activities.sql", "utf8");
  const refs = [...sql.matchAll(/INSERT INTO activity_misconception[\s\S]*?;/g)]
    .flatMap((m) => [...m[0].matchAll(/\(\d+, \d+, '([^']+)'\)/g)].map((x) => x[1]));
  assert.ok(refs.length >= 600, `expected 600+ seed mappings, got ${refs.length}`);
  for (const ref of refs) assert.match(ref, /^[a-z_]+(:.+)?$/, ref);
});
