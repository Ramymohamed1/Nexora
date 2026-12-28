import { Router } from "express";
import { z } from "zod";
import { premiumUnlocked } from "../lib/access";
import { AgeBand } from "../lib/enums";
import { createAppError } from "../lib/errors";
import { paginationQuery, toPageMeta, toSkipTake } from "../lib/pagination";
import { prisma } from "../lib/prisma";
import { sendResponse } from "../lib/response";
import { idParam } from "../lib/schema";
import { lessonDetailSelect, lessonSelect, prereqSelect, skillSelect, toLesson, withPrerequisites } from "../lib/serialize";
import { requireAuth } from "../middlewares/auth";
import { getValid, validate } from "../middlewares/validate";
import { cleanText } from "./admin/util";

export const curriculumRouter = Router();
const anyRole = requireAuth("student", "parent", "admin");

// GET /curriculum/domains
curriculumRouter.get("/domains", anyRole, async (_req, res) => {
  const data = await prisma.domains.findMany({
    select: { id: true, code: true, title_ar: true, title_en: true, order_index: true },
    orderBy: [{ order_index: "asc" }, { id: "asc" }],
  });
  sendResponse(res, { data });
});

// GET /curriculum/domains/:domainId/competencies
const domainParams = { params: z.object({ domainId: idParam }) };
curriculumRouter.get("/domains/:domainId/competencies", anyRole, validate(domainParams), async (req, res) => {
  const { domainId } = getValid(req, domainParams).params;
  const domain = await prisma.domains.findUnique({ where: { id: domainId }, select: { id: true } });
  if (!domain) throw createAppError("NOT_FOUND", "Domain not found");
  const data = await prisma.competencies.findMany({
    where: { domain_id: domainId },
    select: { id: true, domain_id: true, title_ar: true, title_en: true, order_index: true },
    orderBy: [{ order_index: "asc" }, { id: "asc" }],
  });
  sendResponse(res, { data });
});

// GET /curriculum/skills?competencyId&ageBand&page&limit
const skillsQuery = { query: paginationQuery.extend({ competencyId: idParam.optional(), ageBand: AgeBand.optional() }) };
curriculumRouter.get("/skills", anyRole, validate(skillsQuery), async (req, res) => {
  const q = getValid(req, skillsQuery).query;
  const where = {
    is_published: true,
    ...(q.competencyId ? { competency_id: q.competencyId } : {}),
    ...(q.ageBand ? { age_band: q.ageBand } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.skills.count({ where }),
    prisma.skills.findMany({
      where, select: { ...skillSelect, ...prereqSelect }, orderBy: [{ competency_id: "asc" }, { id: "asc" }], ...toSkipTake(q),
    }),
  ]);
  const publishedIds = new Set((await prisma.skills.findMany({ where: { is_published: true }, select: { id: true } })).map((x) => x.id));
  sendResponse(res, { data: rows.map((r) => { const w = withPrerequisites(r) as any; return { ...w, prerequisites: w.prerequisites.filter((x: any) => publishedIds.has(x.prerequisite_skill_id)) }; }), meta: toPageMeta(q, total) });
});

// GET /curriculum/skills/:skillId
const skillParams = { params: z.object({ skillId: idParam }) };
curriculumRouter.get("/skills/:skillId", anyRole, validate(skillParams), async (req, res) => {
  const { skillId } = getValid(req, skillParams).params;
  const row = await prisma.skills.findFirst({ where: { id: skillId, is_published: true }, select: { ...skillSelect, ...prereqSelect } });
  if (!row) throw createAppError("NOT_FOUND", "Skill not found");
  const w = withPrerequisites(row) as any;
  const published = await prisma.skills.findMany({ where: { id: { in: w.prerequisites.map((x: any) => x.prerequisite_skill_id) }, is_published: true }, select: { id: true } });
  const ok = new Set(published.map((x) => x.id));
  sendResponse(res, { data: { ...w, prerequisites: w.prerequisites.filter((x: any) => ok.has(x.prerequisite_skill_id)) } });
});

// GET /curriculum/lessons?domainId&unit&skillId&page&limit
// No content in the list (it is large). is_locked tells the app which lessons need Premium.
const lessonsQuery = {
  query: paginationQuery.extend({ domainId: idParam.optional(), unit: z.string().max(10).refine(cleanText).optional(), skillId: idParam.optional() }),
};
curriculumRouter.get("/lessons", anyRole, validate(lessonsQuery), async (req, res) => {
  const q = getValid(req, lessonsQuery).query;
  const where = {
    is_published: true,
    ...(q.domainId ? { domain_id: q.domainId } : {}),
    ...(q.unit ? { unit: q.unit } : {}),
    ...(q.skillId ? { lesson_skill: { some: { skill_id: q.skillId } } } : {}),
  };
  const [total, rows, unlocked] = await Promise.all([
    prisma.lesson.count({ where }),
    prisma.lesson.findMany({ where, select: lessonSelect, orderBy: [{ domain_id: "asc" }, { order_index: "asc" }, { id: "asc" }], ...toSkipTake(q) }),
    premiumUnlocked(req.user!),
  ]);
  const publishedSkillIds = new Set((await prisma.skills.findMany({ where: { is_published: true }, select: { id: true } })).map((x) => x.id));
  const data = rows.map((l) => { const t = toLesson(l) as any; return { ...t, skills: t.skills.filter((x: any) => publishedSkillIds.has(x.skill_id)), is_locked: l.is_premium && !unlocked }; });
  sendResponse(res, { data, meta: toPageMeta(q, total) });
});

// GET /curriculum/lessons/:lessonId  (adds content_json and media with full URLs)
const lessonParams = { params: z.object({ lessonId: idParam }) };
curriculumRouter.get("/lessons/:lessonId", anyRole, validate(lessonParams), async (req, res) => {
  const { lessonId } = getValid(req, lessonParams).params;
  const row = await prisma.lesson.findFirst({ where: { id: lessonId, is_published: true }, select: lessonDetailSelect });
  if (!row) throw createAppError("NOT_FOUND", "Lesson not found");
  if (row.is_premium && !(await premiumUnlocked(req.user!))) throw createAppError("PREMIUM_REQUIRED");
  const publishedSkillIds = new Set((await prisma.skills.findMany({ where: { is_published: true }, select: { id: true } })).map((x) => x.id));
  const t = toLesson(row) as any;
  sendResponse(res, { data: { ...t, skills: t.skills.filter((x: any) => publishedSkillIds.has(x.skill_id)), is_locked: false } });
});
