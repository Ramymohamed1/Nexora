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
  // Lesson-bound activities are governed by the lesson: visible even while
  // their skill is still a draft, in detail and list alike.
  assert.equal((await req("GET", `/activities/${ids.quiz}`, studentToken)).status, 200);
  const visible = await req("GET", `/activities?lessonId=${ids.lesson}`, studentToken);
  assert.ok(visible.json.data.some((a: any) => a.id === ids.quiz));
  assert.equal((await req("PATCH", `/admin/skills/${ids.skill}`, adminToken, { is_published: true })).status, 200);
  assert.equal((await req("GET", `/activities/${ids.quiz}`, studentToken)).status, 200);

  // Standalone activities keep the skill filter: hidden while skill2 is a draft.
  const standalone = await req("POST", "/admin/activities", adminToken, {
    lesson_id: null, skill_id: ids.skill2, type: "single_choice", question_set: "diagnostic",
    is_published: true, payload_json: quizPayload,
  });
  assert.equal(standalone.status, 201);
  assert.equal((await req("GET", `/activities/${standalone.json.data.id}`, studentToken)).status, 404);
  assert.equal((await req("PATCH", `/admin/skills/${ids.skill2}`, adminToken, { is_published: true })).status, 200);
  assert.equal((await req("GET", `/activities/${standalone.json.data.id}`, studentToken)).status, 200);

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

test("unpublishing a lesson cannot strand a skill taught only by its activities", { skip: !enabled }, async () => {
  const skill = await req("POST", "/admin/skills", adminToken, { competency_id: ids.comp, code: `U${suffix}`, title_ar: "x", title_en: "Unmapped" });
  const skillId = skill.json.data.id;
  // No lesson_skill mapping at all: the skill is taught only by activities.
  const lesson = await req("POST", "/admin/lessons", adminToken, {
    domain_id: ids.domain, unit: "U2", code: `M${suffix}`, title_ar: "درس", title_en: "Unmapped lesson", content_en: "Content",
  });
  const lessonId = lesson.json.data.id;
  for (const [type, question_set, payload_json] of [
    ["single_choice", "quiz", quizPayload],
    ["practical_task", "activity", { instructions_en: "Do it", success_criteria_en: "Done" }],
  ] as const) {
    const a = await req("POST", "/admin/activities", adminToken, { lesson_id: lessonId, skill_id: skillId, type, question_set, is_published: true, payload_json });
    assert.equal(a.status, 201);
  }
  assert.equal((await req("POST", `/admin/lessons/${lessonId}/publish`, adminToken)).status, 200);
  assert.equal((await req("PATCH", `/admin/skills/${skillId}`, adminToken, { is_published: true })).status, 200);
  // Both unpublish paths must refuse: the published skill would be stranded.
  assert.equal((await req("POST", `/admin/lessons/${lessonId}/unpublish`, adminToken)).status, 409);
  assert.equal((await req("PATCH", `/admin/lessons/${lessonId}`, adminToken, { is_published: false })).status, 409);
});

test("student lesson skill filter excludes draft skills and unpublished activities but includes published skills", { skip: !enabled }, async () => {
  const activitySkill = await req("POST", "/admin/skills", adminToken, {
    competency_id: ids.comp, code: `AS${suffix}`, title_ar: "x", title_en: "Activity skill",
  });
  const unpublishedActivitySkill = await req("POST", "/admin/skills", adminToken, {
    competency_id: ids.comp, code: `US${suffix}`, title_ar: "x", title_en: "Unpublished activity skill",
  });
  const mappedSkill = await req("POST", "/admin/skills", adminToken, {
    competency_id: ids.comp, code: `MS${suffix}`, title_ar: "x", title_en: "Mapped skill",
  });
  const activitySkillId = activitySkill.json.data.id;
  const unpublishedActivitySkillId = unpublishedActivitySkill.json.data.id;
  const mappedSkillId = mappedSkill.json.data.id;

  const lesson = await req("POST", "/admin/lessons", adminToken, {
    domain_id: ids.domain, unit: "U3", code: `F${suffix}`, title_ar: "درس", title_en: "Skill filter lesson",
    content_en: "Content", skills: [{ skill_id: mappedSkillId, role_in_lesson: "primary", weight: 1 }],
  });
  assert.equal(lesson.status, 201);
  const lessonId = lesson.json.data.id;

  for (const [skill_id, type, question_set, is_published, payload_json] of [
    [activitySkillId, "single_choice", "quiz", true, quizPayload],
    [activitySkillId, "practical_task", "activity", true, { instructions_en: "Do it", success_criteria_en: "Done" }],
    [unpublishedActivitySkillId, "single_choice", "practice", false, quizPayload],
  ] as const) {
    const activity = await req("POST", "/admin/activities", adminToken, {
      lesson_id: lessonId, skill_id, type, question_set, is_published, payload_json,
    });
    assert.equal(activity.status, 201);
  }

  assert.equal((await req("POST", `/admin/lessons/${lessonId}/publish`, adminToken)).status, 200);

  // Draft skills are not an oracle: neither a published activity nor a lesson_skill
  // mapping may make the lesson discoverable by a draft skill id.
  for (const draftSkillId of [activitySkillId, mappedSkillId]) {
    const byDraftSkill = await req("GET", `/curriculum/lessons?skillId=${draftSkillId}`, studentToken);
    assert.equal(byDraftSkill.status, 200);
    assert.deepEqual(byDraftSkill.json.data, []);
    assert.equal(byDraftSkill.json.meta.total, 0);
  }

  assert.equal((await req("PATCH", `/admin/skills/${activitySkillId}`, adminToken, { is_published: true })).status, 200);
  assert.equal((await req("PATCH", `/admin/skills/${mappedSkillId}`, adminToken, { is_published: true })).status, 200);

  // Activity skill has no lesson_skill row; once published, its published activities make the lesson match.
  const byPublishedActivitySkill = await req("GET", `/curriculum/lessons?skillId=${activitySkillId}`, studentToken);
  assert.ok(byPublishedActivitySkill.json.data.some((row: any) => row.id === lessonId));

  // An unpublished activity must not make a published lesson discoverable by its skill.
  const byUnpublishedActivitySkill = await req("GET", `/curriculum/lessons?skillId=${unpublishedActivitySkillId}`, studentToken);
  assert.ok(!byUnpublishedActivitySkill.json.data.some((row: any) => row.id === lessonId));

  // The explicit lesson_skill path remains supported once the skill is published.
  const byMappedSkill = await req("GET", `/curriculum/lessons?skillId=${mappedSkillId}`, studentToken);
  assert.ok(byMappedSkill.json.data.some((row: any) => row.id === lessonId));
});

test("delete racing a learner-data insert never destroys the inserted row", { skip: !enabled }, async () => {
  const skill = await req("POST", "/admin/skills", adminToken, { competency_id: ids.comp, code: `R${suffix}`, title_ar: "x", title_en: "Race" });
  const skillId = skill.json.data.id;
  // Deterministic: hold an uncommitted learner insert (shared FK lock), start
  // the delete, prove it blocks, then commit. Delete must 409, row survives.
  // On code without the row lock the delete counts 0 and destroys the row.
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let insertedId = 0;
  const insertTx = prisma.$transaction(async (tx: any) => {
    const row = await tx.recommendation.create({ data: { student_id: ids.student, skill_id: skillId, type: "prerequisite_review" } });
    insertedId = row.id;
    await gate;
  });
  await new Promise((r) => setTimeout(r, 300));
  let deleteSettled = false;
  const del = req("DELETE", `/admin/skills/${skillId}`, adminToken).then((v) => { deleteSettled = true; return v; });
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(deleteSettled, false, "delete must block on the uncommitted learner insert");
  release();
  await insertTx;
  assert.equal((await del).status, 409);
  assert.ok(await prisma.recommendation.findUnique({ where: { id: insertedId } }));
});

test("delete dependency counts include learner-data relations", { skip: !enabled }, async () => {
  await prisma.misconception.create({ data: { skill_id: ids.skill, code: `M${suffix}`, description_ar: "x", description_en: "x" } });
  await prisma.learning_gap.create({ data: { student_id: ids.student, skill_id: ids.skill, gap_severity: "high" } });
  await prisma.challenge_attempt.create({ data: { student_id: ids.student, skill_id: ids.skill } });
  await prisma.recommendation.create({ data: { student_id: ids.student, skill_id: ids.skill, type: "prerequisite_review" } });
  const res = await req("DELETE", `/admin/skills/${ids.skill}`, adminToken);
  assert.equal(res.status, 409);
  const fields = res.json.details.map((d: any) => d.field);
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

test("hints re-save preserves usage; mappings and attempted activities are guarded", { skip: !enabled }, async () => {
  // read-by-id + competency update/delete (MS5/MS7)
  assert.equal((await req("GET", `/admin/domains/${ids.domain}`, adminToken)).status, 200);
  assert.equal((await req("GET", `/admin/competencies/${ids.comp}`, adminToken)).status, 200);
  const comp2 = await req("POST", "/admin/competencies", adminToken, { domain_id: ids.domain, title_ar: "x", title_en: "Temp" });
  assert.equal((await req("PATCH", `/admin/competencies/${comp2.json.data.id}`, adminToken, { title_en: "Temp2" })).status, 200);
  assert.equal((await req("DELETE", `/admin/competencies/${comp2.json.data.id}`, adminToken)).status, 204);
  // bad input is 400, not 500 (WR5)
  assert.equal((await req("POST", "/admin/domains", adminToken, { code: `N${suffix}`, title_ar: "a\u0000b", title_en: "x", order_index: 2147483648 })).status, 400);

  const practice = await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "single_choice", question_set: "practice", is_published: false, payload_json: quizPayload,
  });
  assert.equal(practice.status, 201);
  const pid = practice.json.data.id;
  const hints = [{ hint_order: 1, hint_text_ar: "تلميح", hint_text_en: "Hint" }];
  const set1 = await req("PUT", `/admin/activities/${pid}/hints`, adminToken, { hints });
  assert.equal(set1.status, 200);
  const hintId = set1.json.data[0].id;
  const attempt = await prisma.attempts.create({ data: { student_id: ids.student, activity_id: pid } });
  await prisma.attempt_hints.create({ data: { attempt_id: attempt.id, hint_id: hintId } });
  const set2 = await req("PUT", `/admin/activities/${pid}/hints`, adminToken, { hints });
  assert.equal(set2.status, 200);
  assert.equal(set2.json.data[0].id, hintId, "hint id must survive re-save");
  assert.equal(await prisma.attempt_hints.count({ where: { hint_id: hintId } }), 1);
  assert.equal((await req("PUT", `/admin/activities/${pid}/hints`, adminToken, { hints: [] })).status, 409);
  // attempted activity: answer/skill cannot change (MS4)
  assert.equal((await req("PATCH", `/admin/activities/${pid}`, adminToken, { skill_id: ids.skill2 })).status, 409);
  // mappings: wrong skill / correct trigger / unknown trigger refused, valid accepted (MS2)
  const misc = await req("POST", "/admin/misconceptions", adminToken, { skill_id: ids.skill, code: `X${suffix}`, description_ar: "x", description_en: "x" });
  const miscOther = await req("POST", "/admin/misconceptions", adminToken, { skill_id: ids.skill2, code: `Y${suffix}`, description_ar: "x", description_en: "x" });
  const map = (mid: number, ref: string) => req("PUT", `/admin/activities/${pid}/misconceptions`, adminToken, { mappings: [{ misconception_id: mid, trigger_ref: ref }] });
  // Cross-skill mapping is legitimate seed design, accepted (N1/N5).
  assert.equal((await map(miscOther.json.data.id, "b")).status, 200);
  assert.equal((await map(misc.json.data.id, "a")).status, 422);
  assert.equal((await map(misc.json.data.id, "zzz")).status, 422);
  assert.equal((await map(misc.json.data.id, "b")).status, 200);
  // canonical prefixed seed format accepted and stored (N1)
  const prefixed = await map(misc.json.data.id, "option:b");
  assert.equal(prefixed.status, 200);
  assert.equal(prefixed.json.data[0].trigger_ref, "option:b");
  // MS2: changing skill/payload so mapping breaks is refused
  assert.equal((await req("PATCH", `/admin/activities/${pid}`, adminToken, { payload_json: { ...quizPayload, options: quizPayload.options.map((o: any) => ({ ...o, correct: o.id === "b" })) } })).status, 409);
  // NUL in payload -> 400, not 500 (R6)
  assert.equal((await req("PATCH", `/admin/activities/${pid}`, adminToken, { simulation_template: "a\u0000b" })).status, 400);
  assert.equal((await req("PATCH", `/admin/activities/${pid}`, adminToken, { payload_json: { ...quizPayload, stem_en: "a\u0000b" } })).status, 400);
  // misconception in use cannot move skill (WR7)
  assert.equal((await req("PATCH", `/admin/misconceptions/${misc.json.data.id}`, adminToken, { skill_id: ids.skill2 })).status, 409);
  // activity delete: attempted -> 409; clean draft -> 204 (MS5)
  assert.equal((await req("DELETE", `/admin/activities/${pid}`, adminToken)).status, 409);
  const clean = await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "single_choice", question_set: "practice", is_published: false, payload_json: quizPayload,
  });
  assert.equal((await req("DELETE", `/admin/activities/${clean.json.data.id}`, adminToken)).status, 204);
  // lesson PATCH publish of incomplete draft -> 422 (WR9)
  const draft = await req("POST", "/admin/lessons", adminToken, { domain_id: ids.domain, unit: "U9", code: `D9${suffix}`, title_ar: "x", title_en: "Draft" });
  assert.equal((await req("PATCH", `/admin/lessons/${draft.json.data.id}`, adminToken, { is_published: true })).status, 422);
  // misconception delete: in use -> 409, unused -> 204 (MS5)
  assert.equal((await req("DELETE", `/admin/misconceptions/${misc.json.data.id}`, adminToken)).status, 409);
  assert.equal((await req("DELETE", `/admin/misconceptions/${miscOther.json.data.id}`, adminToken)).status, 204);
});

test("learner-data races: hint delete, answer swap, misconception move all block then 409 (MS5)", { skip: !enabled }, async () => {
  const race = async (insert: (tx: any) => Promise<void>, op: () => Promise<{ status: number }>) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const tx = prisma.$transaction(async (t: any) => { await insert(t); await gate; });
    await new Promise((r) => setTimeout(r, 300));
    let settled = false;
    const pending = op().then((v) => { settled = true; return v; });
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(settled, false, "admin write must block on the uncommitted learner insert");
    release();
    await tx;
    assert.equal((await pending).status, 409);
  };
  const act = await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "single_choice", question_set: "practice", is_published: false, payload_json: quizPayload,
  });
  const aid = act.json.data.id;
  const hints = [{ hint_order: 1, hint_text_ar: "تلميح", hint_text_en: "Hint" }];
  const hintId = (await req("PUT", `/admin/activities/${aid}/hints`, adminToken, { hints })).json.data[0].id;
  const attempt = await prisma.attempts.create({ data: { student_id: ids.student, activity_id: aid } });
  // R1: uncommitted hint-usage insert vs hint removal.
  await race(
    async (tx) => { await tx.attempt_hints.create({ data: { attempt_id: attempt.id, hint_id: hintId } }); },
    () => req("PUT", `/admin/activities/${aid}/hints`, adminToken, { hints: [] }),
  );
  assert.equal(await prisma.attempt_hints.count({ where: { hint_id: hintId } }), 1);
  // R2: uncommitted attempt insert vs answer swap on a fresh activity.
  const act2 = await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "single_choice", question_set: "practice", is_published: false, payload_json: quizPayload,
  });
  await race(
    async (tx) => { await tx.attempts.create({ data: { student_id: ids.student, activity_id: act2.json.data.id } }); },
    () => req("PATCH", `/admin/activities/${act2.json.data.id}`, adminToken, { skill_id: ids.skill2 }),
  );
  // Activity delete racing an attempt insert.
  const act3 = await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "single_choice", question_set: "practice", is_published: false, payload_json: quizPayload,
  });
  await race(
    async (tx) => { await tx.attempts.create({ data: { student_id: ids.student, activity_id: act3.json.data.id } }); },
    () => req("DELETE", `/admin/activities/${act3.json.data.id}`, adminToken),
  );
  // R4: uncommitted learning-gap insert vs misconception skill move.
  const misc = await req("POST", "/admin/misconceptions", adminToken, { skill_id: ids.skill, code: `R4${suffix}`, description_ar: "x", description_en: "x" });
  await race(
    async (tx) => { await tx.learning_gap.create({ data: { student_id: ids.student, skill_id: ids.skill, misconception_id: misc.json.data.id, gap_severity: "high" } }); },
    () => req("PATCH", `/admin/misconceptions/${misc.json.data.id}`, adminToken, { skill_id: ids.skill2 }),
  );
});

test("guards: delete/published/audit, content_json rejection, mapping 500s", { skip: !enabled }, async () => {
  // content_json/media authoring is rejected explicitly, not silently dropped.
  const withContent = await req("POST", "/admin/lessons", adminToken, {
    domain_id: ids.domain, unit: "U8", code: `C8${suffix}`, title_ar: "x", title_en: "x", content_json: { a: 1 },
  });
  assert.equal(withContent.status, 400);
  assert.equal((await req("PATCH", `/admin/lessons/${ids.lesson}`, adminToken, { media: [] })).status, 400);

  // Quiz set must use a gradable type: a simulation is worked on, not
  // answered, so it is refused even with a complete payload...
  assert.equal((await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "simulation", question_set: "quiz",
    is_published: true, simulation_template: "drag",
    payload_json: { instructions_en: "Drag", config: { items: [{ id: "a" }] }, scoring: { pass_threshold: 1 }, success_criteria_en: "Done" },
  })).status, 422);
  // ...while a practical task is gradable against its success criteria
  // (the seed ships 22 of them in the quiz set), so it publishes.
  assert.equal((await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "practical_task", question_set: "quiz",
    is_published: true, payload_json: { instructions_en: "Do", success_criteria_en: "Done" },
  })).status, 201);

  // Deeply nested payload is 400, not a stack-overflow 500.
  let deep: any = { stem_en: "x" };
  for (let i = 0; i < 200; i++) deep = { nested: deep };
  assert.equal((await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "single_choice", question_set: "practice", payload_json: deep,
  })).status, 400);

  // Mapping dedupe after normalisation and length after normalisation.
  const act = await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "single_choice", question_set: "practice", payload_json: quizPayload,
  });
  const misc = await req("POST", "/admin/misconceptions", adminToken, { skill_id: ids.skill, code: `G${suffix}`, description_ar: "x", description_en: "x" });
  const dup = await req("PUT", `/admin/activities/${act.json.data.id}/misconceptions`, adminToken, {
    mappings: [
      { misconception_id: misc.json.data.id, trigger_ref: "b" },
      { misconception_id: misc.json.data.id, trigger_ref: "option:b" },
    ],
  });
  assert.equal(dup.status, 200);
  assert.equal(dup.json.data.length, 1);
  // Correct answer under another prefix is refused.
  assert.equal((await req("PUT", `/admin/activities/${act.json.data.id}/misconceptions`, adminToken, {
    mappings: [{ misconception_id: misc.json.data.id, trigger_ref: "options:a" }],
  })).status, 422);
  const longId = "x".repeat(96);
  const longAct = await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "single_choice", question_set: "practice",
    payload_json: { stem_en: "?", options: [{ id: "a", text_en: "A", correct: true }, { id: longId, text_en: "B", correct: false }] },
  });
  assert.equal((await req("PUT", `/admin/activities/${longAct.json.data.id}/misconceptions`, adminToken, {
    mappings: [{ misconception_id: misc.json.data.id, trigger_ref: longId }],
  })).status, 422);

  // Delete guards: every parent with children/learner data refuses with 409.
  assert.equal((await req("DELETE", `/admin/competencies/${ids.comp}`, adminToken)).status, 409);
  assert.equal((await req("DELETE", `/admin/skills/${ids.skill}`, adminToken)).status, 409);
  assert.equal((await req("DELETE", `/admin/lessons/${ids.lesson}`, adminToken)).status, 409);
  assert.equal((await req("DELETE", `/admin/domains/${ids.domain}`, adminToken)).status, 409);

  // Published checks: a required prerequisite cannot be unpublished under a
  // published dependent (skill2 requires skill and both are published).
  assert.equal((await req("PATCH", `/admin/skills/${ids.skill}`, adminToken, { is_published: false })).status, 409);

  // Audit: admin writes leave audit_log rows in the same transaction.
  const audits = await prisma.audit_log.findMany({ where: { action: { in: ["domain.create", "lesson.create", "activity.create", "activity.misconceptions.set"] } } });
  assert.ok(audits.length >= 4, `expected audit rows, got ${audits.length}`);
  assert.ok(audits.every((a: any) => a.actor_user_id && a.target_type));
});

test("learner-data guards each refuse on their own (mutation coverage)", { skip: !enabled }, async () => {
  const mkDomain = async (code: string) =>
    (await req("POST", "/admin/domains", adminToken, { code, title_ar: "x", title_en: code })).json.data.id;
  const mkSkill = async (compId: number, code: string) =>
    (await req("POST", "/admin/skills", adminToken, { competency_id: compId, code, title_ar: "x", title_en: code })).json.data.id;

  // Lesson delete guard: lesson_progress alone (no activities) refuses.
  const d1 = await mkDomain(`G1${suffix}`);
  const lesson = await req("POST", "/admin/lessons", adminToken, {
    domain_id: d1, unit: "U1", code: `GL${suffix}`, title_ar: "x", title_en: "Guard lesson",
  });
  const guardLessonId = lesson.json.data.id;
  await prisma.lesson_progress.create({ data: { student_id: ids.student, lesson_id: guardLessonId } });
  const lessonDel = await req("DELETE", `/admin/lessons/${guardLessonId}`, adminToken);
  assert.equal(lessonDel.status, 409);
  assert.ok(lessonDel.json.details.some((d: any) => d.field === "lesson_progress"));
  assert.ok(await prisma.lesson_progress.findFirst({ where: { lesson_id: guardLessonId } }));

  // Domain delete guard: a student achievement alone refuses.
  const d2 = await mkDomain(`G2${suffix}`);
  const achievement = await prisma.achievement.create({
    data: { code: `GA${suffix}`, title_ar: "x", title_en: "Guard achievement" },
  });
  await prisma.student_achievement.create({
    data: { student_id: ids.student, achievement_id: achievement.id, domain_id: d2 },
  });
  const domainDel = await req("DELETE", `/admin/domains/${d2}`, adminToken);
  assert.equal(domainDel.status, 409);
  assert.ok(domainDel.json.details.some((d: any) => d.field === "student_achievement"));

  // Skill delete guard: skill_mastery alone refuses.
  const masterySkillId = await mkSkill(ids.comp, `GM${suffix}`);
  await prisma.skill_mastery.create({ data: { student_id: ids.student, skill_id: masterySkillId } });
  const skillDel = await req("DELETE", `/admin/skills/${masterySkillId}`, adminToken);
  assert.equal(skillDel.status, 409);
  assert.ok(skillDel.json.details.some((d: any) => d.field === "skill_mastery"));

  // Used hint: its text cannot change.
  const practice = await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "single_choice", question_set: "practice",
    is_published: false, payload_json: quizPayload,
  });
  const practiceId = practice.json.data.id;
  const hintId = (await req("PUT", `/admin/activities/${practiceId}/hints`, adminToken, {
    hints: [{ hint_order: 1, hint_text_ar: "تلميح", hint_text_en: "Hint" }],
  })).json.data[0].id;
  const attempt = await prisma.attempts.create({ data: { student_id: ids.student, activity_id: practiceId } });
  await prisma.attempt_hints.create({ data: { attempt_id: attempt.id, hint_id: hintId } });
  assert.equal((await req("PUT", `/admin/activities/${practiceId}/hints`, adminToken, {
    hints: [{ hint_order: 1, hint_text_ar: "تلميح", hint_text_en: "Changed hint" }],
  })).status, 409);

  // No hints on quiz / diagnostic / challenge.
  for (const question_set of ["quiz", "diagnostic", "challenge"] as const) {
    const a = await req("POST", "/admin/activities", adminToken, {
      lesson_id: question_set === "quiz" ? ids.lesson : null, skill_id: ids.skill,
      type: "single_choice", question_set, is_published: false, payload_json: quizPayload,
    });
    assert.equal(a.status, 201, question_set);
    assert.equal((await req("PUT", `/admin/activities/${a.json.data.id}/hints`, adminToken, {
      hints: [{ hint_order: 1, hint_text_ar: "تلميح", hint_text_en: "Hint" }],
    })).status, 422, question_set);
  }

  // Hints block changing the question set to quiz.
  const hinted = await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "single_choice", question_set: "practice",
    is_published: false, payload_json: quizPayload,
  });
  await req("PUT", `/admin/activities/${hinted.json.data.id}/hints`, adminToken, {
    hints: [{ hint_order: 1, hint_text_ar: "تلميح", hint_text_en: "Hint" }],
  });
  assert.equal((await req("PATCH", `/admin/activities/${hinted.json.data.id}`, adminToken, {
    question_set: "quiz",
  })).status, 422);

  // Mappings are rechecked after a payload edit (no attempts masking it).
  const mapped = await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "single_choice", question_set: "practice",
    is_published: false, payload_json: quizPayload,
  });
  const misc = await req("POST", "/admin/misconceptions", adminToken, {
    skill_id: ids.skill, code: `GR${suffix}`, description_ar: "x", description_en: "x",
  });
  assert.equal((await req("PUT", `/admin/activities/${mapped.json.data.id}/misconceptions`, adminToken, {
    mappings: [{ misconception_id: misc.json.data.id, trigger_ref: "option:b" }],
  })).status, 200);
  const swapped = { ...quizPayload, options: quizPayload.options.map((o: any) => ({ ...o, correct: o.id === "b" })) };
  assert.equal((await req("PATCH", `/admin/activities/${mapped.json.data.id}`, adminToken, {
    payload_json: swapped,
  })).status, 422);

  // A required step (config.required_order) is not a misconception trigger.
  const sim = await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "simulation", question_set: "practice",
    simulation_template: "order", is_published: false,
    payload_json: { instructions_en: "Order", config: { palette: [{ id: "s_save" }, { id: "x_delete" }], required_order: ["s_save"] } },
  });
  assert.equal(sim.status, 201);
  const simMap = (ref: string) => req("PUT", `/admin/activities/${sim.json.data.id}/misconceptions`, adminToken, {
    mappings: [{ misconception_id: misc.json.data.id, trigger_ref: ref }],
  });
  assert.equal((await simMap("palette:s_save")).status, 422);
  assert.equal((await simMap("palette:x_delete")).status, 200);

  // Published skill: adding an unpublished required prerequisite is refused;
  // an unpublished recommended one is allowed but hidden from students.
  const draftSkillId = await mkSkill(ids.comp, `GD${suffix}`);
  assert.equal((await req("PUT", `/admin/skills/${ids.skill2}/prerequisites`, adminToken, {
    prerequisites: [
      { prerequisite_skill_id: ids.skill, requirement_type: "required" },
      { prerequisite_skill_id: draftSkillId, requirement_type: "required" },
    ],
  })).status, 409);
  assert.equal((await req("PUT", `/admin/skills/${ids.skill2}/prerequisites`, adminToken, {
    prerequisites: [
      { prerequisite_skill_id: ids.skill, requirement_type: "required" },
      { prerequisite_skill_id: draftSkillId, requirement_type: "recommended" },
    ],
  })).status, 200);
  const studentSkills = await req("GET", `/curriculum/skills?competencyId=${ids.comp}`, studentToken);
  const seenSkill2 = studentSkills.json.data.find((s: any) => s.id === ids.skill2);
  assert.ok(seenSkill2.prerequisites.some((p: any) => p.prerequisite_skill_id === ids.skill));
  assert.ok(!seenSkill2.prerequisites.some((p: any) => p.prerequisite_skill_id === draftSkillId));
  const studentSkill2 = await req("GET", `/curriculum/skills/${ids.skill2}`, studentToken);
  assert.ok(!studentSkill2.json.data.prerequisites.some((p: any) => p.prerequisite_skill_id === draftSkillId));
  await req("PUT", `/admin/skills/${ids.skill2}/prerequisites`, adminToken, {
    prerequisites: [{ prerequisite_skill_id: ids.skill, requirement_type: "required" }],
  });

  // Unpublished skills are hidden on student lesson list and detail.
  assert.equal((await req("PATCH", `/admin/lessons/${ids.lesson}`, adminToken, {
    skills: [
      { skill_id: ids.skill, role_in_lesson: "primary", weight: 1 },
      { skill_id: draftSkillId, role_in_lesson: "secondary", weight: 0.5 },
    ],
  })).status, 200);
  const studentLessons = await req("GET", `/curriculum/lessons?domainId=${ids.domain}`, studentToken);
  const seenLesson = studentLessons.json.data.find((l: any) => l.id === ids.lesson);
  assert.ok(seenLesson.skills.some((s: any) => s.skill_id === ids.skill));
  assert.ok(!seenLesson.skills.some((s: any) => s.skill_id === draftSkillId));
  const studentLesson = await req("GET", `/curriculum/lessons/${ids.lesson}`, studentToken);
  assert.ok(!studentLesson.json.data.skills.some((s: any) => s.skill_id === draftSkillId));
  await req("PATCH", `/admin/lessons/${ids.lesson}`, adminToken, {
    skills: [{ skill_id: ids.skill, role_in_lesson: "primary", weight: 1 }],
  });

  // Illustration briefs / unlisted answer keys never reach students.
  const leaky = await req("POST", "/admin/activities", adminToken, {
    lesson_id: ids.lesson, skill_id: ids.skill, type: "single_choice", question_set: "practice",
    is_published: true,
    payload_json: {
      ...quizPayload,
      assets: [{ id: "board", url: "x.png", brief_en: "1 desktop PC, 2 open laptop" }],
      answers: ["a"], correctAnswer: "a",
    },
  });
  assert.equal(leaky.status, 201);
  const studentView = await req("GET", `/activities/${leaky.json.data.id}`, studentToken);
  assert.equal(studentView.status, 200);
  const served = JSON.stringify(studentView.json.data.payload_json);
  assert.ok(!served.includes("brief_en") && !served.includes("desktop PC"));
  assert.ok(!served.includes("correctAnswer") && !served.includes('"answers"'));

  // Lone surrogates and camel-case content fields are 400, not 500/silent.
  assert.equal((await req("POST", "/admin/domains", adminToken, {
    code: `GS${suffix}`, title_ar: "x", title_en: "bad \ud800 title",
  })).status, 400);
  assert.equal((await req("PATCH", `/admin/activities/${mapped.json.data.id}`, adminToken, {
    payload_json: { ...quizPayload, stem_en: "bad \ud800 stem" },
  })).status, 400);
  assert.equal((await req("PATCH", `/admin/lessons/${ids.lesson}`, adminToken, {
    title_en: "Lesson", contentJson: { a: 1 },
  })).status, 400);
  assert.equal((await req("PATCH", `/admin/lessons/${ids.lesson}`, adminToken, {
    title_en: "Lesson", lessonMedia: [],
  })).status, 400);
});

/** A domain, competency and skill of their own for one test. */
async function scaffold(tag: string) {
  const code = `${tag}${suffix}`;
  const domain = (await req("POST", "/admin/domains", adminToken, { code, title_ar: "a", title_en: "a" })).json.data.id;
  const comp = (await req("POST", "/admin/competencies", adminToken, { domain_id: domain, title_ar: "a", title_en: "a" })).json.data.id;
  const newSkill = async (n: string) =>
    (await req("POST", "/admin/skills", adminToken, { competency_id: comp, code: `${code}${n}`, title_ar: "a", title_en: "a" })).json.data.id as number;
  const newLesson = async (n: string, skills: number[], extra: object = {}) =>
    (await req("POST", "/admin/lessons", adminToken, {
      domain_id: domain, unit: "1", code: `${code}${n}`, title_ar: "a", title_en: "a", content_en: "x",
      skills: skills.map((skill_id) => ({ skill_id, role_in_lesson: "primary", weight: 1 })), ...extra,
    })).json.data.id as number;
  return { code, domain, comp, newSkill, newLesson };
}
const practicalPayload = { task_en: "t", success_criteria: "s" };
const addActivity = async (body: object) => {
  const res = await req("POST", "/admin/activities", adminToken, { is_published: true, ...body });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.data.id as number;
};
const completeLesson = async (lesson_id: number, skill_id: number) => ({
  quiz: await addActivity({ lesson_id, skill_id, type: "single_choice", question_set: "quiz", payload_json: quizPayload }),
  practical: await addActivity({ lesson_id, skill_id, type: "practical_task", question_set: "activity", payload_json: practicalPayload }),
});

test("publish invariants survive every kind of later change", { skip: !enabled }, async () => {
  const s = await scaffold("INV");
  const skill = await s.newSkill("a");
  const mappedOnly = await s.newSkill("b");
  const lesson = await s.newLesson("L", [skill, mappedOnly]);
  const draft = await s.newLesson("M", []);
  const { quiz } = await completeLesson(lesson, skill);
  assert.equal((await req("POST", `/admin/lessons/${lesson}/publish`, adminToken)).status, 200);
  for (const id of [skill, mappedOnly]) {
    assert.equal((await req("PATCH", `/admin/skills/${id}`, adminToken, { is_published: true })).status, 200);
  }
  const patch = (path: string, body: object) => req("PATCH", path, adminToken, body);
  assert.equal((await patch(`/admin/lessons/${lesson}`, { content_en: null })).status, 409);
  assert.equal((await patch(`/admin/lessons/${lesson}`, { skills: [{ skill_id: skill, role_in_lesson: "primary", weight: 1 }] })).status, 409);
  assert.equal((await patch(`/admin/activities/${quiz}`, { lesson_id: draft })).status, 409);
  assert.equal((await req("DELETE", `/admin/activities/${quiz}`, adminToken)).status, 409);

  // A skill taught only by one standalone activity keeps it: no delete, unpublish or move.
  const lone = await s.newSkill("c");
  const only = await addActivity({ skill_id: lone, type: "single_choice", question_set: "diagnostic", payload_json: quizPayload });
  assert.equal((await patch(`/admin/skills/${lone}`, { is_published: true })).status, 200);
  assert.equal((await req("DELETE", `/admin/activities/${only}`, adminToken)).status, 409);
  assert.equal((await patch(`/admin/activities/${only}`, { is_published: false })).status, 409);
  assert.equal((await patch(`/admin/activities/${only}`, { skill_id: skill })).status, 409);

  // Legacy data: a published lesson without activities is its skill's only content.
  const legacy = await s.newSkill("d");
  const bare = await s.newLesson("N", [legacy]);
  await prisma.lesson.update({ where: { id: bare }, data: { is_published: true } });
  await prisma.skills.update({ where: { id: legacy }, data: { is_published: true } });
  assert.equal((await req("DELETE", `/admin/lessons/${bare}`, adminToken)).status, 409);
});

test("create rules, premium visibility and refused input", { skip: !enabled }, async () => {
  const s = await scaffold("INP");
  const skill = await s.newSkill("a");
  const skillBody = { competency_id: s.comp, code: `${s.code}p`, title_ar: "a", title_en: "a" };
  assert.equal((await req("POST", "/admin/skills", adminToken, { ...skillBody, is_published: true })).status, 422);
  const lessonBody = { domain_id: s.domain, unit: "1", code: `${s.code}L`, title_ar: "a", title_en: "a" };
  const published = await req("POST", "/admin/lessons", adminToken, { ...lessonBody, is_published: true });
  assert.equal(published.status, 422);
  assert.equal(published.json.code, "LESSON_NOT_PUBLISHABLE");

  const prerequisite = await s.newSkill("b");
  const dup = { prerequisite_skill_id: prerequisite, requirement_type: "required" };
  assert.equal((await req("PUT", `/admin/skills/${skill}/prerequisites`, adminToken, { prerequisites: [dup, dup] })).status, 400);

  const base = { skill_id: skill, type: "single_choice", question_set: "diagnostic", payload_json: quizPayload };
  assert.equal((await req("POST", "/admin/activities", adminToken, { ...base, question_set: "practice" })).status, 422);
  assert.equal((await req("POST", "/admin/activities", adminToken, { ...base, type: "simulation" })).status, 422);

  // Unknown or unsupported fields are refused, never dropped.
  for (const key of ["Content_JSON", "ContentJson", "content", "videos", "isPublished"]) {
    assert.equal((await req("POST", "/admin/lessons", adminToken, { ...lessonBody, [key]: "x" })).status, 400, key);
  }
  for (const key of ["media", "content_json", "payload"]) {
    assert.equal((await req("POST", "/admin/activities", adminToken, { ...base, [key]: {} })).status, 400, key);
  }
  assert.equal((await req("PATCH", `/admin/skills/${skill}`, adminToken, { title_en: "b", isPublished: false })).status, 400);
  const lesson = await s.newLesson("P", [skill], { is_premium: true });
  assert.equal((await req("PATCH", `/admin/lessons/${lesson}`, adminToken, { title_en: "b", Media: [] })).status, 400);

  // No coercion of ids in bodies, and no silent Infinity -> null.
  for (const domain_id of [true, [s.domain]]) {
    assert.equal((await req("POST", "/admin/competencies", adminToken, { domain_id, title_ar: "a", title_en: "a" })).status, 400);
  }
  const infinite = await fetch(`${base_url()}/admin/activities`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
    body: `{"skill_id":${skill},"type":"single_choice","question_set":"diagnostic","payload_json":{"x":1e400}}`,
  });
  assert.equal(infinite.status, 400);

  const { quiz } = await completeLesson(lesson, skill);
  assert.equal((await req("POST", `/admin/lessons/${lesson}/publish`, adminToken)).status, 200);
  const locked = await req("GET", `/activities/${quiz}`, studentToken);
  assert.equal(locked.status, 403);
  assert.equal(locked.json.code, "PREMIUM_REQUIRED");
});
const base_url = () => `${base}/api/v1`;

test("non-scalar payload ids give a 422 on mapping and payload edits, not a 500", { skip: !enabled }, async () => {
  const post = async (path: string, body: unknown) => {
    const res = await req("POST", path, adminToken, body);
    assert.equal(res.status, 201, path);
    return res.json.data.id as number;
  };
  const domain_id = await post("/admin/domains", { code: `N${suffix}`, title_ar: "مجال", title_en: "Domain" });
  const competency_id = await post("/admin/competencies", { domain_id, title_ar: "كفاءة", title_en: "Comp" });
  const skill_id = await post("/admin/skills", { competency_id, code: `NS${suffix}`, title_ar: "مهارة", title_en: "Skill" });
  const misconception_id = await post("/admin/misconceptions", { skill_id, code: `NM${suffix}`, description_ar: "خطأ", description_en: "Wrong" });
  const activity = (payload_json: unknown) =>
    post("/admin/activities", { skill_id, type: "single_choice", question_set: "diagnostic", payload_json });
  const map = (id: number, trigger_ref: string) =>
    req("PUT", `/admin/activities/${id}/misconceptions`, adminToken, { mappings: [{ misconception_id, trigger_ref }] });

  const bad = { options: [{ id: { toString: 1 } }] };
  assert.equal((await map(await activity(bad), "x")).status, 422);

  const mapped = await activity(quizPayload);
  assert.equal((await map(mapped, "b")).status, 200);
  assert.equal((await req("PATCH", `/admin/activities/${mapped}`, adminToken, { payload_json: bad })).status, 422);
  // The refused edit is rolled back.
  const after = await req("GET", `/admin/activities/${mapped}`, adminToken);
  assert.deepEqual(after.json.data.payload_json, quizPayload);
});

test("replace-list bodies refuse unknown fields and leave the stored list alone", { skip: !enabled }, async () => {
  const n = `u${suffix}`;
  const make = async (path: string, body: unknown) => {
    const r = await req("POST", path, adminToken, body);
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json.data.id as number;
  };
  const domain = await make("/admin/domains", { code: n, title_ar: "م", title_en: "D" });
  const competency_id = await make("/admin/competencies", { domain_id: domain, title_ar: "ك", title_en: "C" });
  const a = await make("/admin/skills", { competency_id, code: `a${n}`, title_ar: "أ", title_en: "A" });
  const b = await make("/admin/skills", { competency_id, code: `b${n}`, title_ar: "ب", title_en: "B" });
  const lessonBody = { domain_id: domain, unit: "U", code: n, title_ar: "د", title_en: "L", content_en: "text" };
  const skill = { skill_id: a, role_in_lesson: "primary", weight: 1 };
  assert.equal((await req("POST", "/admin/lessons", adminToken, { ...lessonBody, skills: [{ ...skill, weigth: 0.2 }] })).status, 400);
  const lesson_id = await make("/admin/lessons", { ...lessonBody, skills: [skill] });
  const activity = await make("/admin/activities", { lesson_id, skill_id: a, type: "practical_task", question_set: "activity", payload_json: { task_en: "t", success_criteria_en: "s" } });

  const edge = { prerequisite_skill_id: b, requirement_type: "required" };
  const hint = { hint_order: 1, hint_text_ar: "ت", hint_text_en: "h" };
  const prereqs = `/admin/skills/${a}/prerequisites`;
  const hints = `/admin/activities/${activity}/hints`;
  assert.equal((await req("PUT", prereqs, adminToken, { prerequisites: [edge] })).status, 200);
  assert.equal((await req("PUT", hints, adminToken, { hints: [hint] })).status, 200);
  for (const [path, body] of [
    [prereqs, { prerequisites: [], replace: false }],
    [prereqs, { prerequisites: [{ ...edge, bogus: 1 }] }],
    [hints, { hints: [], oops: 1 }],
    [hints, { hints: [{ ...hint, extra: 1 }] }],
    [`/admin/activities/${activity}/misconceptions`, { mappings: [], mapings: [] }],
    [`/admin/activities/${activity}/misconceptions`, { mappings: [{ misconception_id: 1, trigger_ref: "a", x: 1 }] }],
  ] as const) {
    const r = await req("PUT", path, adminToken, body);
    assert.equal(r.status, 400, `${path} ${JSON.stringify(body)}`);
  }
  assert.equal((await req("GET", `/admin/skills/${a}`, adminToken)).json.data.prerequisites.length, 1);
  assert.equal((await req("GET", `/admin/activities/${activity}`, adminToken)).json.data.hints.length, 1);
});

test("students get ordering steps reordered; the admin keeps the authored order", { skip: !enabled }, async () => {
  const steps = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"];
  const skill = await prisma.skills.findFirst({ select: { id: true } });
  const domain = await prisma.domains.findFirst({ select: { id: true } });
  const lesson = await prisma.lesson.create({ data: { domain_id: domain.id, unit: "O", code: `o${suffix}`, title_ar: "د", title_en: "L", is_published: true } });
  const activity = await prisma.activities.create({
    data: {
      lesson_id: lesson.id, skill_id: skill.id, type: "simulation", question_set: "activity", simulation_template: "BC", is_published: true,
      payload_json: { id: "ORDER-1", task_en: "order", config: { mode: "order", required_order: steps, palette: steps.map((id) => ({ id })) } },
    },
  });
  const order = (r: any) => r.json.data.payload_json.config.palette.map((x: any) => x.id);
  const student = await req("GET", `/activities/${activity.id}`, studentToken);
  assert.equal(student.status, 200);
  assert.notDeepEqual(order(student), steps);
  assert.deepEqual([...order(student)].sort(), steps);
  assert.deepEqual(order(await req("GET", `/admin/activities/${activity.id}`, adminToken)), steps);
  await prisma.activities.delete({ where: { id: activity.id } });
  await prisma.lesson.delete({ where: { id: lesson.id } }); });  test("domain delete race gives one 204 and one 404; student published filter is refused", { skip: !enabled }, async () => {   const domain = await req("POST", "/admin/domains", adminToken, { code: "X" + suffix, title_ar: "Domain", title_en: "Race domain" });   assert.equal(domain.status, 201);   const path = "/admin/domains/" + domain.json.data.id;   const results = await Promise.all([req("DELETE", path, adminToken), req("DELETE", path, adminToken)]);   assert.deepEqual(results.map((r) => r.status).sort(), [204, 404]);   assert.equal((await req("GET", "/activities?published=false", studentToken)).status, 400);   assert.equal((await req("GET", "/activities?published=true", studentToken)).status, 400); });

test("non-ASCII payload keys are rejected; draft skills are not exposed to students", { skip: !enabled }, async () => {
    const s = await scaffold("CUR01");
    const skill = await s.newSkill("a");
    const lesson = await s.newLesson("L", [skill]);
    const post = (payload_json: unknown) => req("POST", "/admin/activities", adminToken, {
        lesson_id: lesson, skill_id: skill, type: "single_choice", question_set: "practice",
        is_published: false, payload_json,
    });
    assert.equal((await post({ ...quizPayload, ["\u0441orrect"]: "a" })).status, 400);
    assert.equal((await post({ ...quizPayload, ["\u03bfptions"]: quizPayload.options })).status, 400);
    assert.equal((await post({ ...quizPayload, options: quizPayload.options.map((o: any) => ({ ...o, ["\u0441orrect"]: true })) })).status, 400);
    const ok = await post(quizPayload);
    assert.equal(ok.status, 201, "Arabic values must still be accepted");
    assert.equal((await req("PATCH", `/admin/activities/${ok.json.data.id}`, adminToken, {
        payload_json: { ...quizPayload, ["\u0441orrect"]: "a" },
    })).status, 400);
    for (const path of [`/curriculum/skills?competencyId=${s.comp}`, `/curriculum/skills?domainId=${s.domain}`, `/curriculum/skills?lessonId=${lesson}`]) {
        const listed = await req("GET", path, studentToken);
        assert.equal(listed.status, 200, path);
        assert.ok(!listed.json.data.some((row: any) => row.id === skill), `draft skill leaked via ${path}`);
    }
    assert.equal((await req("GET", `/curriculum/skills/${skill}`, studentToken)).status, 404);
    await completeLesson(lesson, skill);
    assert.equal((await req("POST", `/admin/lessons/${lesson}/publish`, adminToken)).status, 200);
    assert.equal((await req("PATCH", `/admin/skills/${skill}`, adminToken, { is_published: true })).status, 200);
    const listed = await req("GET", `/curriculum/skills?competencyId=${s.comp}`, studentToken);
    assert.ok(listed.json.data.some((row: any) => row.id === skill), "skill should be visible after publication");
});
