import assert from "node:assert/strict";
import test from "node:test";
import { publicPayload } from "../src/lib/activityPayload";
import { lessonPublishProblems } from "../src/lib/curriculumInvariants";
import { activityPublishProblems } from "../src/lib/publishRules";
import { normaliseTriggerRef } from "../src/lib/triggerRef";

const served = (extra: object) => publicPayload({ stem_en: "q", ...extra }) as any;
const refused = (ref: string, payload: unknown, message = ref) =>
  assert.match(normaliseTriggerRef(ref, payload).problem ?? "accepted", /is the correct answer/, message);
const two = [{ id: "a", text_en: "A" }, { id: "b", text_en: "B" }];
const fixes = [{ id: "f1" }, { id: "f2" }];

test("run-together answer names are hidden and refused; ordinary words stay", () => {
  for (const key of ["correctindex", "answerindex", "correctvalue", "correctanswerids", "correctsequence", "correctpairs",
    "acceptedanswers", "validanswers", "rightorder", "correctfeedback", "optioncorrect", "correctresponse",
    "solutionorder", "expectedvalue", "answertext", "rationaleids"]) {
    assert.equal(served({ [key]: ["f1"] })[key], undefined, key);
    refused("fixes:f1", { fixes, [key]: ["f1"] }, key);
  }
  for (const key of ["misconceptionid", "explanationtext", "feedbacktext"]) assert.equal(served({ [key]: "x" })[key], undefined, key);
  const words = { resolution: "x", screenresolution: "x", correction: "x", correctiveactions: "x", autocorrect: "x", upgrading: "x", unexpected: "x" };
  assert.deepEqual(served(words), { stem_en: "q", ...words });
});

test("inverse markers and alias markers never reach students", () => {
  for (const key of ["not_correct", "is_not_correct", "not_right", "incorrect", "is_incorrect", "isIncorrect", "is_false",
    "distractor", "is_distractor", "is_best", "is_optimal", "is_planted", "is_faulty"]) {
    assert.equal(served({ options: [{ id: "a", [key]: true }] }).options[0][key], undefined, key);
  }
  for (const key of ["incorrect_options", "distractors", "wrong_option_ids", "not_correct_option_ids", "best_option_id", "accepted", "accepted_ids"]) {
    assert.equal(served({ [key]: ["b"] })[key], undefined, key);
  }
  for (const key of ["incorrect", "wrong", "not_correct"]) {
    refused("hypotheses:h1", { hypotheses: [{ id: "h1", [key]: false }, { id: "h2", [key]: true }] }, key);
  }
  for (const key of ["best_option_id", "accepted"]) refused("option:b", { options: two, [key]: "b" }, key);
});

test("planted-fault spellings are hidden and refused", () => {
  for (const key of ["hidden_fault_id", "hidden_faults", "hiddenfaultid", "planted_problem", "planted_faults", "planted_problem_ids"]) {
    const payload = { config: { [key]: "h2", hypotheses: [{ id: "h1" }, { id: "h2" }] } };
    assert.equal((publicPayload(payload) as any).config[key], undefined, key);
    refused("hypotheses:h2", payload, key);
    assert.equal(normaliseTriggerRef("hypotheses:h1", payload).ref, "hypotheses:h1", key);
  }
});

test("flags that carry ids and rationale id lists block those ids only", () => {
  const cases: [string, unknown][] = [["correct", ["f1"]], ["correct", "f1"], ["is_correct", ["f1"]], ["right", ["f1"]],
    ["safe", ["f1"]], ["hidden", "f1"], ["points_to_fault", "f1"], ["hidden_fault", { f1: true }], ["passing", "f1"],
    ["valid", { f1: true }], ["correct", { fixes: ["f1"] }], ["rationale_ids", ["f1"]], ["rationales", ["f1"]]];
  for (const [key, value] of cases) {
    refused("fixes:f1", { fixes, [key]: value }, key);
    assert.equal(normaliseTriggerRef("fixes:f2", { fixes, [key]: value }).ref, "fixes:f2", key);
  }
  refused("fixes:f1", { fixes: [{ id: "f1", correct: "y" }, { id: "f2" }] });
});

test("explanatory prose does not block a wrong option", () => {
  for (const key of ["correct_feedback", "correct_explanation", "answer_explanation"]) {
    const payload = { options: [two[0], { ...two[1], correct: true }], [key]: "A router joins a network to another." };
    assert.equal(normaliseTriggerRef("option:a", payload).ref, "option:a", key);
  }
});

test("per-choice marks are hidden; shape points stay", () => {
  const out = served({ options: [{ id: "a", score: 0, points: 0 }, { id: "b", score: 10, marks: "1" }], config: { actions: [{ id: "x", points: 5 }], items: [{ id: "s", points: "0,0 9,9" }] } });
  for (const o of out.options) assert.deepEqual(Object.keys(o), ["id"]);
  assert.deepEqual(out.config.actions, [{ id: "x" }]);
  assert.deepEqual(out.config.items, [{ id: "s", points: "0,0 9,9" }]);
});

test("nested answer images are hidden and cannot be a simulation's only config", () => {
  const payload = { instructions_en: "Do", config: { answer_images: ["solved.png"] }, scoring: { pass_threshold: 1 }, success_criteria_en: "ok" };
  assert.deepEqual((publicPayload(payload) as any).config, {});
  assert.ok(activityPublishProblems({ type: "simulation", question_set: "activity", simulation_template: "BC", payload_json: payload })
    .some((p) => p.field === "payload_json.config"));
});

test("answer-ordered lists are reordered outside config too", () => {
  const list = ["right", "w1", "w2", "w3", "w4", "w5"].map((id) => ({ id }));
  const out = served({ hypotheses: list, config: { hypotheses: list }, options: list });
  assert.deepEqual(out.hypotheses, out.config.hypotheses);
  assert.deepEqual(out.options, list);
});

test("lesson prose that opens like JSON still counts as content", async () => {
  for (const content_en of ['{"name": "Sara"} is a JSON object.', '["Delete"] removes a file.']) {
    const db = { lesson: { findUnique: async () => ({ content_en, content_ar: null, content_json: null }) }, activities: { findMany: async () => [] } };
    assert.ok(!(await lessonPublishProblems(db as never, 1)).some((p) => p.field === "content"), content_en);
  }
});

test("oversized keys fail closed and long identifiers do not stall the server", () => {
  assert.equal(publicPayload({ stem_en: "q", ["pass.".repeat(2000)]: 1 }), null);
  const started = Date.now();
  assert.ok(publicPayload({ stem_en: "q", note: "{" + "a".repeat(60_000) }));
  assert.ok(Date.now() - started < 4000, "identifier scan must be linear");
});

test("second pass: compounds, inverse, fault, flag-value and grading variants", () => {
  for (const key of ["maincorrectoption", "hardwaresolution", "codegrading", "correctingredients", "option_incorrect",
    "incorrect_actions", "incorrect_steps", "wrong_steps", "wrong_hypotheses", "false_options", "false_statements",
    "hidden_fault_component", "hidden_fault_hypothesis", "planted_fault_component", "hidden_component", "planted_error",
    "safe_actions", "safe_options", "safeChoice", "true_options", "true_statements", "valid_actions", "rightstep"]) {
    assert.equal(served({ [key]: ["f1"] })[key], undefined, key);
  }
  for (const key of ["maincorrectoption", "hardwaresolution", "codegrading", "correctingredients", "hidden_fault_component",
    "planted_error", "safe_actions", "true_statements", "rightstep", "rationale_option_ids"]) {
    refused("fixes:f1", { fixes, [key]: ["f1"] }, key);
  }
  for (const value of ["f1 f2", "f1/f2", [["f1"]]]) refused("fixes:f1", { fixes, correct: value }, JSON.stringify(value));
  refused("fixes:f1", { fixes, rationales: "f1" });
  refused("option:2", { options: [{ id: 1 }, { id: 2 }], true_answer: 2 });
  for (const key of ["grade", "weight", "point", "mark", "credit", "scores"]) {
    assert.equal(served({ options: [{ id: "a", [key]: 0 }] }).options[0][key], undefined, key);
  }
});

test("second pass: ordinary names stay visible and numeric flags do not block ids", () => {
  const legit = { safe_mode: 1, hidden_files: 1, hidden_partition: 1, true_value: 1, valid_ip_range: 1, screen_resolution: 1,
    resolution_options: 1, corrective_actions: 1, incorrect_password_message: "x" };
  assert.deepEqual(served(legit), { stem_en: "q", ...legit });
  const options = [{ id: 1 }, { id: 2 }, { id: 3, correct: true }];
  for (const config of [{ safe: 1 }, { pass: 2 }]) {
    for (const ref of ["option:1", "option:2"]) assert.equal(normaliseTriggerRef(ref, { options, config }).ref, ref);
  }
});

test("third pass: judged item references are caught whatever the noun", () => {
  const items = [{ id: "s_save" }, { id: "x_delete" }];
  for (const [key, value] of [["wrong_causes", ["s_save"]], ["incorrect_responses", "s_save"], ["unsafe_parts", { s_save: true }]] as const) {
    assert.equal(served({ fixes: items, [key]: value })[key], undefined, key);
    assert.equal(normaliseTriggerRef("fixes:s_save", { fixes: items, [key]: value }).ref, "fixes:s_save", key);
  }
  for (const [key, value] of [["safe_components", ["s_save"]], ["winning_choice", "s_save"], ["root_cause", "s_save"],
    ["rationale_choice", "s_save"], ["correct", "s_save and x_delete"], ["true_causes", [["s_save"]]]] as const) {
    assert.equal(served({ fixes: items, [key]: value })[key], undefined, key);
    refused("fixes:s_save", { fixes: items, [key]: value }, key);
  }
  for (const key of ["safe_component", "winning", "wrong_part"]) {
    assert.equal(served({ fixes: [{ id: "f1", [key]: true }] }).fixes[0][key], undefined, key);
  }
  refused("fixes:f1", { fixes: [{ id: "f1", safe_component: true }, { id: "f2" }] });
  refused("fixes:f1", { fixes: [{ id: "f1", wrong_part: false }, { id: "f2" }] });
});

test("third pass: item grading is hidden in any list; labels and switches are not", () => {
  for (const key of ["points", "points_awarded", "score_value", "weighting"]) {
    assert.equal(served({ config: { components: [{ id: "c1", [key]: 5 }] } }).config.components[0][key], undefined, key);
  }
  const legit = { items: [{ id: "a" }], default_selection: "a", safe_mode: true, hidden_files: ["secret.txt"],
    false_label: "False", incorrect_password_message: "Wrong password" };
  assert.deepEqual(served(legit), { stem_en: "q", ...legit });
  for (const key of ["pass_flag", "is_safe_flag", "flag_valid"]) {
    const payload = { options: [{ id: 1 }, { id: 2, correct: true }], config: { [key]: 1 } };
    assert.equal(normaliseTriggerRef("option:1", payload).ref, "option:1", key);
  }
});

test("fourth pass: wrapped references, negated verdicts and grading synonyms", () => {
  const items = [{ id: "s_save" }, { id: "x_delete" }];
  for (const value of ['["s_save"]', { ids: ["s_save"] }, [{ id: "s_save" }], { s_save: 1 }]) {
    assert.equal(served({ fixes: items, safe_components: value }).safe_components, undefined, JSON.stringify(value));
    refused("fixes:s_save", { fixes: items, safe_components: value }, JSON.stringify(value));
  }
  assert.equal(served({ fixes: items, wrong_causes: '["s_save"]' }).wrong_causes, undefined);
  for (const key of ["not_safe", "not_valid", "no_fault", "not_faulty"]) {
    const payload = { fixes: [{ id: "f1", [key]: true }, { id: "f2" }] };
    assert.equal(normaliseTriggerRef("fixes:f1", payload).ref, "fixes:f1", key);
    assert.equal(served(payload).fixes.find((f: any) => f.id === "f1")[key], undefined, key);
  }
  for (const key of ["validation_required", "justify", "safety_critical"]) {
    const payload = { fixes: [{ id: "f1", [key]: true }, { id: "f2" }] };
    assert.equal(served(payload).fixes.find((f: any) => f.id === "f1")[key], true, key);
    assert.equal(normaliseTriggerRef("fixes:f1", payload).ref, "fixes:f1", key);
  }
  for (const key of ["penalty", "points_if_selected", "score_delta"]) {
    assert.equal(served({ options: [{ id: "a", [key]: 5 }] }).options[0][key], undefined, key);
  }
});
