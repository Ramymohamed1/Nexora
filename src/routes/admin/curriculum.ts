import { Router } from "express";
import { z } from "zod";
import { audit } from "../../lib/audit";
import { AgeBand, LessonSkillRole, RequirementType, SkillDifficulty, queryBool } from "../../lib/enums";
import { createAppError } from "../../lib/errors";
import { paginationQuery, toPageMeta, toSkipTake } from "../../lib/pagination";
import { prisma } from "../../lib/prisma";
import { sendResponse } from "../../lib/response";
import { findCycle, findCycleThrough, layers } from "../../lib/prerequisiteGraph";
import { curriculumTransaction, lockCurriculumRow } from "../../lib/curriculumTransaction";
import { assertPublishedLessonValid, assertPublishedSkillValid, assertSkillsOfLessonValid, lessonPublishProblems, lessonSkillIds, lessonViolations, skillProblems, skillViolations, snapshotSkills, type CurriculumDb } from "../../lib/curriculumInvariants";
import { idParam } from "../../lib/schema";
import { lessonDetailSelect, lessonSelect, num, prereqSelect, skillSelect, toLesson, withPrerequisites, type PrerequisiteRef } from "../../lib/serialize";
import { getValid, validate } from "../../middlewares/validate";
import { bodyId, idParams, int32, nullableText, patchOf, text } from "./util";

export const adminCurriculumRouter = Router();

/* ───────────────────────── Domains ───────────────────────── */

const domainBody = z.strictObject({
  code: text(50),
  title_ar: text(200),
  title_en: text(200),
  order_index: int32.optional(),
});
const domainSelect = { id: true, code: true, title_ar: true, title_en: true, order_index: true } as const;

// GET /admin/domains?page&limit (with child counts for the admin screen)
const listDomains = { query: paginationQuery };
adminCurriculumRouter.get("/domains", validate(listDomains), async (req, res) => {
  const q = getValid(req, listDomains).query;
  const [total, rows] = await Promise.all([
    prisma.domains.count(),
    prisma.domains.findMany({
      select: { ...domainSelect, _count: { select: { competencies: true, lesson: true } } },
      orderBy: [{ order_index: "asc" }, { id: "asc" }],
      ...toSkipTake(q),
    }),
  ]);
  sendResponse(res, {
    data: rows.map(({ _count, ...d }) => ({ ...d, competency_count: _count.competencies, lesson_count: _count.lesson })),
    meta: toPageMeta(q, total),
  });
});

// GET /admin/domains/:domainId
adminCurriculumRouter.get("/domains/:domainId", validate(idParams("domainId")), async (req, res) => {
  const { domainId } = getValid(req, idParams("domainId")).params;
  const row = await prisma.domains.findUnique({ where: { id: domainId }, select: { ...domainSelect, _count: { select: { competencies: true, lesson: true } } } });
  if (!row) throw createAppError("NOT_FOUND", "Domain not found");
  const { _count, ...d } = row;
  sendResponse(res, { data: { ...d, competency_count: _count.competencies, lesson_count: _count.lesson } });
});

// POST /admin/domains
const createDomain = { body: domainBody };
adminCurriculumRouter.post("/domains", validate(createDomain), async (req, res) => {
  const body = getValid(req, createDomain).body;
  const data = await curriculumTransaction(async (tx) => {
    const row = await tx.domains.create({ data: body, select: domainSelect });
    await audit(tx, req, "domain.create", { type: "domain", id: row.id }, body);
    return row;
  });
  sendResponse(res, { status: 201, data });
});

// PATCH /admin/domains/:domainId
const updateDomain = { ...idParams("domainId"), body: patchOf(domainBody) };
adminCurriculumRouter.patch("/domains/:domainId", validate(updateDomain), async (req, res) => {
  const { params, body } = getValid(req, updateDomain);
  const data = await curriculumTransaction(async (tx) => {
    const row = await tx.domains.update({ where: { id: params.domainId }, data: body, select: domainSelect });
    await audit(tx, req, "domain.update", { type: "domain", id: row.id }, body);
    return row;
  });
  sendResponse(res, { data });
});

// DELETE /admin/domains/:domainId  (409 while anything still belongs to it)
const domainParams = idParams("domainId");
adminCurriculumRouter.delete("/domains/:domainId", validate(domainParams), async (req, res) => {
  const { domainId } = getValid(req, domainParams).params;
  await curriculumTransaction(async (tx) => {
    // Lock the row first: every child insert takes a shared lock on it, so nothing can attach between
    // the counts and the delete, and the counts stay inside the same transaction as the delete.
    await lockCurriculumRow(tx, "domains", domainId);     const domain = await tx.domains.findUnique({ where: { id: domainId }, select: { id: true, code: true } });     if (!domain) throw createAppError("NOT_FOUND", "Domain not found");
    const [competencies, skills, lessons, achievements] = await Promise.all([
      tx.competencies.count({ where: { domain_id: domainId } }),
      tx.skills.count({ where: { competencies: { domain_id: domainId } } }),
      tx.lesson.count({ where: { domain_id: domainId } }),
      // student_achievement.domain_id cascades: a 204 must never destroy awarded achievements.
      tx.student_achievement.count({ where: { domain_id: domainId } }),
    ]);
    if (competencies + skills + lessons + achievements > 0) {
      throw createAppError("VALIDATION_ERROR", "Domain is in use", {
        status: 409,
        details: [
          ...(competencies ? [{ field: "competencies", message: `${competencies} competencies are in this domain` }] : []),
          ...(skills ? [{ field: "skills", message: `${skills} skills belong to its competencies` }] : []),
          ...(lessons ? [{ field: "lessons", message: `${lessons} lessons are in this domain` }] : []),
          ...(achievements ? [{ field: "student_achievement", message: `${achievements} student achievements were awarded in this domain` }] : []),
        ],
      });
    }
    await tx.domains.delete({ where: { id: domainId } });
    await audit(tx, req, "domain.delete", { type: "domain", id: domainId }, { code: domain.code });
  });
  res.status(204).end();
});

/* ───────────────────────── Competencies ───────────────────────── */

const competencyBody = z.strictObject({
  domain_id: bodyId,
  title_ar: text(200),
  title_en: text(200),
  order_index: int32.optional(),
});
const competencySelect = { id: true, domain_id: true, title_ar: true, title_en: true, order_index: true } as const;

// GET /admin/competencies?domainId&page&limit (with skill counts)
const listCompetencies = { query: paginationQuery.extend({ domainId: idParam.optional() }) };
adminCurriculumRouter.get("/competencies", validate(listCompetencies), async (req, res) => {
  const q = getValid(req, listCompetencies).query;
  const where = q.domainId ? { domain_id: q.domainId } : {};
  const [total, rows] = await Promise.all([
    prisma.competencies.count({ where }),
    prisma.competencies.findMany({
      where,
      select: { ...competencySelect, _count: { select: { skills: true } } },
      orderBy: [{ domain_id: "asc" }, { order_index: "asc" }, { id: "asc" }],
      ...toSkipTake(q),
    }),
  ]);
  sendResponse(res, {
    data: rows.map(({ _count, ...c }) => ({ ...c, skill_count: _count.skills })),
    meta: toPageMeta(q, total),
  });
});

// GET /admin/competencies/:competencyId
adminCurriculumRouter.get("/competencies/:competencyId", validate(idParams("competencyId")), async (req, res) => {
  const { competencyId } = getValid(req, idParams("competencyId")).params;
  const row = await prisma.competencies.findUnique({ where: { id: competencyId }, select: { ...competencySelect, _count: { select: { skills: true } } } });
  if (!row) throw createAppError("NOT_FOUND", "Competency not found");
  const { _count, ...c } = row;
  sendResponse(res, { data: { ...c, skill_count: _count.skills } });
});

// POST /admin/competencies
const createCompetency = { body: competencyBody };
adminCurriculumRouter.post("/competencies", validate(createCompetency), async (req, res) => {
  const body = getValid(req, createCompetency).body;
  const data = await curriculumTransaction(async (tx) => {
    const row = await tx.competencies.create({ data: body, select: competencySelect });
    await audit(tx, req, "competency.create", { type: "competency", id: row.id }, body);
    return row;
  });
  sendResponse(res, { status: 201, data });
});

// PATCH /admin/competencies/:competencyId
const updateCompetency = { ...idParams("competencyId"), body: patchOf(competencyBody) };
adminCurriculumRouter.patch("/competencies/:competencyId", validate(updateCompetency), async (req, res) => {
  const { params, body } = getValid(req, updateCompetency);
  const data = await curriculumTransaction(async (tx) => {
    const row = await tx.competencies.update({ where: { id: params.competencyId }, data: body, select: competencySelect });
    await audit(tx, req, "competency.update", { type: "competency", id: row.id }, body);
    return row;
  });
  sendResponse(res, { data });
});

// DELETE /admin/competencies/:competencyId  (409 while skills still belong to it)
const competencyParams = idParams("competencyId");
adminCurriculumRouter.delete("/competencies/:competencyId", validate(competencyParams), async (req, res) => {
  const { competencyId } = getValid(req, competencyParams).params;
  await curriculumTransaction(async (tx) => {
    await lockCurriculumRow(tx, "competencies", competencyId);
    const competency = await tx.competencies.findUnique({ where: { id: competencyId }, select: { id: true, title_en: true } });
    if (!competency) throw createAppError("NOT_FOUND", "Competency not found");
    const skills = await tx.skills.count({ where: { competency_id: competencyId } });
    if (skills > 0) {
      throw createAppError("VALIDATION_ERROR", "Competency is in use", {
        status: 409,
        details: [{ field: "skills", message: `${skills} skills belong to this competency` }],
      });
    }
    await tx.competencies.delete({ where: { id: competencyId } });
    await audit(tx, req, "competency.delete", { type: "competency", id: competencyId }, { title_en: competency.title_en });
  });
  res.status(204).end();
});

/* ───────────────────────── Skills ───────────────────────── */

const prob = z.number().min(0).max(1);
const skillBody = z.strictObject({
  competency_id: bodyId,
  code: text(20),
  title_ar: text(200),
  title_en: text(200),
  description_ar: nullableText.optional(),
  description_en: nullableText.optional(),
  age_band: AgeBand.nullable().optional(),
  difficulty_level: SkillDifficulty.nullable().optional(),
  bkt_p_init: prob.optional(),
  bkt_p_learn: prob.optional(),
  bkt_p_guess: prob.optional(),
  bkt_p_slip: prob.optional(),
  is_mvp: z.boolean().optional(),
  is_published: z.boolean().optional(),
});
const adminSkillSelect = {
  ...skillSelect, bkt_p_init: true, bkt_p_learn: true, bkt_p_guess: true, bkt_p_slip: true, ...prereqSelect,
} as const;

type AdminSkillRow = {
  bkt_p_init: unknown; bkt_p_learn: unknown; bkt_p_guess: unknown; bkt_p_slip: unknown;
  skill_prerequisite_skill_prerequisite_skill_idToskills: PrerequisiteRef[];
};
const toAdminSkill = <T extends AdminSkillRow>(row: T) => {
  const s = withPrerequisites(row);
  return { ...s, bkt_p_init: num(s.bkt_p_init), bkt_p_learn: num(s.bkt_p_learn), bkt_p_guess: num(s.bkt_p_guess), bkt_p_slip: num(s.bkt_p_slip) };
};

// GET /admin/skills?competencyId&published&page&limit  (includes unpublished)
const listSkills = { query: paginationQuery.extend({ competencyId: idParam.optional(), published: queryBool.optional() }) };
adminCurriculumRouter.get("/skills", validate(listSkills), async (req, res) => {
  const q = getValid(req, listSkills).query;
  const where = {
    ...(q.competencyId ? { competency_id: q.competencyId } : {}),
    ...(q.published !== undefined ? { is_published: q.published } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.skills.count({ where }),
    prisma.skills.findMany({ where, select: adminSkillSelect, orderBy: [{ competency_id: "asc" }, { id: "asc" }], ...toSkipTake(q) }),
  ]);
  sendResponse(res, { data: rows.map(toAdminSkill), meta: toPageMeta(q, total) });
});

// POST /admin/skills
const createSkill = { body: skillBody };
adminCurriculumRouter.post("/skills", validate(createSkill), async (req, res) => {
  const body = getValid(req, createSkill).body;
  if (body.is_published === true) {
    // A brand-new skill has nothing published behind it, so it can never pass the publish checks.
    throw createAppError("VALIDATION_ERROR", "A new skill cannot be created published", {
      status: 422,
      details: [{ field: "is_published", message: "create the skill first, then publish it once a lesson teaches it" }],
    });
  }
  const data = await curriculumTransaction(async (tx) => {
    const row = await tx.skills.create({ data: body, select: adminSkillSelect });
    await audit(tx, req, "skill.create", { type: "skill", id: row.id }, body);
    return row;
  });
  sendResponse(res, { status: 201, data: toAdminSkill(data) });
});

// GET /admin/skills/graph  (every skill and edge at once, so an admin screen can draw the graph)
// Declared before /skills/:skillId, otherwise "graph" is read as a skill id.
adminCurriculumRouter.get("/skills/graph", async (_req, res) => {
  const [skills, edges] = await Promise.all([
    prisma.skills.findMany({
      select: { id: true, code: true, title_en: true, title_ar: true, is_published: true, competency_id: true },
      orderBy: { id: "asc" },
    }),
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
      // The write path refuses to create a loop; anything reported here came from seed data.
      cycle: findCycle(edges),
    },
  });
});

// GET /admin/skills/:skillId
const skillParams = idParams("skillId");
adminCurriculumRouter.get("/skills/:skillId", validate(skillParams), async (req, res) => {
  const { skillId } = getValid(req, skillParams).params;
  const row = await prisma.skills.findUnique({ where: { id: skillId }, select: adminSkillSelect });
  if (!row) throw createAppError("NOT_FOUND", "Skill not found");
  sendResponse(res, { data: toAdminSkill(row) });
});

async function assertSkillUnpublishable(db: CurriculumDb, skillId: number) {
  const dependents = await db.skill_prerequisite.findMany({
    where: { prerequisite_skill_id: skillId, requirement_type: "required" },
    select: { skill_id: true },
  });
  if (!dependents.length) return;
  const published = await db.skills.findMany({
    where: { id: { in: dependents.map((d) => d.skill_id) }, is_published: true },
    select: { code: true },
  });
  if (published.length)
    throw createAppError("VALIDATION_ERROR", "Published skills require this skill", {
      status: 409,
      details: published.map((x) => ({ field: "is_published", message: `${x.code} is published and requires this skill` })),
    });
}

// PATCH /admin/skills/:skillId
const updateSkill = { ...skillParams, body: patchOf(skillBody) };
adminCurriculumRouter.patch("/skills/:skillId", validate(updateSkill), async (req, res) => {
  const { params, body } = getValid(req, updateSkill);
  const data = await curriculumTransaction(async (tx) => {
    const current = await tx.skills.findUnique({ where: { id: params.skillId }, select: { is_published: true } });
    if (!current) throw createAppError("NOT_FOUND", "Skill not found");
    if (body.is_published === false && current.is_published) await assertSkillUnpublishable(tx, params.skillId);
    const skillBefore = await skillViolations(tx, params.skillId);
    const row = await tx.skills.update({ where: { id: params.skillId }, data: body, select: adminSkillSelect });
    // Publishing starts from an empty baseline, so every problem counts. An edit to an
    // already-published skill is refused only for problems it introduces.
    const after = await skillViolations(tx, params.skillId);
    if ([...after].some((key) => !skillBefore.has(key)))
      throw createAppError("VALIDATION_ERROR", "Skill is not publishable", { status: 422, details: await skillProblems(tx, params.skillId) });
    await audit(tx, req, "skill.update", { type: "skill", id: row.id }, body);
    return row;
  });
  sendResponse(res, { data: toAdminSkill(data) });
});

// DELETE /admin/skills/:skillId
// 409 when anything references the skill; several relations cascade, so a 204 must never
// destroy learner data (mastery, gaps, challenge attempts, recommendations, misconceptions).
adminCurriculumRouter.delete("/skills/:skillId", validate(skillParams), async (req, res) => {
  const { skillId } = getValid(req, skillParams).params;
  await curriculumTransaction(async (tx) => {
    const skill = await tx.skills.findUnique({ where: { id: skillId }, select: { id: true, code: true } });
    if (!skill) throw createAppError("NOT_FOUND", "Skill not found");
    await lockCurriculumRow(tx, "skills", skillId);
    const counts = {
      activities: await tx.activities.count({ where: { skill_id: skillId } }),
      lessons: await tx.lesson_skill.count({ where: { skill_id: skillId } }),
      prerequisites: await tx.skill_prerequisite.count({ where: { prerequisite_skill_id: skillId } }),
      skill_mastery: await tx.skill_mastery.count({ where: { skill_id: skillId } }),
      student_achievement: await tx.student_achievement.count({ where: { skill_id: skillId } }),
      learning_gap: await tx.learning_gap.count({ where: { skill_id: skillId } }),
      challenge_attempt: await tx.challenge_attempt.count({ where: { skill_id: skillId } }),
      recommendation: await tx.recommendation.count({ where: { skill_id: skillId } }),
      misconception: await tx.misconception.count({ where: { skill_id: skillId } }),
    };
    const details = Object.entries(counts)
      .filter(([, n]) => n > 0)
      .map(([field, n]) => ({ field, message: `${n} ${field} row(s) reference this skill` }));
    if (details.length) throw createAppError("VALIDATION_ERROR", "Skill is in use", { status: 409, details });
    await tx.skills.delete({ where: { id: skillId } });
    await audit(tx, req, "skill.delete", { type: "skill", id: skillId }, { code: skill.code });
  });
  res.status(204).end();
});

// PUT /admin/skills/:skillId/prerequisites  (replaces the list; cycles -> 422 PREREQUISITE_CYCLE)
const setPrereqs = {
  ...skillParams,
  body: z.strictObject({
    prerequisites: z.array(z.strictObject({ prerequisite_skill_id: bodyId, requirement_type: RequirementType })).max(100),
  }),
};
adminCurriculumRouter.put("/skills/:skillId/prerequisites", validate(setPrereqs), async (req, res) => {
  const { params, body } = getValid(req, setPrereqs);
  const skillId = params.skillId;
  const list = body.prerequisites;
  const ids = list.map((x) => x.prerequisite_skill_id);
  if (ids.includes(skillId)) throw createAppError("PREREQUISITE_CYCLE", "A skill cannot be its own prerequisite");
  if (new Set(ids).size !== ids.length)
    throw createAppError("VALIDATION_ERROR", undefined, { details: [{ field: "prerequisites", message: "duplicate prerequisite_skill_id" }] });
  const data = await curriculumTransaction(async (tx) => {
    const existing = await tx.skills.findMany({ where: { id: { in: [skillId, ...ids] } }, select: { id: true } });
    if (!existing.some((x) => x.id === skillId)) throw createAppError("NOT_FOUND", "Skill not found");
    const missing = ids.filter((id) => !existing.some((x) => x.id === id));
    if (missing.length)
      throw createAppError("VALIDATION_ERROR", undefined, {
        details: missing.map((id) => ({ field: "prerequisites", message: `skill ${id} does not exist` })),
      });
    const edges = await tx.skill_prerequisite.findMany({
      where: { NOT: { skill_id: skillId } },
      select: { skill_id: true, prerequisite_skill_id: true },
    });
    if (findCycleThrough([...edges, ...list.map((x) => ({ skill_id: skillId, prerequisite_skill_id: x.prerequisite_skill_id }))], skillId))
      throw createAppError("PREREQUISITE_CYCLE");
    const before = await tx.skill_prerequisite.findMany({ where: { skill_id: skillId }, select: { prerequisite_skill_id: true, requirement_type: true } });
    const skillBefore = await skillViolations(tx, skillId);
    await tx.skill_prerequisite.deleteMany({ where: { skill_id: skillId } });
    if (list.length) await tx.skill_prerequisite.createMany({ data: list.map((x) => ({ skill_id: skillId, ...x })) });
    await assertPublishedSkillValid(tx, skillId, skillBefore);
    await audit(tx, req, "skill.prerequisites.set", { type: "skill", id: skillId }, { before, after: list });
    return tx.skill_prerequisite.findMany({
      where: { skill_id: skillId },
      select: { skill_id: true, prerequisite_skill_id: true, requirement_type: true },
      orderBy: { prerequisite_skill_id: "asc" },
    });
  });
  sendResponse(res, { data });
});

/* ───────────────────────── Lessons ───────────────────────── */

const lessonSkills = z
  .array(z.strictObject({ skill_id: bodyId, role_in_lesson: LessonSkillRole, weight: z.number().min(0).max(1) })).max(100)
  .refine((a) => new Set(a.map((s) => s.skill_id)).size === a.length, { message: "duplicate skill_id" });

// Strict: a misspelt or unsupported field is a 400, never a silent no-op.
const lessonBody = z.strictObject({
  domain_id: bodyId,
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
  order_index: int32.optional(),
  skills: lessonSkills.optional(),
  // Lesson content_json/media authoring is out of scope for this feature.
  // Reject the fields explicitly instead of silently dropping them, so an
  // admin never believes content was saved when it was not.
  content_json: z.unknown().optional().refine(() => false, { message: "content_json authoring is not supported by this API" }),
  media: z.unknown().optional().refine(() => false, { message: "lesson media authoring is not supported by this API" }),
  lesson_media: z.unknown().optional().refine(() => false, { message: "lesson media authoring is not supported by this API" }),
  // Camel-case spellings of the same fields: rejected too, never silently dropped.
  contentJson: z.unknown().optional().refine(() => false, { message: "content_json authoring is not supported by this API" }),
  lessonMedia: z.unknown().optional().refine(() => false, { message: "lesson media authoring is not supported by this API" }),
});

const adminLesson = async (lessonId: number) => {
  const row = await prisma.lesson.findUnique({ where: { id: lessonId }, select: lessonSelect });
  if (!row) throw createAppError("NOT_FOUND", "Lesson not found");
  return toLesson(row);
};

// GET /admin/lessons?domainId&published&page&limit  (includes unpublished)
const listLessons = { query: paginationQuery.extend({ domainId: idParam.optional(), published: queryBool.optional() }) };
adminCurriculumRouter.get("/lessons", validate(listLessons), async (req, res) => {
  const q = getValid(req, listLessons).query;
  const where = {
    ...(q.domainId ? { domain_id: q.domainId } : {}),
    ...(q.published !== undefined ? { is_published: q.published } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.lesson.count({ where }),
    prisma.lesson.findMany({ where, select: lessonSelect, orderBy: [{ domain_id: "asc" }, { order_index: "asc" }, { id: "asc" }], ...toSkipTake(q) }),
  ]);
  sendResponse(res, { data: rows.map(toLesson), meta: toPageMeta(q, total) });
});

// POST /admin/lessons  (always created unpublished; publish after adding quiz + practical)
const createLesson = { body: lessonBody };
adminCurriculumRouter.post("/lessons", validate(createLesson), async (req, res) => {
  const { skills, is_published, content_json: _cj, media: _m, lesson_media: _lm, contentJson: _cJ, lessonMedia: _lM, ...fields } = getValid(req, createLesson).body;
  if (is_published) {
    // A brand-new lesson has no activities yet, so it cannot pass the publish checks.
    throw createAppError("LESSON_NOT_PUBLISHABLE", "Create the lesson first, add its quiz and practical activity, then publish it");
  }
  const id = await curriculumTransaction(async (tx) => {
    const row = await tx.lesson.create({ data: { ...fields, is_published: false }, select: { id: true } });
    if (skills?.length) await tx.lesson_skill.createMany({ data: skills.map((s) => ({ lesson_id: row.id, ...s })) });
    await audit(tx, req, "lesson.create", { type: "lesson", id: row.id }, { ...fields, skills });
    return row.id;
  });
  sendResponse(res, { status: 201, data: await adminLesson(id) });
});

// GET /admin/lessons/:lessonId  (adds content_json, media and activity counts per question set)
const lessonParams = idParams("lessonId");
adminCurriculumRouter.get("/lessons/:lessonId", validate(lessonParams), async (req, res) => {
  const { lessonId } = getValid(req, lessonParams).params;
  const row = await prisma.lesson.findUnique({ where: { id: lessonId }, select: lessonDetailSelect });
  if (!row) throw createAppError("NOT_FOUND", "Lesson not found");
  const counts = await prisma.activities.groupBy({ by: ["question_set"], where: { lesson_id: lessonId }, _count: { _all: true } });
  sendResponse(res, {
    data: {
      ...toLesson(row),
      activity_counts: Object.fromEntries(counts.map((c) => [c.question_set, c._count._all])),
      publish_problems: await lessonPublishProblems(prisma, lessonId),
    },
  });
});

// PATCH /admin/lessons/:lessonId  (skills, when sent, replaces the whole mapping)
const updateLesson = { ...lessonParams, body: patchOf(lessonBody) };
adminCurriculumRouter.patch("/lessons/:lessonId", validate(updateLesson), async (req, res) => {
  const { params, body } = getValid(req, updateLesson);
  const { skills: rawSkills, content_json: _cj, media: _m, lesson_media: _lm, contentJson: _cJ, lessonMedia: _lM, ...fields } = body;
  const skills = rawSkills as z.output<typeof lessonSkills> | undefined;
  await curriculumTransaction(async (tx) => {
    const exists = await tx.lesson.findUnique({ where: { id: params.lessonId }, select: { id: true, is_published: true } });
    if (!exists) throw createAppError("NOT_FOUND", "Lesson not found");
    const affected = new Set([...(await lessonSkillIds(tx, params.lessonId)), ...(skills?.map((x) => x.skill_id) ?? [])]);
    const skillsBefore = await snapshotSkills(tx, affected);
    const lessonBefore = await lessonViolations(tx, params.lessonId);
    if (Object.keys(fields).length) await tx.lesson.update({ where: { id: params.lessonId }, data: fields });
    if (skills) {
      await tx.lesson_skill.deleteMany({ where: { lesson_id: params.lessonId } });
      if (skills.length) await tx.lesson_skill.createMany({ data: skills.map((x) => ({ lesson_id: params.lessonId, ...x })) });
    }
    if (fields.is_published === true && !exists.is_published) {
      const problems = await lessonPublishProblems(tx, params.lessonId);
      if (problems.length) throw createAppError("LESSON_NOT_PUBLISHABLE", undefined, { details: problems });
    } else {
      await assertPublishedLessonValid(tx, params.lessonId, lessonBefore);
    }
    // Unpublishing/remapping must not leave a published skill with nothing teaching it,
    // including skills taught only by this lesson's activities (lessonSkillIds).
    for (const skillId of affected) await assertPublishedSkillValid(tx, skillId, skillsBefore.get(skillId));
    await audit(tx, req, fields.is_published === true && !exists.is_published ? "lesson.publish" : fields.is_published === false && exists.is_published ? "lesson.unpublish" : "lesson.update", { type: "lesson", id: params.lessonId }, body);
  });
  sendResponse(res, { data: await adminLesson(params.lessonId) });
});

// DELETE /admin/lessons/:lessonId (409 with dependency counts; cascades would destroy them)
adminCurriculumRouter.delete("/lessons/:lessonId", validate(lessonParams), async (req, res) => {
  const { lessonId } = getValid(req, lessonParams).params;
  await curriculumTransaction(async (tx) => {
    const lesson = await tx.lesson.findUnique({ where: { id: lessonId }, select: { code: true } });
    if (!lesson) throw createAppError("NOT_FOUND", "Lesson not found");
    await lockCurriculumRow(tx, "lesson", lessonId);
    const counts = {
      lesson_progress: await tx.lesson_progress.count({ where: { lesson_id: lessonId } }),
      attempts: await tx.attempts.count({ where: { activities: { lesson_id: lessonId } } }),
      recommendation: await tx.recommendation.count({ where: { lesson_id: lessonId } }),
      activities: await tx.activities.count({ where: { lesson_id: lessonId } }),
      lesson_media: await tx.lesson_media.count({ where: { lesson_id: lessonId } }),
    };
    const details = Object.entries(counts).filter(([, n]) => n > 0)
      .map(([field, n]) => ({ field, message: `${n} ${field} row(s) reference this lesson` }));
    if (details.length)
      throw createAppError("VALIDATION_ERROR", "Lesson is in use; unpublish it instead", { status: 409, details });
    const mapped = await tx.lesson_skill.findMany({ where: { lesson_id: lessonId }, select: { skill_id: true } });
    const skillsBefore = await snapshotSkills(tx, mapped.map((m) => m.skill_id));
    await tx.lesson.delete({ where: { id: lessonId } });
    for (const m of mapped) await assertPublishedSkillValid(tx, m.skill_id, skillsBefore.get(m.skill_id));
    await audit(tx, req, "lesson.delete", { type: "lesson", id: lessonId }, { code: lesson.code });
  });
  res.status(204).end();
});

// POST /admin/lessons/:lessonId/publish
adminCurriculumRouter.post("/lessons/:lessonId/publish", validate(lessonParams), async (req, res) => {
  const { lessonId } = getValid(req, lessonParams).params;
  await curriculumTransaction(async (tx) => {
    const lesson = await tx.lesson.findUnique({ where: { id: lessonId }, select: { id: true, is_published: true } });
    if (!lesson) throw createAppError("NOT_FOUND", "Lesson not found");
    const skillsBefore = await snapshotSkills(tx, await lessonSkillIds(tx, lessonId));
    // Same rule as PATCH is_published: a draft must pass in full; republishing changes nothing.
    if (!lesson.is_published) {
      const problems = await lessonPublishProblems(tx, lessonId);
      if (problems.length) throw createAppError("LESSON_NOT_PUBLISHABLE", undefined, { details: problems });
    }
    await tx.lesson.update({ where: { id: lessonId }, data: { is_published: true } });
    await assertSkillsOfLessonValid(tx, lessonId, skillsBefore);
    await audit(tx, req, "lesson.publish", { type: "lesson", id: lessonId });
  });
  sendResponse(res, { data: await adminLesson(lessonId) });
});

// POST /admin/lessons/:lessonId/unpublish (refused if it strands a published skill)
adminCurriculumRouter.post("/lessons/:lessonId/unpublish", validate(lessonParams), async (req, res) => {
  const { lessonId } = getValid(req, lessonParams).params;
  await curriculumTransaction(async (tx) => {
    const lesson = await tx.lesson.findUnique({ where: { id: lessonId }, select: { id: true } });
    if (!lesson) throw createAppError("NOT_FOUND", "Lesson not found");
    const skillsBefore = await snapshotSkills(tx, await lessonSkillIds(tx, lessonId));
    await tx.lesson.update({ where: { id: lessonId }, data: { is_published: false } });
    await assertSkillsOfLessonValid(tx, lessonId, skillsBefore);
    await audit(tx, req, "lesson.unpublish", { type: "lesson", id: lessonId });
  });
  sendResponse(res, { data: await adminLesson(lessonId) });
});
