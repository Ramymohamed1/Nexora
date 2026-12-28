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

test("config.answer and config.scoring never reach students", () => {
  const out = publicPayload({
    stem_en: "?",
    config: { items: [{ id: "a" }], answer: { a: 1 }, scoring: { pass: 6 }, correct_answer: "a", correct_order: ["a"] },
    correct_option_id: "a",
    solution: "a",
  }) as any;
  assert.deepEqual(out.config, { items: [{ id: "a" }] });
  assert.equal(out.correct_option_id, undefined);
  assert.equal(out.solution, undefined);
});
