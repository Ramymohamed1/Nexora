import { Router } from "express";
import { z } from "zod";
import { premiumUnlocked } from "../lib/access";
import { publicPayload } from "../lib/activityPayload";
import { QuestionSet } from "../lib/enums";
import { createAppError } from "../lib/errors";
import { paginationQuery, toPageMeta, toSkipTake } from "../lib/pagination";
import { prisma } from "../lib/prisma";
import { sendResponse } from "../lib/response";
import { idParam } from "../lib/schema";
import { activitySelect } from "../lib/serialize";
import { requireAuth } from "../middlewares/auth";
import { getValid, validate } from "../middlewares/validate";

export const activitiesRouter = Router();
const student = requireAuth("student");

const toStudentActivity = <T extends { payload_json: unknown }>(a: T) => ({ ...a, payload_json: publicPayload(a.payload_json) });

// GET /activities?lessonId&skillId&questionSet&page&limit
// Activities of Premium lessons are left out for students without an active plan.
const listQuery = {
  query: paginationQuery.extend({ lessonId: idParam.optional(), skillId: idParam.optional(), questionSet: QuestionSet.optional() }),
};
activitiesRouter.get("/", student, validate(listQuery), async (req, res) => {
  const q = getValid(req, listQuery).query;
  const unlocked = await premiumUnlocked(req.user!);
  if (q.lessonId && !unlocked) {
    const lesson = await prisma.lesson.findUnique({ where: { id: q.lessonId }, select: { is_premium: true } });
    if (lesson?.is_premium) throw createAppError("PREMIUM_REQUIRED");
  }
  const where = {
    is_published: true,
    skills: { is_published: true },
    // A published activity inside an unpublished lesson is not student-visible.
    AND: [{ OR: [{ lesson_id: null }, { lesson: { is_published: true } }] }],
    ...(q.lessonId ? { lesson_id: q.lessonId } : {}),
    ...(q.skillId ? { skill_id: q.skillId } : {}),
    ...(q.questionSet ? { question_set: q.questionSet } : {}),
    ...(unlocked ? {} : { OR: [{ lesson_id: null }, { lesson: { is_premium: false } }] }),
  };
  const [total, rows] = await Promise.all([
    prisma.activities.count({ where }),
    prisma.activities.findMany({ where, select: activitySelect, orderBy: [{ lesson_id: "asc" }, { id: "asc" }], ...toSkipTake(q) }),
  ]);
  sendResponse(res, { data: rows.map(toStudentActivity), meta: toPageMeta(q, total) });
});

// GET /activities/:activityId
const params = { params: z.object({ activityId: idParam }) };
activitiesRouter.get("/:activityId", student, validate(params), async (req, res) => {
  const { activityId } = getValid(req, params).params;
  const row = await prisma.activities.findFirst({
    where: { id: activityId, is_published: true, skills: { is_published: true }, OR: [{ lesson_id: null }, { lesson: { is_published: true } }] },
    select: { ...activitySelect, lesson: { select: { is_premium: true } } },
  });
  if (!row) throw createAppError("NOT_FOUND", "Activity not found");
  const { lesson, ...activity } = row;
  if (lesson?.is_premium && !(await premiumUnlocked(req.user!))) throw createAppError("PREMIUM_REQUIRED");
  sendResponse(res, { data: toStudentActivity(activity) });
});
