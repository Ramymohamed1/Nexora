import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { normaliseTriggerRef } from "../src/lib/triggerRef";
import { ANSWER_FLAG_KEYS, ANSWER_NAME_CORPUS, isAnswerKeyName, publicPayload } from "../src/lib/activityPayload";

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

test("payload values that cannot be converted to a string are skipped, not thrown on", () => {
  // Parsed from JSON, as in a request body: String() throws on each of these.
  const bad = JSON.parse('{"toString": 1}');
  const cases: [string, unknown, string][] = [
    ["option id", { options: [{ id: bad }] }, "x"],
    ["array option id", { options: [{ id: [bad] }] }, "x"],
    ["option flag", { options: [{ id: "a", correct: bad }] }, "x"],
    ["wrong action id", { wrong_actions: [{ id: bad }] }, "x"],
    ["wrong action entry", { wrong_actions: [bad] }, "x"],
    ["marked item id", { wrong_actions: ["x"], items: [{ id: bad, correct: true }] }, "action:zzz"],
    ["required link id", { required_links: [{ id: bad }] }, "x"],
    ["section id", { verify: [{ id: bad }] }, "verify:x"],
    ["forbidden link end a", { forbidden_links: [{ a: bad, b: "x" }] }, "forbidden_links:x"],
    ["forbidden link end b", { forbidden_links: [{ a: "x", b: bad }] }, "forbidden_links:x"],
  ];
  for (const [name, value, ref] of cases) assert.ok(normaliseTriggerRef(ref, value).problem, name);

  // A bad entry does not hide the valid ones beside it.
  const mixed = { options: [{ id: bad }, { id: "b" }], wrong_actions: [bad, "w1"] };
  assert.equal(normaliseTriggerRef("b", mixed).ref, "option:b");
  assert.equal(normaliseTriggerRef("w1", mixed).ref, "action:w1");
});

test("every seed misconception mapping uses the canonical prefixed format", () => {
  const sql = readFileSync("prisma/seeds/03_hardware_activities.sql", "utf8");
  const refs = [...sql.matchAll(/INSERT INTO activity_misconception[\s\S]*?;/g)]
    .flatMap((m) => [...m[0].matchAll(/\(\d+, \d+, '([^']+)'\)/g)].map((x) => x[1]));
  assert.ok(refs.length >= 600, `expected 600+ seed mappings, got ${refs.length}`);
  for (const ref of refs) assert.match(ref, /^[a-z_]+(:.+)?$/, ref);
});

test("all 308 seeded activities re-save: every seed mapping passes the validator", () => {
  const sql = readFileSync("prisma/seeds/03_hardware_activities.sql", "utf8");
  const tuples = (marker: string): string[][] => {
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
    return rows;
  };
  const acts = tuples("INSERT INTO activities (id, lesson_id, skill_id, type, question_set, simulation_template, variant_number, difficulty, title_ar, title_en, is_published, payload_json) OVERRIDING SYSTEM VALUE VALUES");
  const maps = tuples("INSERT INTO activity_misconception (activity_id, misconception_id, trigger_ref) VALUES");
  const payloadById = new Map(acts.map((a) => [+a[0], JSON.parse(a[11].replace(/::jsonb$/, ""))]));
  assert.equal(new Set(maps.map((m) => m[0])).size, 308);
  assert.equal(maps.length, 620);
  // Report every rejected mapping at once, not only the first.
  const rejected = maps.flatMap(([actId, , ref]) => {
    const { problem } = normaliseTriggerRef(ref, payloadById.get(+actId));
    return problem ? [`activity ${actId} ref ${ref}: ${problem}`] : [];
  });
  assert.deepEqual(rejected, []);
});

test("correct answer cannot be smuggled under another prefix or bare key", () => {
  for (const ref of ["options:a", "option:a", "correct", "correct:a", "stem_en", "stem_en:a", "options:b", "unknown:b", "verify:b"])
    assert.ok(normaliseTriggerRef(ref, payload).problem, ref);
  const sim = { hypotheses: [{ id: "h1", correct: true }, { id: "h2" }] };
  assert.ok(normaliseTriggerRef("hypotheses:h1", sim).problem);
  assert.equal(normaliseTriggerRef("hypotheses:h2", sim).ref, "hypotheses:h2");
});


test("answer-name true flags and hidden correct references cannot be trigger refs", () => {
  for (const key of ["answer", "correct_answer", "correctName", "correctname", "Correct-Name", "correct_name", "correctFix", "correct_fix"]) {
    const sim = { hypotheses: [{ id: "h1", [key]: true }, { id: "h2" }] };
    assert.match(normaliseTriggerRef("hypotheses:h1", sim).problem ?? "accepted", /is the correct answer/, key);
    assert.equal(normaliseTriggerRef("hypotheses:h2", sim).ref, "hypotheses:h2", key);
  }

  for (const key of ["correctids", "correct_ids", "Correct-Ids", "CORRECT_IDS", "answerids", "answer_ids"]) {
    const sim = { fixes: [{ id: "f1" }, { id: "f2" }], [key]: ["f1"] };
    assert.match(normaliseTriggerRef("fixes:f1", sim).problem ?? "accepted", /is the correct answer/, key);
    assert.equal(normaliseTriggerRef("fixes:f2", sim).ref, "fixes:f2", key);
  }

  const correctFix = { fixes: [{ id: "f1" }, { id: "f2" }], correct_fix: "f1" };
  assert.match(normaliseTriggerRef("fixes:f1", correctFix).problem ?? "accepted", /is the correct answer/);
  assert.equal(normaliseTriggerRef("fixes:f2", correctFix).ref, "fixes:f2");

  // Metadata that is hidden for other reasons is not an answer-id list.
  const legitimate = {
    fixes: [{ id: "f1" }, { id: "f2" }],
    answer_images: ["image-1"],
    resolution: "1920 × 1080",
    not_hidden: true,
  };
  assert.equal(normaliseTriggerRef("fixes:f2", legitimate).ref, "fixes:f2");
});

test("JSON-stringified, double-encoded, BOM, and NBSP answer keys are checked for triggers", () => {
  const encoded = {
    wrong_actions: [{ id: "w1" }],
    details_json: JSON.stringify({ config: { correct_fix: "w1" } }),
  };
  assert.match(normaliseTriggerRef("action:w1", encoded).problem ?? "accepted", /is the correct answer/);

  const encodedFlag = {
    wrong_actions: [{ id: "w1" }],
    details_json: JSON.stringify({ config: { actions: [{ id: "w1", isRight: true }] } }),
  };
  assert.match(normaliseTriggerRef("action:w1", encodedFlag).problem ?? "accepted", /is the correct answer/);

  const doubleEncoded = {
    wrong_actions: [{ id: "w1" }],
    details_json: JSON.stringify(JSON.stringify({ correctids: ["w1"] })),
  };
  assert.match(normaliseTriggerRef("action:w1", doubleEncoded).problem ?? "accepted", /is the correct answer/);

  for (const prefix of ["\uFEFF", "\u00A0"]) {
    const prefixed = {
      wrong_actions: [{ id: "w1" }],
      details_json: `${prefix}${JSON.stringify({ correct_fix: "w1" })}`,
    };
    assert.match(normaliseTriggerRef("action:w1", prefixed).problem ?? "accepted", /is the correct answer/, `prefix ${prefix.charCodeAt(0).toString(16)}`);
  }
});

test("negative markers and ordinary answer-adjacent display keys remain legitimate", () => {
  const sim = {
    hypotheses: [{ id: "h1", wrong: true, is_wrong: true }, { id: "h2" }],
    resolution: "1920 × 1080",
  };
  assert.equal(normaliseTriggerRef("hypotheses:h1", sim).ref, "hypotheses:h1");
  assert.equal(normaliseTriggerRef("hypotheses:h2", sim).ref, "hypotheses:h2");
});
test("a required step is not a misconception trigger (answer in required_order)", () => {
  const sim = {
    config: {
      palette: [{ id: "s_save" }, { id: "x_delete" }],
      required_order: ["s_save"],
    },
  };
  assert.ok(normaliseTriggerRef("palette:s_save", sim).problem);
  assert.equal(normaliseTriggerRef("palette:x_delete", sim).ref, "palette:x_delete");
  const labelled = { config: { palette: [{ id: "t1" }, { id: "t9" }], answer: { lbl_desktop: "t1" } } };
  assert.ok(normaliseTriggerRef("palette:t1", labelled).problem);
  assert.equal(normaliseTriggerRef("palette:t9", labelled).ref, "palette:t9");
  // Correct option smuggled through wrong_actions is still the answer.
  const smuggled = { options: [{ id: "a", correct: true }], wrong_actions: [{ id: "a" }] };
  assert.ok(normaliseTriggerRef("action:a", smuggled).problem);
});


test("string and numeric answer containers block each referenced item id", () => {
  const payload = {
    config: {
      metadata: {
        grading: "A",
        rubric: "full marks for X",
        expected_order: "b,a,c",
        expectedorder: "b,a",
        nested: [{ answerkeys: 7 }],
      },
    },
    hypotheses: ["A", "X", "a", "b", "c"].map((id) => ({ id })),
  };
  for (const id of ["A", "X", "a", "b", "c", "7"]) {
    assert.match(normaliseTriggerRef(`hypotheses:${id}`, payload).problem ?? "accepted", /is the correct answer/, id);
  }
  assert.deepEqual((publicPayload(payload) as any).config.metadata, { nested: [{}] });
});

test("compact ID-bearing answer and hidden flags reject the encoded item id", () => {
  const cases: [string, string, unknown][] = [
    ["answerkeys_opt1", "opt1", true],
    ["opt1_answerkeys", "opt1", true],
    ["answerKey2", "2", true],
    ["is_correct_opt1", "opt1", "true"],
    ["opt1_is_hidden", "opt1", 1],
    ["hidden_opt1", "opt1", true],
    ["isHiddenFlag_opt1", "opt1", "yes"],
    ["isHiddenFlag_opt1", "opt1", 1],
    ["isHiddenFlag_opt1", "opt1", "true"],
    ["hidden_opt1", "opt1", "yes"],
    ["hidden_opt1", "opt1", 1],
    ["hidden_opt1", "opt1", "true"],
    ["flagHidden42", "42", "true"],
    ["is_correctness_46", "46", 1],
    ["flag_answerkey_51", "51", true],
    ["52_answerkeys", "52", true],
    ["correctAB12", "AB12", true],
    ["XY12_hidden", "XY12", "yes"],
    ["modelAnswerAB12", "AB12", true],
    ["AB12_modelAnswer", "AB12", true],
    ["correct_42", "42", true],
    ["isCorrect_43", "43", "true"],
    ["flag_correct_44", "44", 1],
    ["hidden_flag_47", "47", "yes"],
    ["answer_flag_49", "49", true],
    ["49_correct", "49", true],
    ["50_is_hidden", "50", true],
  ];
  for (const [key, id, value] of cases) {
    const payload = { hypotheses: [{ id }, { id: "safe" }], config: { [key]: value } };
    assert.equal(isAnswerKeyName(key), true, key);
    assert.equal((publicPayload(payload) as any).config[key], undefined, `student: ${key}`);
    assert.match(normaliseTriggerRef(`hypotheses:${id}`, payload).problem ?? "accepted", /is the correct answer/, key);
    assert.equal(normaliseTriggerRef("hypotheses:safe", payload).ref, "hypotheses:safe", key);
  }
});

test("invisible Unicode in or around answer names is normalized identically", () => {
  const cases: [string, string][] = [
    ["ans\u200Bwerkeys", "a"],
    ["\uFEFFanswer_key", "b"],
    ["answer\u2060key", "c"],
    ["\u200Eis_correct_opt1", "opt1"],
  ];
  for (const [key, id] of cases) {
    const payload = { hypotheses: [{ id }, { id: "safe" }], config: { [key]: key.includes("is_correct") ? true : id } };
    assert.equal(isAnswerKeyName(key), true, JSON.stringify(key));
    assert.equal((publicPayload(payload) as any).config[key], undefined, JSON.stringify(key));
    assert.match(normaliseTriggerRef(`hypotheses:${id}`, payload).problem ?? "accepted", /is the correct answer/, JSON.stringify(key));
  }
});

test("one shared predicate governs the entire answer-name corpus and its spelling variants", () => {
  const variants = new Set<string>();
  for (const name of [...ANSWER_NAME_CORPUS, ...ANSWER_FLAG_KEYS]) {
    variants.add(name);
    variants.add(name.toUpperCase());
    variants.add(name.replace(/_/g, "-"));
    const compact = name.replace(/[^a-z0-9]/gi, "");
    variants.add(compact);
    variants.add(name.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase()));
    variants.add(`${name}_opt1`);
    variants.add(`opt1_${name}`);
    variants.add(`${compact}opt1`);
    variants.add(`opt1${compact}`);
    variants.add(`\u200B${name}`);
    variants.add(name.length > 3 ? `${name.slice(0, 3)}\u200B${name.slice(3)}` : `${name}\u2060`);
  }
  variants.add("answerKey2");
  variants.add("flag_correct_42");
  variants.add("correctness45");
  variants.add("isHiddenFlag_opt1");
  variants.add("opt1_is_hidden");
  variants.add("\u200Eis_correct_opt1");
  for (const key of variants) {
    assert.equal(isAnswerKeyName(key), true, `shared predicate: ${JSON.stringify(key)}`);
    const payload = { hypotheses: [{ id: "h1", [key]: true }, { id: "h2" }] };
    const student = publicPayload(payload) as any;
    assert.equal(student.hypotheses[0][key], undefined, `student hide: ${JSON.stringify(key)}`);
    assert.match(normaliseTriggerRef("hypotheses:h1", payload).problem ?? "accepted", /is the correct answer/, `trigger: ${JSON.stringify(key)}`);
    assert.equal(normaliseTriggerRef("hypotheses:h2", payload).ref, "hypotheses:h2", `safe item: ${JSON.stringify(key)}`);
  }
});

test("deep objects, arrays, and JSON-encoded payloads fail closed without throwing", () => {
  let deepObject: unknown = { answerkey: "DO_NOT_LEAK" };
  let deepArray: unknown = { answerkey: "DO_NOT_LEAK" };
  for (let index = 0; index < 10_000; index++) {
    deepObject = { nested: deepObject };
    deepArray = [deepArray];
  }
  for (const nested of [deepObject, deepArray]) {
    const payload = { wrong_actions: ["w1"], nested };
    let result: ReturnType<typeof normaliseTriggerRef> | undefined;
    assert.doesNotThrow(() => { result = normaliseTriggerRef("action:w1", payload); });
    assert.match(result?.problem ?? "accepted", /malformed or nested too deeply/);
  }
  let encoded = JSON.stringify({ wrong_actions: ["w1"], answerkey: "w1" });
  for (let index = 0; index < 8; index++) encoded = JSON.stringify(encoded);
  assert.match(normaliseTriggerRef("action:w1", encoded).problem ?? "accepted", /malformed or nested too deeply|correct answer/);
  assert.match(normaliseTriggerRef("action:w1", { wrong_actions: ["w1"], details_json: '\"{\"answerkey\":\"w1\"' }).problem ?? "accepted", /malformed or nested too deeply/);
});

test("legitimate display fields remain visible and do not turn a wrong trigger into an answer", () => {
  const payload = {
    title: "Visible title",
    instructions_en: "Visible instructions",
    options: [{ id: "a", text_en: "Option A" }, { id: "b", text_en: "Option B" }],
    hypotheses: [{ id: "h1", order: 1, score_display: "2/3", title: "Visible item" }, { id: "h2" }],
    resolution: "1920 × 1080",
    not_hidden: true,
  };
  const student = publicPayload(payload) as any;
  assert.equal(student.title, "Visible title");
  assert.equal(student.instructions_en, "Visible instructions");
  const h1 = student.hypotheses.find((h: any) => h.id === "h1");
  assert.equal(h1.order, 1);
  assert.equal(h1.score_display, "2/3");
  assert.equal(h1.title, "Visible item");
  assert.equal(student.resolution, "1920 × 1080");
  assert.equal(student.not_hidden, true);
  assert.equal(normaliseTriggerRef("hypotheses:h1", payload).ref, "hypotheses:h1");
});
