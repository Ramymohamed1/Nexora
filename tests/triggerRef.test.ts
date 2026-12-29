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
  for (const [actId, , ref] of maps) {
    const r = normaliseTriggerRef(ref, payloadById.get(+actId));
    assert.equal(r.problem, undefined, `activity ${actId} ref ${ref}: ${r.problem}`);
  }
});

test("correct answer cannot be smuggled under another prefix or bare key", () => {
  for (const ref of ["options:a", "option:a", "correct", "correct:a", "stem_en", "stem_en:a", "options:b", "unknown:b", "verify:b"])
    assert.ok(normaliseTriggerRef(ref, payload).problem, ref);
  const sim = { hypotheses: [{ id: "h1", correct: true }, { id: "h2" }] };
  assert.ok(normaliseTriggerRef("hypotheses:h1", sim).problem);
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
