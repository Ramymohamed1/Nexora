import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "../../../generated/prisma/client";
import { audit } from "../../lib/audit";
import { AgeBand, LessonSkillRole, RequirementType, SkillDifficulty, queryBool } from "../../lib/enums";
import { createAppError } from "../../lib/errors";
import { paginationQuery, toPageMeta, toSkipTake } from "../../lib/pagination";
import { prisma } from "../../lib/prisma";
import { sendResponse } from "../../lib/response";
import { findCycle, layers } from "../../lib/prerequisiteGraph";
import { isAnswerable, skillPublishProblems } from "../../lib/publishRules";
import { idParam } from "../../lib/schema";
import { lessonDetailSelect, lessonSelect, num, prereqSelect, skillSelect, toLesson, withPrerequisites } from "../../lib/serialize";
import { getValid, validate } from "../../middlewares/validate";
import { idParams, nullableText, patchOf, text } from "./util";

export const adminCurriculumRouter = Router();

/* ───────────────────────── Domains ───────────────────────── */

const domainBody = z.object({
  code: text(50),
  title_ar: text(200),
  title_en: text(200),
  order_index: z.number().int().optional(),
});
const domainSelect = { id: true, code: true, title_ar: true, title_en: true, order_index: true } as const;

// POST /admin/domains
const createDomain = { body: domainBody };
adminCurriculumRouter.post("/domains", validate(createDomain), async (req, res) => {
  const body = getValid(req, createDomain).body;
  const data = await prisma.$transaction(async (tx) => {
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
  const data = await prisma.$transaction(async (tx) => {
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
  const domain = await prisma.domains.findUnique({ where: { id: domainId }, select: { id: true, code: true } });
  if (!domain) throw createAppError("NOT_FOUND", "Domain not found");
  await prisma.$transaction(async (tx) => {
    // Lock the row first: every child insert takes a shared lock on it, so nothing can attach between
    // the counts and the delete, and the counts stay inside the same transaction as the delete.
    await tx.$queryRaw`SELECT id FROM domains WHERE id = ${domainId} FOR UPDATE`;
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

const competencyBody = z.object({
  domain_id: idParam,
  title_ar: text(200),
  title_en: text(200),
  order_index: z.number().int().optional(),
});
const competencySelect = { id: true, domain_id: true, title_ar: true, title_en: true, order_index: true } as const;

// POST /admin/competencies
const createCompetency = { body: competencyBody };
adminCurriculumRouter.post("/competencies", validate(createCompetency), async (req, res) => {
  const body = getValid(req, createCompetency).body;
  const data = await prisma.$transaction(async (tx) => {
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
  const data = await prisma.$transaction(async (tx) => {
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
  const competency = await prisma.competencies.findUnique({ where: { id: competencyId }, select: { id: true, title_en: true } });
  if (!competency) throw createAppError("NOT_FOUND", "Competency not found");
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM competencies WHERE id = ${competencyId} FOR UPDATE`;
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
const skillBody = z.object({
  competency_id: idParam,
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
  skill_prerequisite_skill_prerequisite_skill_idToskills: unknown[];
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
  const data = await prisma.$transaction(async (tx) => {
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

/**
 * A skill can be published only when a student can reach it and get through it: every required
 * prerequisite is published, and something published teaches it.
 */
async function assertSkillPublishable(skillId: number) {
  const [skill, prerequisites, publishedLessons, publishedActivities] = await Promise.all([
    prisma.skills.findUnique({ where: { id: skillId }, select: { code: true } }),
    prisma.skill_prerequisite.findMany({ where: { skill_id: skillId }, select: { requirement_type: true, prerequisite_skill_id: true } }),
    prisma.lesson_skill.count({ where: { skill_id: skillId, lesson: { is_published: true } } }),
    // Only activities a student can reach: an activity in an unpublished lesson is not published content.
    prisma.activities.count({ where: { skill_id: skillId, is_published: true, lesson: { is_published: true } } }),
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
  if (problems.length) throw createAppError("VALIDATION_ERROR", "Skill is not publishable", { status: 422, details: problems });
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
    throw createAppError("VALIDATION_ERROR", "Published skills require this skill", {
      status: 409,
      details: published.map((p) => ({ field: "is_published", message: `${p.code} is published and requires this skill` })),
    });
  }
}

// PATCH /admin/skills/:skillId
const updateSkill = { ...skillParams, body: patchOf(skillBody) };
adminCurriculumRouter.patch("/skills/:skillId", validate(updateSkill), async (req, res) => {
  const { params, body } = getValid(req, updateSkill);
  const current = await prisma.skills.findUnique({ where: { id: params.skillId }, select: { is_published: true } });
  if (!current) throw createAppError("NOT_FOUND", "Skill not found");
  if (body.is_published === true && !current.is_published) await assertSkillPublishable(params.skillId);
  if (body.is_published === false && current.is_published) await assertSkillUnpublishable(params.skillId);
  const data = await prisma.$transaction(async (tx) => {
    const row = await tx.skills.update({ where: { id: params.skillId }, data: body, select: adminSkillSelect });
    await audit(tx, req, "skill.update", { type: "skill", id: row.id }, body);
    return row;
  });
  sendResponse(res, { data: toAdminSkill(data) });
});

// DELETE /admin/skills/:skillId
// 409 when the skill is used: by activities, lessons, other skills' prerequisites, or student data.
// (The database would otherwise delete student mastery rows with it.)
adminCurriculumRouter.delete("/skills/:skillId", validate(skillParams), async (req, res) => {
  const { skillId } = getValid(req, skillParams).params;
  const skill = await prisma.skills.findUnique({ where: { id: skillId }, select: { id: true, code: true } });
  if (!skill) throw createAppError("NOT_FOUND", "Skill not found");
  const [activities, lessons, dependents, mastery, achievements] = await Promise.all([
    prisma.activities.count({ where: { skill_id: skillId } }),
    prisma.lesson_skill.count({ where: { skill_id: skillId } }),
    prisma.skill_prerequisite.count({ where: { prerequisite_skill_id: skillId } }),
    prisma.skill_mastery.count({ where: { skill_id: skillId } }),
    prisma.student_achievement.count({ where: { skill_id: skillId } }),
  ]);
  if (activities + lessons + dependents + mastery + achievements > 0) {
    throw createAppError("VALIDATION_ERROR", "Skill is in use", {
      status: 409,
      details: [
        ...(activities ? [{ field: "activities", message: `${activities} activities use this skill` }] : []),
        ...(lessons ? [{ field: "lessons", message: `${lessons} lessons are mapped to this skill` }] : []),
        ...(dependents ? [{ field: "prerequisites", message: `${dependents} skills have this skill as a prerequisite` }] : []),
        ...(mastery ? [{ field: "skill_mastery", message: `${mastery} students have mastery data for this skill` }] : []),
        ...(achievements ? [{ field: "student_achievement", message: `${achievements} student achievements were awarded for this skill` }] : []),
      ],
    });
  }
  await prisma.$transaction(async (tx) => {
    await tx.skills.delete({ where: { id: skillId } });
    await audit(tx, req, "skill.delete", { type: "skill", id: skillId }, { code: skill.code });
  });
  res.status(204).end();
});

// PUT /admin/skills/:skillId/prerequisites  (replaces the list; cycles -> 422 PREREQUISITE_CYCLE)
const setPrereqs = {
  ...skillParams,
  body: z.object({
    prerequisites: z.array(z.object({ prerequisite_skill_id: idParam, requirement_type: RequirementType })),
  }),
};
adminCurriculumRouter.put("/skills/:skillId/prerequisites", validate(setPrereqs), async (req, res) => {
  const { params, body } = getValid(req, setPrereqs);
  const skillId = params.skillId;
  const list = body.prerequisites;

  const ids = list.map((p) => p.prerequisite_skill_id);
  if (ids.includes(skillId)) {
    throw createAppError("PREREQUISITE_CYCLE", "A skill cannot be its own prerequisite");
  }
  if (new Set(ids).size !== ids.length) {
    throw createAppError("VALIDATION_ERROR", undefined, { details: [{ field: "prerequisites", message: "duplicate prerequisite_skill_id" }] });
  }
  const existing = await prisma.skills.findMany({ where: { id: { in: [skillId, ...ids] } }, select: { id: true } });
  if (!existing.some((s) => s.id === skillId)) throw createAppError("NOT_FOUND", "Skill not found");
  const missing = ids.filter((id) => !existing.some((s) => s.id === id));
  if (missing.length) {
    throw createAppError("VALIDATION_ERROR", undefined, {
      details: missing.map((id) => ({ field: "prerequisites", message: `skill ${id} does not exist` })),
    });
  }

  // Cycle check on the graph after the change: can skillId be reached from one of its new prerequisites?
  const edges = await prisma.skill_prerequisite.findMany({ where: { NOT: { skill_id: skillId } }, select: { skill_id: true, prerequisite_skill_id: true } });
  const next = new Map<number, number[]>();
  for (const e of edges) next.set(e.skill_id, [...(next.get(e.skill_id) ?? []), e.prerequisite_skill_id]);
  const stack = [...ids];
  const seen = new Set<number>();
  while (stack.length) {
    const s = stack.pop()!;
    if (s === skillId) throw createAppError("PREREQUISITE_CYCLE");
    if (seen.has(s)) continue;
    seen.add(s);
    stack.push(...(next.get(s) ?? []));
  }

  const data = await prisma.$transaction(async (tx) => {
    const before = await tx.skill_prerequisite.findMany({ where: { skill_id: skillId }, select: { prerequisite_skill_id: true, requirement_type: true } });
    await tx.skill_prerequisite.deleteMany({ where: { skill_id: skillId } });
    if (list.length) {
      await tx.skill_prerequisite.createMany({ data: list.map((p) => ({ skill_id: skillId, ...p })) });
    }
    await audit(tx, req, "skill.prerequisites.set", { type: "skill", id: skillId }, { before, after: list });
    // The only place a prerequisite edge is created, so the invariant is enforced here too:
    // a published skill must not depend on something a student cannot reach.
    const target = await tx.skills.findUnique({ where: { id: skillId }, select: { is_published: true } });
    if (target?.is_published && list.length) {
      const rows = await tx.skills.findMany({ where: { id: { in: ids } }, select: { code: true, is_published: true } });
      const unpublished = rows.filter((s) => !s.is_published);
      if (unpublished.length) {
        throw createAppError("VALIDATION_ERROR", "A published skill cannot require an unpublished skill", {
          status: 422,
          details: unpublished.map((s) => ({ field: "prerequisites", message: `${s.code} is not published` })),
        });
      }
    }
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
  .array(z.object({ skill_id: idParam, role_in_lesson: LessonSkillRole, weight: z.number().min(0).max(1) }))
  .refine((a) => new Set(a.map((s) => s.skill_id)).size === a.length, { message: "duplicate skill_id" });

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
  skills: lessonSkills.optional(),
});

/** Activity types that count as the lesson's practical part. */
const PRACTICAL_TYPES = new Set(["practical_task", "simulation", "troubleshooting"]);

/**
 * A lesson can be published only with content, a quiz that can be answered and a practical activity
 * a student can complete.
 * Returns the list of missing parts (empty = publishable).
 */
async function publishProblems(db: Prisma.TransactionClient, lessonId: number) {
  const [lesson, activities] = await Promise.all([
    db.lesson.findUnique({ where: { id: lessonId }, select: { content_json: true, content_ar: true, content_en: true } }),
    db.activities.findMany({
      where: { lesson_id: lessonId, is_published: true },
      select: { type: true, question_set: true, simulation_template: true, payload_json: true },
    }),
  ]);
  const problems: { field: string; message: string }[] = [];
  if (!lesson?.content_json && !lesson?.content_ar && !lesson?.content_en) problems.push({ field: "content", message: "the lesson has no content" });

  const quiz = activities.filter((a) => a.question_set === "quiz");
  const practical = activities.filter((a) => a.question_set === "activity" || PRACTICAL_TYPES.has(a.type));
  if (quiz.length === 0) problems.push({ field: "quiz", message: "the lesson has no published quiz question" });
  else if (!quiz.some(isAnswerable)) problems.push({ field: "quiz", message: "its published quiz questions cannot be answered or graded (check payload_json)" });

  if (practical.length === 0) problems.push({ field: "practical", message: "the lesson has no published practical activity" });
  else if (!practical.some(isAnswerable)) problems.push({ field: "practical", message: "its published practical activity has nothing a student can complete (check payload_json)" });

  return problems;
}

async function assertPublishable(lessonId: number) {
  const problems = await publishProblems(prisma, lessonId);
  if (problems.length) throw createAppError("LESSON_NOT_PUBLISHABLE", undefined, { details: problems });
}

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

// POST /admin/lessons  (created unpublished unless is_published = true and it passes the publish checks)
const createLesson = { body: lessonBody };
adminCurriculumRouter.post("/lessons", validate(createLesson), async (req, res) => {
  const { skills, is_published, ...fields } = getValid(req, createLesson).body;
  if (is_published) {
    // A brand-new lesson has no activities yet, so it cannot pass the publish checks.
    throw createAppError("LESSON_NOT_PUBLISHABLE", "Create the lesson first, add its quiz and practical activity, then publish it");
  }
  const id = await prisma.$transaction(async (tx) => {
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
      publish_problems: await publishProblems(prisma, lessonId),
    },
  });
});

// PATCH /admin/lessons/:lessonId  (skills, when sent, replaces the whole mapping)
const updateLesson = { ...lessonParams, body: patchOf(lessonBody) };
adminCurriculumRouter.patch("/lessons/:lessonId", validate(updateLesson), async (req, res) => {
  const { params, body } = getValid(req, updateLesson);
  const { skills: rawSkills, ...fields } = body;
  const skills = rawSkills as z.output<typeof lessonSkills> | undefined;
  const exists = await prisma.lesson.findUnique({ where: { id: params.lessonId }, select: { id: true } });
  if (!exists) throw createAppError("NOT_FOUND", "Lesson not found");
  await prisma.$transaction(async (tx) => {
    if (Object.keys(fields).length) await tx.lesson.update({ where: { id: params.lessonId }, data: fields });
    if (skills) {
      await tx.lesson_skill.deleteMany({ where: { lesson_id: params.lessonId } });
      if (skills.length) await tx.lesson_skill.createMany({ data: skills.map((s) => ({ lesson_id: params.lessonId, ...s })) });
    }
    // Checked after the change is applied and inside the transaction: content and is_published can arrive
    // in the same request, and a lesson that fails the check rolls the whole change back. It also runs
    // when the lesson was already published, because editing a live lesson can strand students too.
    const after = await tx.lesson.findUnique({ where: { id: params.lessonId }, select: { is_published: true } });
    if (after?.is_published) {
      const problems = await publishProblems(tx, params.lessonId);
      if (problems.length) throw createAppError("LESSON_NOT_PUBLISHABLE", undefined, { details: problems });
    }
    await audit(tx, req, "lesson.update", { type: "lesson", id: params.lessonId }, body);
  });
  sendResponse(res, { data: await adminLesson(params.lessonId) });
});

// DELETE /admin/lessons/:lessonId
// 409 when students already have progress or attempts in it (the database would delete them too); unpublish instead.
adminCurriculumRouter.delete("/lessons/:lessonId", validate(lessonParams), async (req, res) => {
  const { lessonId } = getValid(req, lessonParams).params;
  const lesson = await prisma.lesson.findUnique({ where: { id: lessonId }, select: { code: true } });
  if (!lesson) throw createAppError("NOT_FOUND", "Lesson not found");
  const [progress, attempts] = await Promise.all([
    prisma.lesson_progress.count({ where: { lesson_id: lessonId } }),
    prisma.attempts.count({ where: { activities: { lesson_id: lessonId } } }),
  ]);
  if (progress + attempts > 0) {
    throw createAppError("VALIDATION_ERROR", "Students already have progress in this lesson; unpublish it instead", { status: 409 });
  }
  await prisma.$transaction(async (tx) => {
    await tx.lesson.delete({ where: { id: lessonId } });
    await audit(tx, req, "lesson.delete", { type: "lesson", id: lessonId }, { code: lesson.code });
  });
  res.status(204).end();
});

// POST /admin/lessons/:lessonId/publish  (422 LESSON_NOT_PUBLISHABLE lists what is missing)
adminCurriculumRouter.post("/lessons/:lessonId/publish", validate(lessonParams), async (req, res) => {
  const { lessonId } = getValid(req, lessonParams).params;
  await adminLesson(lessonId); // 404 first
  await assertPublishable(lessonId);
  await prisma.$transaction(async (tx) => {
    await tx.lesson.update({ where: { id: lessonId }, data: { is_published: true } });
    await audit(tx, req, "lesson.publish", { type: "lesson", id: lessonId });
  });
  sendResponse(res, { data: await adminLesson(lessonId) });
});

// POST /admin/lessons/:lessonId/unpublish
adminCurriculumRouter.post("/lessons/:lessonId/unpublish", validate(lessonParams), async (req, res) => {
  const { lessonId } = getValid(req, lessonParams).params;
  await adminLesson(lessonId);
  await prisma.$transaction(async (tx) => {
    await tx.lesson.update({ where: { id: lessonId }, data: { is_published: false } });
    await audit(tx, req, "lesson.unpublish", { type: "lesson", id: lessonId });
  });
  sendResponse(res, { data: await adminLesson(lessonId) });
});
