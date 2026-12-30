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

test("illustration briefs and unlisted answer-key names never reach students", () => {
  const out = publicPayload({
    stem_en: "?",
    assets: [{ id: "board", url: "x.png", brief_en: "1 desktop PC, 2 open laptop", brief_ar: "١" }],
    answers: ["a"],
    correctAnswer: "a",
    answer_key: "a",
    right_option: "a",
    config: { items: [{ id: "a" }], correct_options: ["a"], isCorrect: true, resolution: "1920 × 1080" },
  }) as any;
  assert.deepEqual(out.assets, [{ id: "board", url: "x.png" }]);
  assert.equal(out.answers, undefined);
  assert.equal(out.correctAnswer, undefined);
  assert.equal(out.answer_key, undefined);
  assert.equal(out.right_option, undefined);
  // "resolution" only contains "solution" as letters; it is display data.
  assert.deepEqual(out.config, { items: [{ id: "a" }], resolution: "1920 × 1080" });
});

test("cleanText rejects NUL and lone surrogates, accepts real unicode", async () => {
  const { cleanText } = await import("../src/routes/admin/util");
  assert.equal(cleanText("plain"), true);
  assert.equal(cleanText("emoji 😀"), true);
  assert.equal(cleanText("bad \u0000"), false);
  assert.equal(cleanText("bad \ud800"), false);
  assert.equal(cleanText("bad \udc00"), false);
});

test("a future rubric answer key never reaches students, under any spelling", () => {
  const out = publicPayload({
    stem_en: "?",
    rubric: { criteria: [{ id: "a", points: 2 }] },
    rubrics: [{ id: "a" }],
    grading_rubric: "a",
    rubricCriteria: [{ id: "a" }],
    checks: [{ label: "x", rubric_en: "full marks for a", Rubric: "a" }],
    config: { items: [{ id: "a" }], rubric: { pass: 6 }, gradingRubricAr: "a" },
  }) as any;
  assert.equal(out.stem_en, "?");
  assert.equal(out.rubric, undefined);
  assert.equal(out.rubrics, undefined);
  assert.equal(out.grading_rubric, undefined);
  assert.equal(out.rubricCriteria, undefined);
  assert.deepEqual(out.checks, [{ label: "x" }]);
  assert.deepEqual(out.config, { items: [{ id: "a" }] });
});


test("compact answer aliases and JSON-encoded content are hidden", () => {
  const out = publicPayload({
    stem_en: "?",
    key: "b",
    correctanswers: ["b"],
    correctoption: "b",
    correctoptions: ["b"],
    rightanswer: "b",
    rightoption: "b",
    modelanswer: "b",
    modelanswers: ["b"],
    gradingrubric: "b",
    rubriccriteria: ["b"],
    nested: [{ correctanswers: ["b"], modelanswer: "b" }],
    details_json: JSON.stringify({ correctanswers: ["b"], key: "b", nested: { rightanswer: "b" } }),
  }) as any;
  for (const key of [
    "key", "correctanswers", "correctoption", "correctoptions", "rightanswer", "rightoption",
    "modelanswer", "modelanswers", "gradingrubric", "rubriccriteria",
  ]) assert.equal(out[key], undefined, key);
  assert.deepEqual(out.nested, [{}]);
  assert.deepEqual(JSON.parse(out.details_json), { nested: {} });

  const doubleEncoded = publicPayload({
    details_json: JSON.stringify(JSON.stringify({ correctanswers: ["b"], ["сorrect"]: "b" })),
  }) as any;
  assert.deepEqual(JSON.parse(JSON.parse(doubleEncoded.details_json)), {});
});


test("compact correct-id names and answer-name flags never reach students", () => {
  const out = publicPayload({
    stem_en: "?",
    correctids: ["h1"],
    correct_ids: ["h1"],
    "CORRECT-IDS": ["h1"],
    answerIds: ["h1"],
    hypotheses: [{ id: "h1", answer: true, correctName: true, correct_fix: true }, { id: "h2" }],
    details_json: JSON.stringify({ correctids: ["h1"], correctFix: "h1", answer_ids: ["h1"] }),
    resolution: "1920 × 1080",
  }) as any;

  assert.equal(out.correctids, undefined);
  assert.equal(out.correct_ids, undefined);
  assert.equal(out["CORRECT-IDS"], undefined);
  assert.equal(out.answerIds, undefined);
  assert.deepEqual(out.hypotheses, [{ id: "h1" }, { id: "h2" }]);
  assert.deepEqual(JSON.parse(out.details_json), {});
  assert.equal(out.resolution, "1920 × 1080");
});

test("BOM- and NBSP-prefixed JSON strings are stripped without altering ordinary text", () => {
  for (const prefix of ["\uFEFF", "\u00A0"]) {
    const out = publicPayload({
      details_json: `${prefix}${JSON.stringify({ correct_fix: "f1", label: "visible" })}`,
    }) as any;
    assert.deepEqual(JSON.parse(out.details_json), { label: "visible" }, `prefix ${prefix.charCodeAt(0).toString(16)}`);
  }

  const ordinary = "\u00A0ordinary text";
  assert.equal((publicPayload({ details_json: ordinary }) as any).details_json, ordinary);
});
test("answer-order lists are reordered regardless of key casing", () => {
  const list = ["s1", "s2", "s3", "s4", "s5", "s6"].map((id) => ({ id }));
  const lower = publicPayload({ id: "CASE", config: { palette: list } }) as any;
  const mixed = publicPayload({ id: "CASE", config: { Palette: list } }) as any;
  assert.deepEqual(mixed.config.Palette, lower.config.palette);
  assert.notDeepEqual(mixed.config.Palette.map((x: { id: string }) => x.id), list.map((x) => x.id));

  const upperRoot = publicPayload({ id: "CASE", Config: { Palette: list } }) as any;
  assert.deepEqual(upperRoot.Config.Palette, lower.config.palette);
  const duplicateRoots = publicPayload({ id: "CASE", config: { palette: list }, Config: { Palette: list } }) as any;
  assert.deepEqual(duplicateRoots.config.palette, lower.config.palette);
  assert.deepEqual(duplicateRoots.Config.Palette, lower.config.palette);
});
