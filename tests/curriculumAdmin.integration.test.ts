import assert from "node:assert/strict";
import test, { before, after } from "node:test";

// Runs only against a real Postgres (CI service / TEST_DATABASE_URL). Unit CI
// without a database skips it instead of failing on connection errors.
const enabled = Boolean(process.env.TEST_DATABASE_URL || process.env.CI);
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "postgresql://u:p@localhost:5432/db";
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || "integration-test-secret-32-characters!!";
process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";

let base = "";
let server: import("node:http").Server;
let prisma: any;
let adminToken = "";
let studentToken = "";
const suffix = `${Date.now() % 100000}`;
const ids: Record<string, number> = {};

async function req(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
const quizPayload = {
  stem_en: "Pick one",
  stem_ar: "اختر",
  options: [
    { id: "a", text_en: "A", text_ar: "أ", correct: true },
    { id: "b", text_en: "B", text_ar: "ب", correct: false },
  ],
};

before(async () => {
  if (!enabled) return;
  const jwt = (await import("jsonwebtoken")).default;
  const { createApp } = await import("../src/app");
  prisma = (await import("../src/lib/prisma")).prisma;
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  const admin = await prisma.users.create({ data: { username: `adm${suffix}`, password_hash: "x", role: "admin" } });
  const studentUser = await prisma.users.create({ data: { username: `stu${suffix}`, password_hash: "x", role: "student" } });
  const profile = await prisma.student_profile.create({
    data: { user_id: studentUser.id, display_name: "Test", birth_date: new Date("2012-01-01") },
  });
  ids.student = profile.id;
  adminToken = jwt.sign({ sub: admin.id, role: "admin", scope: "full" }, process.env.JWT_ACCESS_SECRET!, { algorithm: "HS256" });
  studentToken = jwt.sign({ sub: studentUser.id, role: "student", scope: "full" }, process.env.JWT_ACCESS_SECRET!, { algorithm: "HS256" });
});
after(async () => {
  if (!enabled) return;
  server?.close();
  await prisma?.$disconnect();
});

test("auth: admin routes reject anonymous and student tokens", { skip: !enabled }, async () => {
  assert.equal((await req("GET", "/admin/domains")).status, 401);
  assert.equal((await req("GET", "/admin/domains", studentToken)).status, 403);
});

test("CRUD + pagination/counts + publish flow + graph/cycle + visibility", { skip: !enabled }, async () => {
  const domain = await req("POST", "/admin/domains", adminToken, { code: `D${suffix}`, title_ar: "مجال", title_en: "Domain" });
  assert.equal(domain.status, 201);
  ids.domain = domain.json.data.id;
  const comp = await req("POST", "/admin/competencies", adminToken, { domain_id: ids.domain, title_ar: "كفاءة", title_en: "Comp" });
  assert.equal(comp.status, 201);
  ids.comp = comp.json.data.id;

  const domains = await req("GET", "/admin/domains?page=1&limit=1", adminToken);
  assert.equal(domains.status, 200);
  assert.equal(domains.json.data.length, 1);
  assert.ok(domains.json.meta.total >= 1);
  const comps = await req("GET", `/admin/competencies?domainId=${ids.domain}`, adminToken);
  assert.equal(comps.json.data[0].skill_count, 0);

  const skill = await req("POST", "/admin/skills", adminToken, { competency_id: ids.comp, code: `S${suffix}`, title_ar: "مهارة", title_en: "Skill" });
  assert.equal(skill.status, 201);
  ids.skill = skill.json.data.id;
  const skill2 = await req("POST", "/admin/skills", adminToken, { competency_id: ids.comp, code: `T${suffix}`, title_ar: "مهارة٢", title_en: "Skill2" });
  ids.skill2 = skill2.json.data.id;

  // Publishing a skill with no content is refused.
  assert.equal((await req("PATCH", `/admin/skills/${ids.skill}`, adminToken, { is_published: true })).status, 422);

  const lesson = await req("POST", "/admin/lessons", adminToken, {
    domain_id: ids.domain, unit: "U1", code: `L${suffix}`, title_ar: "درس", title_en: "Lesson",
    content_en: "Content", skills: [{ skill_id: ids.skill, role_in_lesson: "primary", weight: 1 }],
  });
  assert.equal(lesson.status, 201);
  ids.lesson = lesson.json.data.id;
  assert.equal((await req("POST", `/admin/lessons/${ids.lesson}/publish`, adminToken)).status, 422);

  const quiz = await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "single_choice", question_set: "quiz",
    is_published: true, payload_json: quizPayload,
  });
  assert.equal(quiz.status, 201);
  ids.quiz = quiz.json.data.id;
  const practical = await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "practical_task", question_set: "activity",
    is_published: true, payload_json: { instructions_en: "Do it", success_criteria_en: "Done" },
  });
  assert.equal(practical.status, 201);
  ids.practical = practical.json.data.id;

  // Student cannot see a published activity inside an unpublished lesson.
  assert.equal((await req("GET", `/activities/${ids.quiz}`, studentToken)).status, 404);
  const list = await req("GET", `/activities?lessonId=${ids.lesson}`, studentToken);
  assert.equal(list.json.data.length, 0);

  assert.equal((await req("POST", `/admin/lessons/${ids.lesson}/publish`, adminToken)).status, 200);
  assert.equal((await req("GET", `/activities/${ids.quiz}`, studentToken)).status, 404); // skill still unpublished
  assert.equal((await req("PATCH", `/admin/skills/${ids.skill}`, adminToken, { is_published: true })).status, 200);
  assert.equal((await req("GET", `/activities/${ids.quiz}`, studentToken)).status, 200);

  // Unpublishing the only quiz would break the published lesson.
  assert.equal((await req("PATCH", `/admin/activities/${ids.quiz}`, adminToken, { is_published: false })).status, 409);
  // Unpublishing the lesson would strand the published skill.
  assert.equal((await req("POST", `/admin/lessons/${ids.lesson}/unpublish`, adminToken)).status, 409);

  // Cycle + graph.
  const ok = await req("PUT", `/admin/skills/${ids.skill2}/prerequisites`, adminToken, {
    prerequisites: [{ prerequisite_skill_id: ids.skill, requirement_type: "required" }],
  });
  assert.equal(ok.status, 200);
  const cycle = await req("PUT", `/admin/skills/${ids.skill}/prerequisites`, adminToken, {
    prerequisites: [{ prerequisite_skill_id: ids.skill2, requirement_type: "required" }],
  });
  assert.equal(cycle.status, 422);
  const graph = await req("GET", "/admin/skills/graph", adminToken);
  assert.equal(graph.status, 200);
  assert.ok(graph.json.data.edges.some((e: any) => e.skill_id === ids.skill2));
});

test("delete dependency counts include learner-data relations", { skip: !enabled }, async () => {
  await prisma.misconception.create({ data: { skill_id: ids.skill, code: `M${suffix}`, description_ar: "x", description_en: "x" } });
  await prisma.learning_gap.create({ data: { student_id: ids.student, skill_id: ids.skill, gap_severity: "high" } });
  await prisma.challenge_attempt.create({ data: { student_id: ids.student, skill_id: ids.skill } });
  await prisma.recommendation.create({ data: { student_id: ids.student, skill_id: ids.skill, type: "prerequisite_review" } });
  const res = await req("DELETE", `/admin/skills/${ids.skill}`, adminToken);
  assert.equal(res.status, 409);
  const fields = res.json.error.details.map((d: any) => d.field);
  for (const f of ["learning_gap", "challenge_attempt", "recommendation", "misconception"]) assert.ok(fields.includes(f), f);
  assert.equal((await req("DELETE", `/admin/domains/${ids.domain}`, adminToken)).status, 409);
  assert.equal((await req("DELETE", `/admin/lessons/${ids.lesson}`, adminToken)).status, 409);
});

test("concurrent opposite prerequisite writes cannot both create a cycle", { skip: !enabled }, async () => {
  const mk = async (code: string) =>
    (await req("POST", "/admin/skills", adminToken, { competency_id: ids.comp, code, title_ar: "x", title_en: code })).json.data.id;
  const a = await mk(`A${suffix}`);
  const b = await mk(`B${suffix}`);
  const [r1, r2] = await Promise.all([
    req("PUT", `/admin/skills/${a}/prerequisites`, adminToken, { prerequisites: [{ prerequisite_skill_id: b, requirement_type: "required" }] }),
    req("PUT", `/admin/skills/${b}/prerequisites`, adminToken, { prerequisites: [{ prerequisite_skill_id: a, requirement_type: "required" }] }),
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 422]);
});
