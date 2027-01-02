import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { before, after } from "node:test";
import yaml from "js-yaml";
import { ANSWER_FLAG_KEYS, ANSWER_REFERENCE_KEYS, publicPayload } from "../src/lib/activityPayload";
import { normaliseTriggerRef } from "../src/lib/triggerRef";

const enabled = Boolean(process.env.TEST_DATABASE_URL || process.env.CI);
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "postgresql://u:p@localhost:5432/db";
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "integration-test-secret-32-characters!!";
process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";

const camel = (k: string) => k.replace(/_(.)/g, (_m, c: string) => c.toUpperCase());
const FLAGS = [...new Set(ANSWER_FLAG_KEYS.flatMap((k) => [k, camel(k)]))];
const flagged = (key: string) => ({ task_en: "t", config: { hypotheses: [{ id: "h1", [key]: true }, { id: "h2" }] } });

test("A1: every answer flag is hidden from students and refused as a trigger", () => {
  for (const key of FLAGS) {
    assert.match(normaliseTriggerRef("hypotheses:h1", flagged(key)).problem ?? "accepted", /is the correct answer/, key);
    assert.equal(normaliseTriggerRef("hypotheses:h2", flagged(key)).ref, "hypotheses:h2", key);
    assert.equal((publicPayload(flagged(key)) as any).config.hypotheses.find((h: any) => h.id === "h1")[key], undefined, key);
  }
  for (const key of ANSWER_REFERENCE_KEYS.flatMap((k) => [k, camel(k)])) {
    for (const value of ["h1", ["h1"], [{ id: "h1", note: "h2" }]]) {
      const payload = { config: { [key]: value, hypotheses: [{ id: "h1" }, { id: "h2" }] } };
      assert.ok(normaliseTriggerRef("hypotheses:h1", payload).problem, key);
      assert.equal(normaliseTriggerRef("hypotheses:h2", payload).ref, "hypotheses:h2", key);
    }
  }
});

test("A1b: compact answer-marker aliases are hidden and correct aliases are refused as triggers", () => {
  const positive = [
    "right", "is_right", "isRight", "IS-RIGHT",
    "valid", "Valid",
    "pass", "passing", "is_pass", "isPass", "is_passing", "isPassing",
    "is_answer", "true_answer", "isAnswer", "trueAnswer",
  ];

  for (const key of positive) {
    const payload = flagged(key);
    const item = (publicPayload(payload) as any).config.hypotheses.find((h: any) => h.id === "h1");
    assert.equal(item[key], undefined, `student payload: ${key}`);
    assert.match(
      normaliseTriggerRef("hypotheses:h1", payload).problem ?? "accepted",
      /is the correct answer/,
      `trigger validation: ${key}`,
    );
  }

  // A stringified numeric flag is equivalent to numeric 1 for trigger validation.
  for (const value of [true, 1, "true", "correct", "1"]) {
    const payload = {
      task_en: "t",
      config: {
        hypotheses: [{ id: "h1", isRight: value }, { id: "h2" }],
      },
    };
    assert.match(
      normaliseTriggerRef("hypotheses:h1", payload).problem ?? "accepted",
      /is the correct answer/,
      `isRight=${String(value)}`,
    );
  }

  // Negative markers are hidden, but do not turn a wrong item into a correct one.
  for (const key of ["wrong", "is_wrong", "isWrong", "IS-WRONG"]) {
    const payload = flagged(key);
    const item = (publicPayload(payload) as any).config.hypotheses.find((h: any) => h.id === "h1");
    assert.equal(item[key], undefined, `student payload: ${key}`);
    assert.equal(normaliseTriggerRef("hypotheses:h1", payload).ref, "hypotheses:h1", key);
  }

  // Compact/case aliases must also be removed when the payload is JSON encoded.
  const encoded = publicPayload({
    details_json: JSON.stringify({
      config: {
        "IS-RIGHT": true,
        is_wrong: true,
        passing: true,
        true_answer: true,
      },
    }),
  }) as any;
  assert.deepEqual(JSON.parse(encoded.details_json), { config: {} });

  // The same guarantee holds for double-encoded JSON.
  const doubleEncoded = publicPayload({
    details_json: JSON.stringify(JSON.stringify({
      config: {
        isRight: true,
        "I_S-RIGHT": true,
        is_wrong: true,
      },
    })),
  }) as any;
  assert.deepEqual(JSON.parse(JSON.parse(doubleEncoded.details_json)), { config: {} });
});

test("A3/A4: the committed OpenAPI spec matches the routes", () => {
  const spec = yaml.load(readFileSync("docs/openapi.yaml", "utf8")) as any;
  const responses = (path: string, method: string) => spec.paths[path][method].responses;
  for (const [path, method] of [
    ["/admin/competencies", "post"],
    ["/admin/competencies/{competencyId}", "patch"],
    ["/admin/lessons/{lessonId}/publish", "post"],
    ["/admin/activities/{activityId}/misconceptions", "put"],
  ]) assert.ok(responses(path, method)["409"], `${method} ${path}`);
  assert.match(responses("/admin/activities/{activityId}", "delete")["409"].description, /published lesson/);
  assert.match(responses("/admin/lessons/{lessonId}", "delete")["409"].description, /published skill/);
  assert.equal(responses("/admin/activities/{activityId}/hints", "put")["422"].content["application/json"].example.code, "HINTS_NOT_ALLOWED");
  assert.equal(spec.components.schemas.Lesson.properties.is_locked.type, "boolean");
});

let base = "";
let server: import("node:http").Server;
let prisma: any;
let token = "";
const suffix = `${Date.now() % 100000}`;
const tag = `RF${suffix}`;

async function req(method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
async function make(path: string, body: unknown): Promise<number> {
  const res = await req("POST", path, body);
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.data.id;
}

const quizPayload = { stem_en: "q", options: [{ id: "a", text_en: "A", correct: true }, { id: "b", text_en: "B" }] };
let domain = 0;
let comp = 0;
const newSkill = (n: string) => make("/admin/skills", { competency_id: comp, code: `${tag}${n}`, title_ar: "a", title_en: "a" });
async function completeLesson(n: string, skill: number) {
  const lesson = await make("/admin/lessons", {
    domain_id: domain, unit: "1", code: `${tag}${n}`, title_ar: "a", title_en: "a", content_en: "x",
    skills: [{ skill_id: skill, role_in_lesson: "primary", weight: 1 }],
  });
  const shared = { lesson_id: lesson, skill_id: skill, is_published: true };
  const quiz = await make("/admin/activities", { ...shared, type: "single_choice", question_set: "quiz", payload_json: quizPayload });
  await make("/admin/activities", { ...shared, type: "practical_task", question_set: "activity", payload_json: { task_en: "t", success_criteria: "s" } });
  return { lesson, quiz };
}

before(async () => {
  if (!enabled) return;
  const jwt = (await import("jsonwebtoken")).default;
  const { createApp } = await import("../src/app");
  prisma = (await import("../src/lib/prisma")).prisma;
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  const admin = await prisma.users.create({ data: { username: `rfadm${suffix}`, password_hash: "x", role: "admin" } });
  token = jwt.sign({ sub: admin.id, role: "admin", scope: "full" }, process.env.JWT_ACCESS_SECRET!, { algorithm: "HS256" });
  domain = await make("/admin/domains", { code: tag, title_ar: "a", title_en: "a" });
  comp = await make("/admin/competencies", { domain_id: domain, title_ar: "a", title_en: "a" });
});
after(async () => {
  if (!enabled) return;
  // Do not leave the deliberately invalid rows published for later checks (db:check).
  await prisma.lesson.updateMany({ where: { domain_id: domain }, data: { is_published: false } });
  await prisma.skills.updateMany({ where: { competency_id: comp }, data: { is_published: false } });
  server?.close();
  await prisma?.$disconnect();
});

test("A1: mapping an answer-marked item is a 422", { skip: !enabled }, async () => {
  const skill = await newSkill("a1");
  const lesson = await make("/admin/lessons", { domain_id: domain, unit: "1", code: `${tag}A1`, title_ar: "a", title_en: "a" });
  const misconception = await make("/admin/misconceptions", { skill_id: skill, code: `${tag}M`, description_ar: "a", description_en: "a" });
  for (const key of FLAGS) {
    const activity = await make("/admin/activities", { lesson_id: lesson, skill_id: skill, type: "troubleshooting", question_set: "practice", payload_json: flagged(key) });
    const res = await req("PUT", `/admin/activities/${activity}/misconceptions`, { mappings: [{ misconception_id: misconception, trigger_ref: "hypotheses:h1" }] });
    assert.equal(res.status, 422, key);
  }
});

test("A2: pre-existing skill problems do not block, new ones still do", { skip: !enabled }, async () => {
  const prerequisite = await newSkill("p");
  const skill = await newSkill("s");
  const first = await completeLesson("L1", skill);
  const second = await completeLesson("L2", skill);
  // Invalid state the API cannot create: published skill, unpublished required prerequisite.
  await prisma.skills.update({ where: { id: skill }, data: { is_published: true } });
  await prisma.skill_prerequisite.create({ data: { skill_id: skill, prerequisite_skill_id: prerequisite, requirement_type: "required" } });

  assert.equal((await req("PATCH", `/admin/lessons/${first.lesson}`, { title_en: "b" })).status, 200);
  assert.equal((await req("PATCH", `/admin/skills/${skill}`, { title_en: "b" })).status, 200);
  assert.equal((await req("PATCH", `/admin/lessons/${first.lesson}`, { is_published: true })).status, 200);
  assert.equal((await req("POST", `/admin/lessons/${second.lesson}/publish`)).status, 200);

  assert.equal((await req("PATCH", `/admin/lessons/${first.lesson}`, { content_en: null })).status, 409);
  assert.equal((await req("POST", `/admin/lessons/${second.lesson}/unpublish`)).status, 200);
  assert.equal((await req("POST", `/admin/lessons/${first.lesson}/unpublish`)).status, 409);
  const another = await newSkill("q");
  const worse = await req("PUT", `/admin/skills/${skill}/prerequisites`, {
    prerequisites: [prerequisite, another].map((id) => ({ prerequisite_skill_id: id, requirement_type: "required" })),
  });
  assert.equal(worse.status, 409);
});

test("A2: one of two broken activities can be fixed", { skip: !enabled }, async () => {
  const skill = await newSkill("t");
  const { lesson, quiz } = await completeLesson("L3", skill);
  assert.equal((await req("POST", `/admin/lessons/${lesson}/publish`)).status, 200);
  const extra = () => make("/admin/activities", { lesson_id: lesson, skill_id: skill, type: "single_choice", question_set: "practice", is_published: true, payload_json: quizPayload });
  const one = await extra();
  const two = await extra();
  await prisma.activities.updateMany({ where: { id: { in: [one, two] } }, data: { payload_json: {} } });

  assert.equal((await req("PATCH", `/admin/activities/${one}`, { payload_json: quizPayload })).status, 200);
  assert.equal((await req("DELETE", `/admin/activities/${quiz}`)).status, 409);
  assert.equal((await req("DELETE", `/admin/activities/${two}`)).status, 204);
});

test("A5: competency delete audits the title as it is under the lock", { skip: !enabled }, async () => {
  const id = await make("/admin/competencies", { domain_id: domain, title_ar: "a", title_en: "Old title" });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const holder = prisma.$transaction(async (tx: any) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('nexora:curriculum-admin'))`;
    await gate;
    await tx.competencies.update({ where: { id }, data: { title_en: "New title" } });
  });
  await new Promise((r) => setTimeout(r, 300));
  const pending = req("DELETE", `/admin/competencies/${id}`);
  await new Promise((r) => setTimeout(r, 500));
  release();
  await holder;
  assert.equal((await pending).status, 204);
  const row = await prisma.audit_log.findFirst({ where: { action: "competency.delete", target_id: id } });
  assert.equal(row.details_json.title_en, "New title");
});
