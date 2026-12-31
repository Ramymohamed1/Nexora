import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  activityPayloadProblems,
  activityPublishProblems,
  isAnswerable,
  skillPublishProblems,
  type PrerequisiteForPublish,
} from "../src/lib/publishRules";
import { lessonPublishProblems } from "../src/lib/curriculumInvariants";
import { publicPayload } from "../src/lib/activityPayload";

const option = (id: string, correct: boolean, text = `option ${id}`) => ({ id, text_en: text, text_ar: text, correct });

const singleChoice = (options: unknown[]) => ({ type: "single_choice", question_set: "quiz", payload_json: { stem_en: "Pick one", options } });

test("a single-choice question with exactly one correct option passes", () => {
  assert.deepEqual(activityPayloadProblems("single_choice", { stem_en: "Pick one", options: [option("a", false), option("b", true)] }), []);
});

test("a question with no correct option cannot be graded", () => {
  const problems = activityPayloadProblems("single_choice", { stem_en: "Pick one", options: [option("a", false), option("b", false)] });
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /no option is marked correct/);
});

test("a single-choice question with two correct options is refused", () => {
  const problems = activityPayloadProblems("single_choice", { stem_en: "Pick one", options: [option("a", true), option("b", true)] });
  assert.match(problems[0].message, /exactly one correct/);
});

test("a multiple-select question may have several correct options", () => {
  assert.deepEqual(
    activityPayloadProblems("multiple_select", { stem_en: "Pick all", options: [option("a", true), option("b", false), option("c", true)] }),
    [],
  );
});

test("a multiple-select question where every option is correct is not a question", () => {
  const problems = activityPayloadProblems("multiple_select", { stem_en: "Pick all", options: [option("a", true), option("b", true)] });
  assert.match(problems[0].message, /every option is marked correct/);
});

test("an option with no text is refused", () => {
  const problems = activityPayloadProblems("single_choice", {
    stem_en: "Pick one",
    options: [option("a", true), { id: "b", correct: false }],
  });
  assert.match(problems[0].message, /have no text/);
});

test("a question with a single option is refused", () => {
  const problems = activityPayloadProblems("true_false", { stem_en: "True?", options: [option("a", true)] });
  assert.match(problems[0].message, /at least two options/);
});

test("a payload with no prompt is refused", () => {
  const problems = activityPayloadProblems("single_choice", { options: [option("a", false), option("b", true)] });
  assert.match(problems[0].message, /no question or instruction text/);
});

test("a missing payload is refused once, with a clear message", () => {
  const problems = activityPayloadProblems("single_choice", null);
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /payload_json is missing/);
});

test("a practical task without success criteria is refused", () => {
  const problems = activityPayloadProblems("practical_task", { task_en: "Sort the devices" });
  assert.match(problems[0].message, /success criteria/);
});

test("a practical task with success criteria passes", () => {
  assert.deepEqual(activityPayloadProblems("practical_task", { task_en: "Sort the devices", success_criteria: "7 of 8 correct" }), []);
});

test("a simulation without a config is refused", () => {
  const problems = activityPayloadProblems("simulation", { instructions_en: "Drag the labels", scoring: { pass_threshold: 6 } });
  assert.match(problems[0].message, /needs a config/);
});

test("a simulation without scoring is refused", () => {
  const problems = activityPayloadProblems("simulation", { instructions_en: "Drag the labels", config: { items: [{ id: "a", label: "A" }] }, success_criteria_en: "6 of 8" });
  assert.match(problems[0].message, /needs a scoring block/);
});

test("a complete simulation passes", () => {
  assert.deepEqual(
    activityPayloadProblems("simulation", {
      instructions_en: "Drag the labels",
      config: { items: [{ id: "a" }], answer: { a: 1 } },
      scoring: { pass_threshold: 6 },
      success_criteria_en: "6 of 8",
    }),
    [],
  );
});

test("publishing a quiz with no content is refused", () => {
  const problems = activityPublishProblems({ type: "single_choice", question_set: "quiz", payload_json: null });
  assert.ok(problems.some((p) => /cannot be published without content/.test(p.message)));
});

test("publishing a simulation without a template is refused", () => {
  const problems = activityPublishProblems({
    type: "simulation",
    question_set: "activity",
    simulation_template: null,
    payload_json: { instructions_en: "x", config: { a: 1 }, scoring: { b: 2 }, success_criteria_en: "c" },
  });
  assert.ok(problems.some((p) => p.field === "simulation_template"));
});

test("isAnswerable is true only for content a student could finish", () => {
  assert.equal(isAnswerable(singleChoice([option("a", false), option("b", true)])), true);
  assert.equal(isAnswerable(singleChoice([option("a", false), option("b", false)])), false);
});

const prerequisite = (overrides: Partial<PrerequisiteForPublish> = {}): PrerequisiteForPublish => ({
  id: 1,
  code: "HW-01",
  is_published: true,
  requirement_type: "required",
  ...overrides,
});

test("an unpublished skill has nothing to validate", () => {
  assert.deepEqual(
    skillPublishProblems({ is_published: false, prerequisites: [prerequisite({ is_published: false })], published_lessons: 0, published_activities: 0 }),
    [],
  );
});

test("a skill cannot be published while a required prerequisite is unpublished", () => {
  const problems = skillPublishProblems({
    is_published: true,
    prerequisites: [prerequisite(), prerequisite({ id: 2, code: "HW-02", is_published: false })],
    published_lessons: 1,
    published_activities: 3,
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /HW-02/);
});

test("a recommended prerequisite does not block publishing", () => {
  assert.deepEqual(
    skillPublishProblems({
      is_published: true,
      prerequisites: [prerequisite({ is_published: false, requirement_type: "recommended" })],
      published_lessons: 1,
      published_activities: 0,
    }),
    [],
  );
});

test("a skill with nothing published that teaches it is refused", () => {
  const problems = skillPublishProblems({ is_published: true, prerequisites: [], published_lessons: 0, published_activities: 0 });
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /nothing published teaches this skill/);
});

test("a skill with published content and published prerequisites passes", () => {
  assert.deepEqual(
    skillPublishProblems({ is_published: true, prerequisites: [prerequisite()], published_lessons: 0, published_activities: 2 }),
    [],
  );
});

test("an Arabic-only practical task is publishable", () => {
  assert.deepEqual(
    activityPublishProblems({
      type: "practical_task",
      question_set: "practical",
      payload_json: { instructions_ar: "نفّذ الخطوات", success_criteria_ar: "أكمل كل خطوة" },
    }),
    [],
  );
});

test("a practical task with no success criteria in either language is refused", () => {
  const problems = activityPublishProblems({
    type: "practical_task",
    question_set: "practical",
    payload_json: { instructions_ar: "نفّذ الخطوات" },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /success criteria/);
});

test("options need unique non-empty ids and must be objects", () => {
  const base = { type: "single_choice", question_set: "quiz" };
  const mk = (options: unknown) => activityPublishProblems({ ...base, payload_json: { stem_en: "?", options } });
  assert.ok(mk([{ text_en: "A", correct: true }, { id: "b", text_en: "B" }]).some((p) => /non-empty id/.test(p.message)));
  assert.ok(mk([{ id: "a", text_en: "A", correct: true }, { id: "a", text_en: "B" }]).some((p) => /unique/.test(p.message)));
  assert.ok(mk([{ id: "a", text_en: "A", correct: true }, "junk"]).some((p) => /every option must be an object/.test(p.message)));
});

test("quiz set requires a gradable type", () => {
  for (const type of ["simulation", "mission_step"]) {
    const problems = activityPublishProblems({
      type, question_set: "quiz", simulation_template: "t",
      payload_json: { instructions_en: "Do", success_criteria_en: "Done", config: { a: 1 }, scoring: { b: 2 } },
    });
    assert.ok(problems.some((p) => /gradable type/.test(p.message)), type);
  }
  assert.deepEqual(activityPublishProblems(singleChoice([option("a", false), option("b", true)])), []);
});

test("every seeded activity passes the publish rules (seed vs publish rules)", () => {
  const sql = readFileSync("prisma/seeds/03_hardware_activities.sql", "utf8");
  const marker = "INSERT INTO activities (id, lesson_id, skill_id, type, question_set, simulation_template, variant_number, difficulty, title_ar, title_en, is_published, payload_json) OVERRIDING SYSTEM VALUE VALUES";
  const body = sql.slice(sql.indexOf(marker) + marker.length);
  const rows: string[][] = [];
  let i = 0;
  while (i < body.length && !body.startsWith("ON CONFLICT", i) && body[i] !== ";") {
    if (body[i] !== "(") { i++; continue; }
    i++;
    const fields: string[] = [];
    let cur = "", inStr = false;
    while (i < body.length) {
      const c = body[i];
      if (inStr) {
        if (c === "'") {
          if (body[i + 1] === "'") { cur += "'"; i += 2; continue; }
          inStr = false; i++; continue;
        }
        cur += c; i++; continue;
      }
      if (c === "'") { inStr = true; i++; continue; }
      if (c === ",") { fields.push(cur.trim()); cur = ""; i++; continue; }
      if (c === ")") { fields.push(cur.trim()); i++; break; }
      cur += c; i++;
    }
    rows.push(fields);
  }
  assert.equal(rows.length, 388);
  const failures: string[] = [];
  for (const r of rows) {
    const problems = activityPublishProblems({
      type: r[3],
      question_set: r[4],
      simulation_template: r[5] === "NULL" ? null : r[5],
      payload_json: JSON.parse(r[11].replace(/::jsonb$/, "")),
    });
    if (problems.length) failures.push(`activity ${r[0]} (${r[3]}/${r[4]}): ${problems.map((p) => p.message).join("; ")}`);
  }
  assert.deepEqual(failures, []); }); test("duplicate option text in one language is refused even when the other differs", () => { const mk = (options: unknown[]) => activityPayloadProblems("single_choice", { stem_en: "q", options }); const dup = (p: { message: string }) => /unique in each language/.test(p.message); assert.ok(mk([{ id: "a", text_en: "Same", text_ar: "one", correct: true }, { id: "b", text_en: " same ", text_ar: "two" }]).some(dup)); assert.ok(mk([{ id: "a", text_en: "A", text_ar: "same", correct: true }, { id: "b", text_en: "B", text_ar: "same" }]).some(dup)); assert.deepEqual(mk([{ id: "a", text_en: "A", text_ar: "one", correct: true }, { id: "b", text_en: "B", text_ar: "two" }]), []); }); test("hollow scoring and config blocks are refused", () => { for (const scoring of [{}, { nested: [] }, { nested: [{}] }, { method: "placements" }, { type: "simulation", status: "draft" }]) { const problems = activityPayloadProblems("simulation", { instructions_en: "Drag", config: { items: [{ id: "a", label: "A" }] }, scoring, success_criteria_en: "6 of 8" }); assert.ok(problems.some((p) => p.field === "payload_json.scoring"), JSON.stringify(scoring)); } const hollowConfig = activityPayloadProblems("simulation", { instructions_en: "Drag", config: { items: [] }, scoring: { pass_threshold: 6 }, success_criteria_en: "6 of 8" }); assert.ok(hollowConfig.some((p) => p.field === "payload_json.config")); });


test("simulation publish requires usable student-visible config after answer stripping", () => {
  const base = {
    type: "simulation",
    question_set: "activity",
    simulation_template: "sim",
  };
  const answerOnly = (config: unknown) => activityPublishProblems({
    ...base,
    payload_json: {
      instructions_en: "Place the devices",
      config,
      scoring: { pass_threshold: 1 },
      success_criteria_en: "Correct placement",
    },
  });
  assert.ok(answerOnly({ meta: { answerkey: "a" } }).some((problem) => problem.field === "payload_json.config"));
  assert.ok(answerOnly(JSON.stringify({ answerkeys: ["a"], expected_order: ["a"] })).some((problem) => problem.field === "payload_json.config"));
  assert.ok(answerOnly({ hidden: true }).some((problem) => problem.field === "payload_json.config"));
  assert.ok(answerOnly('\"{\"answerkey\":\"a\"').some((problem) => problem.field === "payload_json"));

  const mixed = {
    ...base,
    payload_json: {
      instructions_en: "Place the devices",
      config: { label: "Visible board", answerkey: { a: 1 } },
      scoring: { pass_threshold: 1 },
      success_criteria_en: "Correct placement",
    },
  };
  assert.deepEqual(activityPublishProblems(mixed), []);
  assert.deepEqual((publicPayload(mixed.payload_json) as any).config, { label: "Visible board" });
});

test("10,000-deep publish payload and lesson JSON fail closed without RangeError", async () => {
  let deepObject: unknown = { answerkey: "DO_NOT_LEAK" };
  let deepArray: unknown = { answerkey: "DO_NOT_LEAK" };
  for (let index = 0; index < 10_000; index++) {
    deepObject = { nested: deepObject };
    deepArray = [deepArray];
  }
  for (const config of [deepObject, deepArray]) {
    const activity = {
      type: "simulation", question_set: "activity", simulation_template: "sim",
      payload_json: { instructions_en: "Do this", config, scoring: { pass_threshold: 1 }, success_criteria_en: "Done" },
    };
    let problems: ReturnType<typeof activityPublishProblems> | undefined;
    assert.doesNotThrow(() => { problems = activityPublishProblems(activity); });
    assert.ok(problems?.some((problem) => problem.field === "payload_json"));
  }

  let encodedConfig: unknown = JSON.stringify({ answerkey: "w1" });
  for (let index = 0; index < 8; index++) encodedConfig = JSON.stringify(encodedConfig);
  const encodedAnswerOnly = {
    type: "simulation", question_set: "activity", simulation_template: "sim",
    payload_json: { instructions_en: "Do this", config: encodedConfig, scoring: { pass_threshold: 1 }, success_criteria_en: "Done" },
  };
  assert.doesNotThrow(() => activityPublishProblems(encodedAnswerOnly));
  assert.ok(activityPublishProblems(encodedAnswerOnly).some((problem) => problem.field === "payload_json.config"));

  let deepLessonContent: unknown = { body: "content" };
  for (let index = 0; index < 10_000; index++) deepLessonContent = { nested: deepLessonContent };
  const deepLesson = {
    lesson: { findUnique: async () => ({ content_json: deepLessonContent, content_ar: null, content_en: null }) },
    activities: { findMany: async () => [] },
  };
  await assert.doesNotReject(lessonPublishProblems(deepLesson as never, 1));
  assert.ok((await lessonPublishProblems(deepLesson as never, 1)).some((problem) => problem.field === "content"));
});

test("brief metadata remains hidden because CUR defines it as answer-order authoring data", () => {
  const payload = {
    title: "Student title",
    instructions_en: "Student instructions",
    brief_en: "1 desktop PC, 2 open laptop",
    options: [{ id: "a", text_en: "A" }, { id: "b", text_en: "B" }],
    order: ["first", "second"],
    score_display: "2/3",
  };
  const student = publicPayload(payload) as any;
  assert.equal(student.title, "Student title");
  assert.equal(student.instructions_en, "Student instructions");
  assert.equal(student.brief_en, undefined);
  assert.deepEqual(student.options, payload.options);
  assert.deepEqual(student.order, payload.order);
  assert.equal(student.score_display, "2/3");
});
