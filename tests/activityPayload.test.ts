import assert from "node:assert/strict";
import test from "node:test";
import { publicPayload } from "../src/lib/activityPayload";

test("answer-like nested fields never reach students", () => {
  const out = publicPayload({
    stem_en: "?",
    checks: [{ label: "x", points_to_fault: true }],
    readings: [{ value: 1, ok: false }],
    boot_order_first: "disk",
    options: [{ id: "a", text_en: "A", correct: true }],
  }) as any;
  assert.equal(out.checks[0].points_to_fault, undefined);
  assert.equal(out.readings[0].ok, undefined);
  assert.equal(out.boot_order_first, undefined);
  assert.equal(out.options[0].correct, undefined);
});
