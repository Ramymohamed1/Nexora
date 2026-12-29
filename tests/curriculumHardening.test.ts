import assert from "node:assert/strict";
import test from "node:test";
import { publicPayload } from "../src/lib/activityPayload";
import { assertPublishedSkillValid, lessonPublishProblems } from "../src/lib/curriculumInvariants";
import { activityPublishProblems } from "../src/lib/publishRules";
import { normaliseTriggerRef } from "../src/lib/triggerRef"; import { paginationQuery } from "../src/lib/pagination";

test("answer keys are hidden in any spelling and at any depth", () => {
  const keys = [
    "Explanation", "explanation_en", "EXPLANATION_AR", "feedback", "Feedback_en", "solutions", "Correct", "iscorrect",
    "correctanswer", "answerkey", "model_answers", "requiredOrder", "goalChecks", "requiredLinks", "hiddenFault",
    "wrong_actions", "wrongActions", "success_criteria", "SuccessCriteria", "Scoring", "misconceptions",
    "targets_misconception", "Safe", "is_safe",
  ];
  const nested = Object.fromEntries(keys.map((k, i) => [k, `LEAK${i}`]));
  const out = JSON.stringify(publicPayload({ stem_en: "q", ...nested, config: nested, options: [{ id: "a", ...nested }] }));
  assert.doesNotMatch(out, /LEAK/);
  assert.equal(
    JSON.stringify(publicPayload({ Status: "s", config: { Statements: [{ id: "t", Kind: "x" }], resolution: "1080p" } })),
    '{"config":{"Statements":[{"id":"t"}],"resolution":"1080p"}}',
  );
});

test("the correct answer is refused as a trigger through every payload shape", () => {
  const two = [{ id: "a" }, { id: "b" }];
  const cases: [string, unknown][] = [
    ["option:a", { options: [{ id: "a", correct: true }, { id: "b" }] }],
    ["option:a", { options: [{ id: "a", is_correct: true }, { id: "b" }] }],
    ["option:a", { options: [{ id: "a", correct: "true" }, { id: "b" }] }],
    ["option:a", { correct_option_id: "a", options: two }],
    ["a", { answer: "a", options: two }],
    ["option:a", { right_option: "a", options: two }],
    ["option:a", { config: { model_answers: ["a"] }, options: two }],
    ["option:a", { correctChoice: "a", options: two }],
    ["action:j1", { config: { justifications: [{ id: "j1", correct: true }] }, wrong_actions: ["j1"] }],
    ["h1", { config: { hypotheses: [{ id: "h1", correct: true }] }, wrong_actions: ["h1"] }],
    ["action:5", { config: { answer: { x: 5 } }, wrong_actions: [5] }],
    ["palette:s1", { config: { requiredOrder: ["s1"], palette: [{ id: "s1" }] } }],
    ["hypotheses:h1", { config: { hypotheses: [{ id: "h1", Correct: true }] } }],
    ["hypotheses:h1", { config: { hypotheses: [{ id: "h1", is_correct: true }] } }],
    ["actions:ok", { config: { actions: [{ id: "ok", safe: true }] } }],
    ["actions:l1", { config: { required_links: [{ id: "l1", a: "x", b: "y" }], actions: [{ id: "l1" }] } }],
  ];
  for (const [ref, payload] of cases) {
    assert.match(normaliseTriggerRef(ref, payload).problem ?? "accepted", /is the correct answer/, `${ref} ${JSON.stringify(payload)}`);
  }
});

test("choice questions need their options; a config cannot replace them", () => {
  const payload_json = { stem_en: "q", config: { x: 1 }, scoring: { x: 1 }, success_criteria_en: "ok" };
  for (const type of ["single_choice", "multiple_select", "true_false"]) {
    assert.ok(activityPublishProblems({ type, question_set: "quiz", payload_json }).length > 0, type);
  }
  const options = [{ id: "a", text_en: "1", correct: true }, { id: "b", text_en: "2" }, { id: "c", text_en: "3" }];
  assert.ok(activityPublishProblems({ type: "true_false", question_set: "quiz", payload_json: { stem_en: "q", options } }).length > 0);
});

test("pagination and publish inputs are bounded", () => { assert.equal(paginationQuery.safeParse({ page: "10001" }).success, false); assert.equal(paginationQuery.safeParse({ page: "10000", limit: "100" }).success, true); const many = Array.from({ length: 51 }, (_, i) => ({ id: String(i), text_en: String(i), correct: i === 0 })); assert.ok(activityPublishProblems({ type: "single_choice", question_set: "quiz", payload_json: { stem_en: "q", options: many } }).length > 0); assert.ok(activityPublishProblems({ type: "simulation", question_set: "activity", simulation_template: "sim", payload_json: { task_en: "t", config: { nested: {} }, scoring: { nested: {} }, success_criteria_en: "ok" } }).length > 0); assert.doesNotMatch(JSON.stringify(publicPayload({ stem_en: "q", config: { expected_value: 1, rationale_en: "r", is_true: true } })), /expected_value|rationale|is_true/); }); test("lesson publish rules each refuse on their own", async () => {
  const quiz = {
    type: "single_choice", question_set: "quiz",
    payload_json: { stem_en: "q", options: [{ id: "a", text_en: "A", correct: true }, { id: "b", text_en: "B" }] },
  };
  const practical = { type: "practical_task", question_set: "activity", payload_json: { task_en: "t", success_criteria: "s" } };
  const fields = async (content: string | null, activities: unknown[]) => {
    const db = {
      lesson: { findUnique: async () => ({ content_en: content, content_ar: null, content_json: null }) },
      activities: { findMany: async () => activities },
    };
    return (await lessonPublishProblems(db as never, 1)).map((p) => p.field);
  };
  assert.deepEqual(await fields("x", [quiz, practical]), []);
  assert.deepEqual(await fields(null, [quiz, practical]), ["content"]);
  assert.deepEqual(await fields("x", [practical]), ["quiz"]);
  assert.deepEqual(await fields("x", [quiz]), ["practical"]);
  assert.deepEqual(await fields("x", [{ ...quiz, payload_json: null }, practical]), ["quiz"]);
  assert.deepEqual(await fields("x", [quiz, { ...practical, payload_json: null }]), ["practical"]); assert.deepEqual(await fields("   ", [quiz, practical]), ["content"]); assert.deepEqual(await fields("x", [quiz, { ...quiz, payload_json: null }, practical]), ["quiz"]); assert.deepEqual(await fields("x", [quiz, practical, { type: "single_choice", question_set: "diagnostic", payload_json: null }]), ["activities"]); }); test("invariant checks page past 1000 rows instead of truncating", async () => { const paged = (rows: unknown[]) => async ({ skip = 0, take }: { skip?: number; take: number }) => rows.slice(skip, skip + take); const quiz = { type: "single_choice", question_set: "quiz", payload_json: { stem_en: "q", options: [{ id: "a", text_en: "A", correct: true }, { id: "b", text_en: "B" }] } }; const practical = { type: "practical_task", question_set: "activity", payload_json: { task_en: "t", success_criteria: "s" } }; const broken = { type: "single_choice", question_set: "diagnostic", payload_json: null }; const lessonDb = { lesson: { findUnique: async () => ({ content_en: "x", content_ar: null, content_json: null }) }, activities: { findMany: paged([quiz, practical, ...Array.from({ length: 998 }, () => practical), broken]) } }; assert.ok((await lessonPublishProblems(lessonDb as never, 1)).some((p) => p.field === "activities")); const emptyLesson = { lesson: { content_json: null, content_ar: null, content_en: null } }; const validLesson = { lesson: { content_json: null, content_ar: null, content_en: "x" } }; const skillDb = (lessons: unknown[], activities: unknown[]) => ({ skills: { findUnique: async () => ({ code: "HW-01", is_published: true }), findMany: async () => [] }, skill_prerequisite: { findMany: async () => [] }, lesson_skill: { findMany: paged(lessons) }, activities: { findMany: paged(activities) } }); await assertPublishedSkillValid(skillDb([...Array.from({ length: 1000 }, () => emptyLesson), validLesson], []) as never, 1); await assertPublishedSkillValid(skillDb([], [...Array.from({ length: 1000 }, () => broken), quiz]) as never, 1); });
