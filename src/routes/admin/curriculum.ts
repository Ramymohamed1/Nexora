import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "../../../generated/prisma/client";
import { audit } from "../../lib/audit";
import { createAppError } from "../../lib/errors";
import { cycleFromChange, findCycle, layers } from "../../lib/prerequisiteGraph";
import { activityPublishProblems, isAnswerable, skillPublishProblems } from "../../lib/publishRules";
import { prisma } from "../../lib/prisma";
import { sendResponse } from "../../lib/response";
import { requireAuth } from "../../middlewares/auth";
import { getValid, validate } from "../../middlewares/validate";

/**
 * Curriculum administration: domains, competencies, skills, lessons and activities.
 * Every write is audited in the same transaction as the change, and the two rules that keep a curriculum
 * from going live broken are enforced here: the prerequisite graph cannot contain a loop, and nothing can
 * be published that a student cannot start and finish.
 */
export const adminCurriculumRouter = Router();
adminCurriculumRouter.use(requireAuth("admin"));

/* ───────────────────────── shared helpers ───────────────────────── */

const idParam = z.coerce.number().int().min(1).max(2_147_483_647);
const idParams = (key: string) => ({ params: z.object({ [key]: idParam }) });
const text = (max: number) => z.string().trim().min(1).max(max);
const nullableText = z.string().trim().nullable();

/** PATCH bodies: every field optional, but at least one has to be sent. */
function patchOf<T extends z.ZodObject>(schema: T) {
  return schema.partial().refine((v) => Object.keys(v).length > 0, { message: "Send at least one field to update" });
}

const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

function page(q: { page: number; limit: number }) {
  return { skip: (q.page - 1) * q.limit, take: q.limit };
}

function meta(q: { page: number; limit: number }, total: number) {
  return { page: q.page, limit: q.limit, total };
}

/** 409 with one detail line per thing that still refers to the row. */
function inUse(message: string, blockers: { field: string; count: number; message: string }[]) {
  const used = blockers.filter((b) => b.count > 0);
  if (used.length === 0) return;
  throw createAppError("CONFLICT", message, {
    details: used.map((b) => ({ field: b.field, message: `${b.count} ${b.message}` })),
  });
}

/* ───────────────────────── domains ───────────────────────── */

const domainBody = z.object({
  code: text(50),
  title_ar: text(200),
  title_en: text(200),
  order_index: z.number().int().optional(),
});
const domainSelect = { id: true, code: true, title_ar: true, title_en: true, order_index: true } as const;

adminCurriculumRouter.get("/domains", validate({ query: paginationQuery }), async (req, res) => {
  const q = getValid(req, { query: paginationQuery }).query;
  const [total, data] = await Promise.all([
    prisma.domains.count(),
    prisma.domains.findMany({ select: domainSelect, orderBy: [{ order_index: "asc" }, { id: "asc" }], ...page(q) }),
  ]);
  sendResponse(res, { data, meta: meta(q, total) });
});

adminCurriculumRouter.post("/domains", validate({ body: domainBody }), async (req, res) => {
  const body = getValid(req, { body: domainBody }).body;
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.domains.create({ data: body, select: domainSelect });
    await audit(tx, req, "domain.create", { type: "domain", id: created.id }, body);
    return created;
  });
  sendResponse(res, { status: 201, data: row });
});

const domainParams = idParams("domainId");
adminCurriculumRouter.patch("/domains/:domainId", validate({ ...domainParams, body: patchOf(domainBody) }), async (req, res) => {
  const { params, body } = getValid(req, { ...domainParams, body: patchOf(domainBody) });
  const row = await prisma.$transaction(async (tx) => {
    const updated = await tx.domains.update({ where: { id: params.domainId }, data: body, select: domainSelect });
    await audit(tx, req, "domain.update", { type: "domain", id: updated.id }, body);
    return updated;
  });
  sendResponse(res, { data: row });
});

adminCurriculumRouter.delete("/domains/:domainId", validate(domainParams), async (req, res) => {
  const { domainId } = getValid(req, domainParams).params;
  const domain = await prisma.domains.findUnique({ where: { id: domainId }, select: { code: true } });
  if (!domain) throw createAppError("NOT_FOUND", "Domain not found");
  const [competencies, skills, lessons] = await Promise.all([
    prisma.competencies.count({ where: { domain_id: domainId } }),
    prisma.skills.count({ where: { competencies: { domain_id: domainId } } }),
    prisma.lesson.count({ where: { domain_id: domainId } }),
  ]);
  inUse("Domain is in use", [
    { field: "competencies", count: competencies, message: "competencies are in this domain" },
    { field: "skills", count: skills, message: "skills belong to its competencies" },
    { field: "lessons", count: lessons, message: "lessons are in this domain" },
  ]);
  await prisma.$transaction(async (tx) => {
    await tx.domains.delete({ where: { id: domainId } });
    await audit(tx, req, "domain.delete", { type: "domain", id: domainId }, { code: domain.code });
  });
  res.status(204).end();
});

/* ───────────────────────── competencies ───────────────────────── */

const competencyBody = z.object({
  domain_id: idParam,
  title_ar: text(200),
  title_en: text(200),
  order_index: z.number().int().optional(),
});
const competencySelect = { id: true, domain_id: true, title_ar: true, title_en: true, order_index: true } as const;

adminCurriculumRouter.get(
  "/competencies",
  validate({ query: paginationQuery.extend({ domainId: idParam.optional() }) }),
  async (req, res) => {
    const schema = { query: paginationQuery.extend({ domainId: idParam.optional() }) };
    const q = getValid(req, schema).query;
    const where = q.domainId ? { domain_id: q.domainId } : {};
    const [total, data] = await Promise.all([
      prisma.competencies.count({ where }),
      prisma.competencies.findMany({ where, select: competencySelect, orderBy: [{ order_index: "asc" }, { id: "asc" }], ...page(q) }),
    ]);
    sendResponse(res, { data, meta: meta(q, total) });
  },
);

adminCurriculumRouter.post("/competencies", validate({ body: competencyBody }), async (req, res) => {
  const body = getValid(req, { body: competencyBody }).body;
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.competencies.create({ data: body, select: competencySelect });
    await audit(tx, req, "competency.create", { type: "competency", id: created.id }, body);
    return created;
  });
  sendResponse(res, { status: 201, data: row });
});

const competencyParams = idParams("competencyId");
adminCurriculumRouter.patch(
  "/competencies/:competencyId",
  validate({ ...competencyParams, body: patchOf(competencyBody) }),
  async (req, res) => {
    const schema = { ...competencyParams, body: patchOf(competencyBody) };
    const { params, body } = getValid(req, schema);
    const row = await prisma.$transaction(async (tx) => {
      const updated = await tx.competencies.update({ where: { id: params.competencyId }, data: body, select: competencySelect });
      await audit(tx, req, "competency.update", { type: "competency", id: updated.id }, body);
      return updated;
    });
    sendResponse(res, { data: row });
  },
);

adminCurriculumRouter.delete("/competencies/:competencyId", validate(competencyParams), async (req, res) => {
  const { competencyId } = getValid(req, competencyParams).params;
  const competency = await prisma.competencies.findUnique({ where: { id: competencyId }, select: { title_en: true } });
  if (!competency) throw createAppError("NOT_FOUND", "Competency not found");
  const skills = await prisma.skills.count({ where: { competency_id: competencyId } });
  inUse("Competency is in use", [{ field: "skills", count: skills, message: "skills belong to this competency" }]);
  await prisma.$transaction(async (tx) => {
    await tx.competencies.delete({ where: { id: competencyId } });
    await audit(tx, req, "competency.delete", { type: "competency", id: competencyId }, { title_en: competency.title_en });
  });
  res.status(204).end();
});

/* ───────────────────────── skills ───────────────────────── */

const skillBody = z.object({
  competency_id: idParam,
  code: text(20),
  title_ar: text(200),
  title_en: text(200),
  description_ar: nullableText.optional(),
  description_en: nullableText.optional(),
  age_band: z.enum(["10-12", "13-15", "16-18", "10-15", "13-18"]).nullable().optional(),
  difficulty_level: z.enum(["beginner", "intermediate", "advanced"]).nullable().optional(),
  is_mvp: z.boolean().optional(),
  is_published: z.boolean().optional(),
});
const skillSelect = {
  id: true, competency_id: true, code: true, title_ar: true, title_en: true, description_ar: true, description_en: true,
  age_band: true, difficulty_level: true, is_mvp: true, is_published: true,
} as const;

/** Skills with their prerequisites attached, read in one extra query instead of a relation per row. */
async function withPrerequisites<T extends { id: number }>(rows: T[]) {
  if (rows.length === 0) return rows.map((row) => ({ ...row, prerequisites: [] }));
  const edges = await prisma.skill_prerequisite.findMany({
    where: { skill_id: { in: rows.map((r) => r.id) } },
    select: { skill_id: true, prerequisite_skill_id: true, requirement_type: true },
  });
  return rows.map((row) => ({ ...row, prerequisites: edges.filter((e) => e.skill_id === row.id) }));
}

adminCurriculumRouter.get(
  "/skills",
  validate({ query: paginationQuery.extend({ competencyId: idParam.optional(), published: z.enum(["true", "false"]).optional() }) }),
  async (req, res) => {
    const schema = { query: paginationQuery.extend({ competencyId: idParam.optional(), published: z.enum(["true", "false"]).optional() }) };
    const q = getValid(req, schema).query;
    const where = {
      ...(q.competencyId ? { competency_id: q.competencyId } : {}),
      ...(q.published ? { is_published: q.published === "true" } : {}),
    };
    const [total, rows] = await Promise.all([
      prisma.skills.count({ where }),
      prisma.skills.findMany({ where, select: skillSelect, orderBy: [{ competency_id: "asc" }, { id: "asc" }], ...page(q) }),
    ]);
    sendResponse(res, { data: await withPrerequisites(rows), meta: meta(q, total) });
  },
);

// Declared before /skills/:skillId, otherwise "graph" is read as a skill id.
adminCurriculumRouter.get("/skills/graph", async (_req, res) => {
  const [skills, edges] = await Promise.all([
    prisma.skills.findMany({ select: { id: true, code: true, title_en: true, title_ar: true, is_published: true, competency_id: true }, orderBy: { id: "asc" } }),
    prisma.skill_prerequisite.findMany({
      select: { skill_id: true, prerequisite_skill_id: true, requirement_type: true },
      orderBy: [{ skill_id: "asc" }, { prerequisite_skill_id: "asc" }],
    }),
  ]);
  sendResponse(res, {
    data: {
      skills,
      edges,
      // Skills with no prerequisites first: the order a student can work through them.
      layers: layers(edges, skills.map((s) => s.id)),
      // A loop already stored is reported rather than hidden; the API refuses to create one.
      cycle: findCycle(edges),
    },
  });
});

const skillParams = idParams("skillId");
adminCurriculumRouter.get("/skills/:skillId", validate(skillParams), async (req, res) => {
  const { skillId } = getValid(req, skillParams).params;
  const row = await prisma.skills.findUnique({ where: { id: skillId }, select: skillSelect });
  if (!row) throw createAppError("NOT_FOUND", "Skill not found");
  sendResponse(res, { data: (await withPrerequisites([row]))[0] });
});

adminCurriculumRouter.post("/skills", validate({ body: skillBody }), async (req, res) => {
  const body = getValid(req, { body: skillBody }).body;
  if (body.is_published === true) {
    throw createAppError("NOT_PUBLISHABLE", "Create the skill first, then add its content and publish it");
  }
  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.skills.create({ data: { ...body, is_published: false }, select: skillSelect });
    await audit(tx, req, "skill.create", { type: "skill", id: created.id }, body);
    return created;
  });
  sendResponse(res, { status: 201, data: row });
});

/**
 * A skill can be published only when a student can reach it and get through it: every required
 * prerequisite is published, and something published teaches it.
 */
async function assertSkillPublishable(skillId: number) {
  const [skill, prerequisites, publishedLessons, publishedActivities] = await Promise.all([
    prisma.skills.findUnique({ where: { id: skillId }, select: { code: true } }),
    prisma.skill_prerequisite.findMany({
      where: { skill_id: skillId },
      select: { requirement_type: true, prerequisite_skill_id: true },
    }),
    prisma.lesson_skill.count({ where: { skill_id: skillId, lesson: { is_published: true } } }),
    prisma.activities.count({ where: { skill_id: skillId, is_published: true } }),
  ]);
  if (!skill) throw createAppError("NOT_FOUND", "Skill not found");

  const prerequisiteSkills = await prisma.skills.findMany({
    where: { id: { in: prerequisites.map((p) => p.prerequisite_skill_id) } },
    select: { id: true, code: true, is_published: true },
  });
  const problems = skillPublishProblems({
    code: skill.code,
    is_published: true,
    prerequisites: prerequisites.map((p) => ({
      id: p.prerequisite_skill_id,
      code: prerequisiteSkills.find((s) => s.id === p.prerequisite_skill_id)?.code ?? null,
      is_published: prerequisiteSkills.find((s) => s.id === p.prerequisite_skill_id)?.is_published ?? false,
      requirement_type: p.requirement_type,
    })),
    published_lessons: publishedLessons,
    published_activities: publishedActivities,
  });
  if (problems.length) throw createAppError("NOT_PUBLISHABLE", "Skill is not publishable", { details: problems });
}

/** The other direction: unpublishing a skill leaves every published skill that requires it unreachable. */
async function assertSkillUnpublishable(skillId: number) {
  const dependents = await prisma.skill_prerequisite.findMany({
    where: { prerequisite_skill_id: skillId, requirement_type: "required" },
    select: { skill_id: true },
  });
  if (dependents.length === 0) return;
  const published = await prisma.skills.findMany({
    where: { id: { in: dependents.map((d) => d.skill_id) }, is_published: true },
    select: { code: true },
  });
  if (published.length > 0) {
    throw createAppError("CONFLICT", "Published skills require this skill", {
      details: published.map((p) => ({ field: "is_published", message: `${p.code} is published and requires this skill` })),
    });
  }
}

adminCurriculumRouter.patch(
  "/skills/:skillId",
  validate({ ...skillParams, body: patchOf(skillBody) }),
  async (req, res) => {
    const schema = { ...skillParams, body: patchOf(skillBody) };
    const { params, body } = getValid(req, schema);
    const current = await prisma.skills.findUnique({ where: { id: params.skillId }, select: { is_published: true } });
    if (!current) throw createAppError("NOT_FOUND", "Skill not found");
    if (body.is_published === true && !current.is_published) await assertSkillPublishable(params.skillId);
    if (body.is_published === false && current.is_published) await assertSkillUnpublishable(params.skillId);
    const row = await prisma.$transaction(async (tx) => {
      const updated = await tx.skills.update({ where: { id: params.skillId }, data: body, select: skillSelect });
      await audit(tx, req, "skill.update", { type: "skill", id: updated.id }, body);
      return updated;
    });
    sendResponse(res, { data: row });
  },
);

adminCurriculumRouter.delete("/skills/:skillId", validate(skillParams), async (req, res) => {
  const { skillId } = getValid(req, skillParams).params;
  const skill = await prisma.skills.findUnique({ where: { id: skillId }, select: { code: true } });
  if (!skill) throw createAppError("NOT_FOUND", "Skill not found");
  const [activities, lessons, dependents, mastery] = await Promise.all([
    prisma.activities.count({ where: { skill_id: skillId } }),
    prisma.lesson_skill.count({ where: { skill_id: skillId } }),
    prisma.skill_prerequisite.count({ where: { prerequisite_skill_id: skillId } }),
    prisma.skill_mastery.count({ where: { skill_id: skillId } }),
  ]);
  inUse("Skill is in use", [
    { field: "activities", count: activities, message: "activities use this skill" },
    { field: "lessons", count: lessons, message: "lessons are mapped to this skill" },
    { field: "prerequisites", count: dependents, message: "skills have this skill as a prerequisite" },
    { field: "skill_mastery", count: mastery, message: "students have mastery data for this skill" },
  ]);
  await prisma.$transaction(async (tx) => {
    await tx.skills.delete({ where: { id: skillId } });
    await audit(tx, req, "skill.delete", { type: "skill", id: skillId }, { code: skill.code });
  });
  res.status(204).end();
});

/* ───────────────────────── prerequisite graph ───────────────────────── */

const prereqBody = {
  ...skillParams,
  body: z.object({
    prerequisites: z.array(z.object({ prerequisite_skill_id: idParam, requirement_type: z.enum(["required", "recommended"]) })),
  }),
};

// PUT /admin/skills/:skillId/prerequisites — replaces the list; a loop is refused with the loop named.
adminCurriculumRouter.put("/skills/:skillId/prerequisites", validate(prereqBody), async (req, res) => {
  const { params, body } = getValid(req, prereqBody);
  const skillId = params.skillId;
  const list = body.prerequisites;
  const ids = list.map((p) => p.prerequisite_skill_id);

  if (new Set(ids).size !== ids.length) {
    throw createAppError("VALIDATION_ERROR", undefined, { details: [{ field: "prerequisites", message: "duplicate prerequisite_skill_id" }] });
  }
  const known = await prisma.skills.findMany({ where: { id: { in: [skillId, ...ids] } }, select: { id: true, code: true } });
  if (!known.some((s) => s.id === skillId)) throw createAppError("NOT_FOUND", "Skill not found");
  const missing = ids.filter((id) => !known.some((s) => s.id === id));
  if (missing.length > 0) {
    throw createAppError("VALIDATION_ERROR", undefined, {
      details: missing.map((id) => ({ field: "prerequisites", message: `skill ${id} does not exist` })),
    });
  }

  // The check runs on the graph the change would produce, and names the loop: "HW-03 -> HW-07 -> HW-03"
  // tells the admin which link to remove, "cycle" does not.
  const edges = await prisma.skill_prerequisite.findMany({ select: { skill_id: true, prerequisite_skill_id: true } });
  const cycle = cycleFromChange(edges, skillId, ids);
  if (cycle) {
    const codeOf = new Map(known.map((s) => [s.id, s.code]));
    const label = cycle.map((id) => codeOf.get(id) ?? `#${id}`).join(" -> ");
    throw createAppError("PREREQUISITE_CYCLE", `This would create a loop: ${label}`, {
      details: [{ field: "prerequisites", message: label }],
    });
  }

  const data = await prisma.$transaction(async (tx) => {
    const before = await tx.skill_prerequisite.findMany({ where: { skill_id: skillId }, select: { prerequisite_skill_id: true, requirement_type: true } });
    await tx.skill_prerequisite.deleteMany({ where: { skill_id: skillId } });
    if (list.length > 0) await tx.skill_prerequisite.createMany({ data: list.map((p) => ({ skill_id: skillId, ...p })) });
    await audit(tx, req, "skill.prerequisites.set", { type: "skill", id: skillId }, { before, after: list });
    return tx.skill_prerequisite.findMany({
      where: { skill_id: skillId },
      select: { skill_id: true, prerequisite_skill_id: true, requirement_type: true },
      orderBy: { prerequisite_skill_id: "asc" },
    });
  });
  sendResponse(res, { data });
});

/* ───────────────────────── lessons ───────────────────────── */

const lessonSkill = z.array(z.object({ skill_id: idParam, role_in_lesson: z.enum(["primary", "secondary", "review"]), weight: z.number().min(0).max(1) }));
const lessonBody = z.object({
  domain_id: idParam,
  unit: text(10),
  code: text(20),
  title_ar: text(200),
  title_en: text(200),
  objectives_ar: nullableText.optional(),
  objectives_en: nullableText.optional(),
  content_ar: nullableText.optional(),
  content_en: nullableText.optional(),
  is_premium: z.boolean().optional(),
  is_published: z.boolean().optional(),
  order_index: z.number().int().optional(),
  skills: lessonSkill.optional(),
});
const lessonSelect = {
  id: true, domain_id: true, unit: true, code: true, title_ar: true, title_en: true, objectives_ar: true, objectives_en: true,
  is_premium: true, is_published: true, order_index: true,
} as const;

/** Activity types that count as the lesson's practical part. */
const PRACTICAL_TYPES = new Set(["practical_task", "simulation", "troubleshooting"]);

/**
 * A lesson can be published only with content, a published quiz that can actually be answered, and a
 * published practical activity a student can complete. Takes the client so it runs inside the same
 * transaction as the change it is checking.
 */
async function publishProblems(db: Prisma.TransactionClient, lessonId: number) {
  const [lesson, activities] = await Promise.all([
    db.lesson.findUnique({ where: { id: lessonId }, select: { content_ar: true, content_en: true } }),
    db.activities.findMany({
      where: { lesson_id: lessonId, is_published: true },
      select: { type: true, question_set: true, simulation_template: true, payload_json: true },
    }),
  ]);
  const problems: { field: string; message: string }[] = [];
  if (!lesson?.content_ar && !lesson?.content_en) problems.push({ field: "content", message: "the lesson has no content" });

  const quiz = activities.filter((a) => a.question_set === "quiz");
  const practical = activities.filter((a) => a.question_set === "activity" || PRACTICAL_TYPES.has(a.type));
  if (quiz.length === 0) problems.push({ field: "quiz", message: "the lesson has no published quiz question" });
  else if (!quiz.some(isAnswerable)) problems.push({ field: "quiz", message: "its published quiz questions cannot be answered or graded (check payload_json)" });

  if (practical.length === 0) problems.push({ field: "practical", message: "the lesson has no published practical activity" });
  else if (!practical.some(isAnswerable)) problems.push({ field: "practical", message: "its published practical activity has nothing a student can complete (check payload_json)" });

  return problems;
}

const lessonDetail = async (lessonId: number) => {
  const row = await prisma.lesson.findUnique({ where: { id: lessonId }, select: lessonSelect });
  if (!row) throw createAppError("NOT_FOUND", "Lesson not found");
  const [skills, problems] = await Promise.all([
    prisma.lesson_skill.findMany({ where: { lesson_id: lessonId }, select: { skill_id: true, role_in_lesson: true, weight: true } }),
    publishProblems(prisma, lessonId),
  ]);
  return { ...row, skills, publish_problems: problems };
};

adminCurriculumRouter.get(
  "/lessons",
  validate({ query: paginationQuery.extend({ domainId: idParam.optional(), unit: z.string().max(10).optional(), published: z.enum(["true", "false"]).optional() }) }),
  async (req, res) => {
    const schema = { query: paginationQuery.extend({ domainId: idParam.optional(), unit: z.string().max(10).optional(), published: z.enum(["true", "false"]).optional() }) };
    const q = getValid(req, schema).query;
    const where = {
      ...(q.domainId ? { domain_id: q.domainId } : {}),
      ...(q.unit ? { unit: q.unit } : {}),
      ...(q.published ? { is_published: q.published === "true" } : {}),
    };
    const [total, data] = await Promise.all([
      prisma.lesson.count({ where }),
      prisma.lesson.findMany({ where, select: lessonSelect, orderBy: [{ domain_id: "asc" }, { order_index: "asc" }, { id: "asc" }], ...page(q) }),
    ]);
    sendResponse(res, { data, meta: meta(q, total) });
  },
);

const lessonParams = idParams("lessonId");
adminCurriculumRouter.get("/lessons/:lessonId", validate(lessonParams), async (req, res) => {
  const { lessonId } = getValid(req, lessonParams).params;
  sendResponse(res, { data: await lessonDetail(lessonId) });
});

adminCurriculumRouter.post("/lessons", validate({ body: lessonBody }), async (req, res) => {
  const { skills, is_published, ...fields } = getValid(req, { body: lessonBody }).body;
  if (is_published) {
    // A new lesson has no activities yet, so it cannot pass the publish checks.
    throw createAppError("NOT_PUBLISHABLE", "Create the lesson first, add its quiz and practical activity, then publish it");
  }
  const id = await prisma.$transaction(async (tx) => {
    const created = await tx.lesson.create({ data: { ...fields, is_published: false }, select: { id: true } });
    if (skills?.length) await tx.lesson_skill.createMany({ data: skills.map((s) => ({ lesson_id: created.id, ...s })) });
    await audit(tx, req, "lesson.create", { type: "lesson", id: created.id }, { ...fields, skills });
    return created.id;
  });
  sendResponse(res, { status: 201, data: await lessonDetail(id) });
});

const updateLessonBody = patchOf(lessonBody);
adminCurriculumRouter.patch("/lessons/:lessonId", validate({ ...lessonParams, body: updateLessonBody }), async (req, res) => {
  const schema = { ...lessonParams, body: updateLessonBody };
  const { params, body } = getValid(req, schema);
  const { skills, ...fields } = body as typeof body & { skills?: z.output<typeof lessonSkill> };
  const exists = await prisma.lesson.findUnique({ where: { id: params.lessonId }, select: { id: true } });
  if (!exists) throw createAppError("NOT_FOUND", "Lesson not found");

  await prisma.$transaction(async (tx) => {
    if (Object.keys(fields).length > 0) await tx.lesson.update({ where: { id: params.lessonId }, data: fields });
    if (skills) {
      await tx.lesson_skill.deleteMany({ where: { lesson_id: params.lessonId } });
      if (skills.length > 0) await tx.lesson_skill.createMany({ data: skills.map((s) => ({ lesson_id: params.lessonId, ...s })) });
    }
    // Checked after the change and inside the transaction: content and is_published can arrive in the same
    // request, and a lesson that fails the check rolls the whole change back.
    if (fields.is_published === true) {
      const problems = await publishProblems(tx, params.lessonId);
      if (problems.length) throw createAppError("NOT_PUBLISHABLE", "Lesson is not publishable", { details: problems });
    }
    await audit(tx, req, "lesson.update", { type: "lesson", id: params.lessonId }, body);
  });
  sendResponse(res, { data: await lessonDetail(params.lessonId) });
});

adminCurriculumRouter.delete("/lessons/:lessonId", validate(lessonParams), async (req, res) => {
  const { lessonId } = getValid(req, lessonParams).params;
  const lesson = await prisma.lesson.findUnique({ where: { id: lessonId }, select: { code: true } });
  if (!lesson) throw createAppError("NOT_FOUND", "Lesson not found");
  const [progress, attempts] = await Promise.all([
    prisma.lesson_progress.count({ where: { lesson_id: lessonId } }),
    prisma.attempts.count({ where: { activities: { lesson_id: lessonId } } }),
  ]);
  inUse("Students already have progress in this lesson; unpublish it instead", [
    { field: "lesson_progress", count: progress, message: "students have progress in this lesson" },
    { field: "attempts", count: attempts, message: "attempts were made in this lesson" },
  ]);
  await prisma.$transaction(async (tx) => {
    await tx.lesson.delete({ where: { id: lessonId } });
    await audit(tx, req, "lesson.delete", { type: "lesson", id: lessonId }, { code: lesson.code });
  });
  res.status(204).end();
});

adminCurriculumRouter.post("/lessons/:lessonId/publish", validate(lessonParams), async (req, res) => {
  const { lessonId } = getValid(req, lessonParams).params;
  await lessonDetail(lessonId); // 404 first
  const problems = await publishProblems(prisma, lessonId);
  if (problems.length) throw createAppError("NOT_PUBLISHABLE", "Lesson is not publishable", { details: problems });
  await prisma.$transaction(async (tx) => {
    await tx.lesson.update({ where: { id: lessonId }, data: { is_published: true } });
    await audit(tx, req, "lesson.publish", { type: "lesson", id: lessonId });
  });
  sendResponse(res, { data: await lessonDetail(lessonId) });
});

adminCurriculumRouter.post("/lessons/:lessonId/unpublish", validate(lessonParams), async (req, res) => {
  const { lessonId } = getValid(req, lessonParams).params;
  const lesson = await prisma.lesson.findUnique({ where: { id: lessonId }, select: { id: true } });
  if (!lesson) throw createAppError("NOT_FOUND", "Lesson not found");
  await prisma.$transaction(async (tx) => {
    await tx.lesson.update({ where: { id: lessonId }, data: { is_published: false } });
    await audit(tx, req, "lesson.unpublish", { type: "lesson", id: lessonId });
  });
  sendResponse(res, { data: await lessonDetail(lessonId) });
});

/* ───────────────────────── activities ───────────────────────── */

const activityBody = z.object({
  lesson_id: idParam.nullable().optional(),
  skill_id: idParam,
  type: z.enum(["single_choice", "multiple_select", "true_false", "scenario", "practical_task", "troubleshooting", "simulation", "mission_step"]),
  question_set: z.enum(["practice", "quiz", "alternative", "activity", "diagnostic", "challenge"]),
  simulation_template: z.string().trim().min(1).max(10).nullable().optional(),
  variant_number: z.number().int().min(1).optional(),
  difficulty: z.enum(["easy", "medium", "hard"]).nullable().optional(),
  title_ar: nullableText.optional(),
  title_en: nullableText.optional(),
  is_published: z.boolean().optional(),
  payload_json: z.record(z.string(), z.unknown()).optional(),
});
const activitySelect = {
  id: true, lesson_id: true, skill_id: true, type: true, question_set: true, simulation_template: true, variant_number: true,
  difficulty: true, title_ar: true, title_en: true, is_published: true, payload_json: true,
} as const;

/** Rules the database also enforces, with messages an admin can act on. */
function activityProblems(a: { lesson_id?: number | null; type?: string; question_set?: string; simulation_template?: string | null }) {
  const problems: { field: string; message: string }[] = [];
  if (a.lesson_id == null && a.question_set && !["diagnostic", "challenge"].includes(a.question_set)) {
    problems.push({ field: "lesson_id", message: "lesson_id may be null only when question_set is diagnostic or challenge" });
  }
  if (a.type === "simulation" && !a.simulation_template) {
    problems.push({ field: "simulation_template", message: "required when type = simulation" });
  }
  return problems;
}

/** Publishing is a promise that a student can answer it, so an unanswerable activity is refused. */
function assertActivityPublishable(a: { is_published?: boolean; type: string; question_set: string; simulation_template?: string | null; payload_json?: unknown }) {
  if (a.is_published !== true) return;
  const problems = activityPublishProblems({
    type: a.type,
    question_set: a.question_set,
    simulation_template: a.simulation_template ?? null,
    payload_json: a.payload_json,
  });
  if (problems.length) throw createAppError("NOT_PUBLISHABLE", "Activity is not publishable", { details: problems });
}

const toDb = (body: Record<string, unknown>) => {
  const { payload_json, ...rest } = body;
  return { ...rest, ...(payload_json !== undefined ? { payload_json: payload_json as Prisma.InputJsonValue } : {}) };
};

adminCurriculumRouter.get(
  "/activities",
  validate({ query: paginationQuery.extend({ lessonId: idParam.optional(), skillId: idParam.optional() }) }),
  async (req, res) => {
    const schema = { query: paginationQuery.extend({ lessonId: idParam.optional(), skillId: idParam.optional() }) };
    const q = getValid(req, schema).query;
    const where = { ...(q.lessonId ? { lesson_id: q.lessonId } : {}), ...(q.skillId ? { skill_id: q.skillId } : {}) };
    const [total, data] = await Promise.all([
      prisma.activities.count({ where }),
      prisma.activities.findMany({ where, select: activitySelect, orderBy: [{ lesson_id: "asc" }, { id: "asc" }], ...page(q) }),
    ]);
    sendResponse(res, { data, meta: meta(q, total) });
  },
);

const activityParams = idParams("activityId");
adminCurriculumRouter.get("/activities/:activityId", validate(activityParams), async (req, res) => {
  const { activityId } = getValid(req, activityParams).params;
  const row = await prisma.activities.findUnique({ where: { id: activityId }, select: activitySelect });
  if (!row) throw createAppError("NOT_FOUND", "Activity not found");
  sendResponse(res, { data: row });
});

adminCurriculumRouter.post("/activities", validate({ body: activityBody }), async (req, res) => {
  const body = getValid(req, { body: activityBody }).body;
  const problems = activityProblems(body);
  if (problems.length) throw createAppError("VALIDATION_ERROR", undefined, { details: problems });
  assertActivityPublishable(body);
  const id = await prisma.$transaction(async (tx) => {
    const created = await tx.activities.create({ data: { lesson_id: null, ...toDb(body) } as Prisma.activitiesUncheckedCreateInput, select: { id: true } });
    await audit(tx, req, "activity.create", { type: "activity", id: created.id }, { ...body, payload_json: undefined });
    return created.id;
  });
  const row = await prisma.activities.findUnique({ where: { id }, select: activitySelect });
  sendResponse(res, { status: 201, data: row });
});

adminCurriculumRouter.patch(
  "/activities/:activityId",
  validate({ ...activityParams, body: patchOf(activityBody) }),
  async (req, res) => {
    const schema = { ...activityParams, body: patchOf(activityBody) };
    const { params, body } = getValid(req, schema);
    const current = await prisma.activities.findUnique({
      where: { id: params.activityId },
      select: { lesson_id: true, type: true, question_set: true, simulation_template: true, payload_json: true, is_published: true },
    });
    if (!current) throw createAppError("NOT_FOUND", "Activity not found");
    const merged = { ...current, ...body };
    const problems = activityProblems(merged);
    if (problems.length) throw createAppError("VALIDATION_ERROR", undefined, { details: problems });
    // Re-checked on every edit of a published activity: changing the payload can break a live question.
    assertActivityPublishable(merged);

    await prisma.$transaction(async (tx) => {
      await tx.activities.update({ where: { id: params.activityId }, data: toDb(body) as Prisma.activitiesUncheckedUpdateInput });
      await audit(tx, req, "activity.update", { type: "activity", id: params.activityId }, { ...body, payload_json: body.payload_json ? "(changed)" : undefined });
    });
    const row = await prisma.activities.findUnique({ where: { id: params.activityId }, select: activitySelect });
    sendResponse(res, { data: row });
  },
);

adminCurriculumRouter.delete("/activities/:activityId", validate(activityParams), async (req, res) => {
  const { activityId } = getValid(req, activityParams).params;
  const activity = await prisma.activities.findUnique({ where: { id: activityId }, select: { id: true } });
  if (!activity) throw createAppError("NOT_FOUND", "Activity not found");
  const attempts = await prisma.attempts.count({ where: { activity_id: activityId } });
  inUse("Students already answered this activity; unpublish it instead", [
    { field: "attempts", count: attempts, message: "attempts were made on this activity" },
  ]);
  await prisma.$transaction(async (tx) => {
    await tx.activities.delete({ where: { id: activityId } });
    await audit(tx, req, "activity.delete", { type: "activity", id: activityId });
  });
  res.status(204).end();
});
