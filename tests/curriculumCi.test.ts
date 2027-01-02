import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isSafePayloadStructure, publicPayload } from "../src/lib/activityPayload";
import { lessonPublishProblems } from "../src/lib/curriculumInvariants";
import { activityPublishProblems } from "../src/lib/publishRules";
import { normaliseTriggerRef } from "../src/lib/triggerRef";

const options = [{ id: "a", text_en: "A" }, { id: "b", text_en: "B", correct: true }];

test("defect 1: rationale and explanation keys are hidden in any spelling", () => {
  const names = ["rationale_en", "rationale_ar", "rationaleEn", "RATIONALE_EN", "fix_rationale", "rationaleen", "explanationar"];
  const meta = Object.fromEntries(names.map((name) => [name, "LEAK"]));
  const out = publicPayload({ stem_en: "q", config: { meta, encoded: JSON.stringify(meta) } });
  assert.ok(out);
  assert.doesNotMatch(JSON.stringify(out), /LEAK/);
});

test("defect 2: bracketed prose is text, broken JSON still fails closed", () => {
  for (const label of ["[F2] opens Setup", "[1] Power off", "{name} signs in", '"[Del]" key']) {
    const payload = { stem_en: "q", options, config: { label } };
    assert.equal((publicPayload(payload) as any)?.config.label, label, label);
    assert.deepEqual(activityPublishProblems({ type: "single_choice", question_set: "quiz", payload_json: payload }), [], label);
  }
  for (const broken of ['{"correct":', '[1, {"answerkey":"b"}', "{answer: 'b'}", '"{"answerkey":"b"']) {
    assert.equal(publicPayload({ stem_en: "q", details: broken }), null, broken);
  }
});

test("defect 2: every seeded activity is safe to serve and has no rationale keys", () => {
  const sql = readFileSync("prisma/seeds/03_hardware_activities.sql", "utf8");
  const seeded: any[] = [...sql.matchAll(/'(\{"(?:[^']|'')*\})'/g)].map((m) => JSON.parse(m[1].replaceAll("''", "'")));
  assert.equal(seeded.length, 388);
  const offending = (value: unknown, path: string): string[] =>
    typeof value === "string"
      ? (isSafePayloadStructure(value) ? [] : [`${path} = ${value.slice(0, 80)}`])
      : value && typeof value === "object"
        ? Object.entries(value).flatMap(([key, child]) => offending(child, `${path}.${key}`))
        : [];
  assert.deepEqual(seeded.flatMap((p) => offending(p, String(p.id))), []);
  for (const p of seeded) {
    const served = publicPayload(p);
    assert.ok(served, String(p.id));
    assert.doesNotMatch(JSON.stringify(served), /"(?:rationale|explanation)[^"]*":/i, String(p.id));
  }
});

test("defect 3: content opening with a bracket counts as lesson content", async () => {
  const db = {
    lesson: { findUnique: async () => ({ content_en: "[Read first](https://example.com)", content_ar: null, content_json: null }) },
    activities: { findMany: async () => [] },
  };
  const fields = (await lessonPublishProblems(db as never, 1)).map((p) => p.field);
  assert.ok(!fields.includes("content"));
});

test("defect 4: a sub-question is a valid trigger, its correct option is not", () => {
  const options = [{ id: "cq1_a", correct: true }, { id: "cq1_b" }];
  for (const payload of [
    { config: { check_questions: [{ id: "cq1", options }] }, scoring: { cq1: 1 } },
    { config: { check_questions: [{ id: "cq1", answer: true, options }] } },
  ]) {
    assert.equal(normaliseTriggerRef("check_questions:cq1", payload).ref, "check_questions:cq1");
    assert.ok(normaliseTriggerRef("check_questions:cq1_a", payload).problem);
    assert.ok(normaliseTriggerRef("check_questions:cq9", payload).problem);
  }
});

test("defect 5: words in explanatory prose are not answer ids", () => {
  const payload = { options, rationale: "Replacing a cable will not help", brief_en: "a desktop and a laptop" };
  assert.equal(normaliseTriggerRef("option:a", payload).ref, "option:a");
  assert.ok(normaliseTriggerRef("option:a", { options, rationale: "b,a" }).problem);
});
