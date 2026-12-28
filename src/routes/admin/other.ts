import { Router } from "express";
import { z } from "zod";
import { audit } from "../../lib/audit";
import { DeletionStatus } from "../../lib/enums";
import { createAppError } from "../../lib/errors";
import { paginationQuery, toPageMeta, toSkipTake } from "../../lib/pagination";
import { prisma } from "../../lib/prisma";
import { sendResponse } from "../../lib/response";
import { idParam } from "../../lib/schema";
import { getValid, validate } from "../../middlewares/validate";
import { cleanText, idParams, nullableText, patchOf, text } from "./util";

export const adminOtherRouter = Router();

/* ───────────────────────── Achievements ───────────────────────── */

const achievementBody = z.object({
  code: text(50),
  title_ar: text(200),
  title_en: text(200),
  description_ar: nullableText.optional(),
  description_en: nullableText.optional(),
  is_repeatable: z.boolean().optional(),
});
const achievementSelect = {
  id: true, code: true, title_ar: true, title_en: true, description_ar: true, description_en: true, is_repeatable: true,
} as const;

// POST /admin/achievements
const createAchievement = { body: achievementBody };
adminOtherRouter.post("/achievements", validate(createAchievement), async (req, res) => {
  const body = getValid(req, createAchievement).body;
  const data = await prisma.$transaction(async (tx) => {
    const row = await tx.achievement.create({ data: body, select: achievementSelect });
    await audit(tx, req, "achievement.create", { type: "achievement", id: row.id }, body);
    return row;
  });
  sendResponse(res, { status: 201, data });
});

// PATCH /admin/achievements/:achievementId
const updateAchievement = { ...idParams("achievementId"), body: patchOf(achievementBody) };
adminOtherRouter.patch("/achievements/:achievementId", validate(updateAchievement), async (req, res) => {
  const { params, body } = getValid(req, updateAchievement);
  const data = await prisma.$transaction(async (tx) => {
    const row = await tx.achievement.update({ where: { id: params.achievementId }, data: body, select: achievementSelect });
    await audit(tx, req, "achievement.update", { type: "achievement", id: row.id }, body);
    return row;
  });
  sendResponse(res, { data });
});

/* ───────────────────────── Reports ───────────────────────── */

// GET /admin/reports/summary
adminOtherRouter.get("/reports/summary", async (_req, res) => {
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
  const [
    usersByRole, usersByStatus, newUsers7d, activeSubs, subsByPlan,
    domains, skills, skillsPublished, lessons, lessonsPublished, lessonsPremium, activities, activitiesPublished,
    lessonsCompleted, attempts7d, activeStudents7d, pendingDeletion, openLinkCodes,
  ] = await Promise.all([
    prisma.users.groupBy({ by: ["role"], _count: { _all: true } }),
    prisma.users.groupBy({ by: ["account_status"], _count: { _all: true } }),
    prisma.users.count({ where: { created_at: { gte: weekAgo } } }),
    prisma.subscription.count({ where: { status: { in: ["active", "cancelled"] }, renews_at: { gt: now } } }),
    prisma.subscription.groupBy({ by: ["plan"], where: { status: { in: ["active", "cancelled"] }, renews_at: { gt: now } }, _count: { _all: true } }),
    prisma.domains.count(),
    prisma.skills.count(),
    prisma.skills.count({ where: { is_published: true } }),
    prisma.lesson.count(),
    prisma.lesson.count({ where: { is_published: true } }),
    prisma.lesson.count({ where: { is_premium: true } }),
    prisma.activities.count(),
    prisma.activities.count({ where: { is_published: true } }),
    prisma.lesson_progress.count({ where: { is_completed: true } }),
    prisma.attempts.count({ where: { created_at: { gte: weekAgo } } }),
    prisma.attempts.findMany({ where: { created_at: { gte: weekAgo } }, distinct: ["student_id"], select: { student_id: true } }),
    prisma.deletion_request.count({ where: { status: "pending" } }),
    prisma.parent_link_code.count({ where: { used_at: null, replaced_at: null, expires_at: { gt: now } } }),
  ]);
  const byKey = <T extends { _count: { _all: number } }>(rows: T[], key: keyof T) =>
    Object.fromEntries(rows.map((r) => [String(r[key]), r._count._all]));

  sendResponse(res, {
    data: {
      generated_at: now.toISOString(),
      users: { by_role: byKey(usersByRole, "role"), by_status: byKey(usersByStatus, "account_status"), new_last_7_days: newUsers7d },
      subscriptions: { active: activeSubs, by_plan: byKey(subsByPlan, "plan") },
      content: {
        domains,
        skills: { total: skills, published: skillsPublished },
        lessons: { total: lessons, published: lessonsPublished, premium: lessonsPremium },
        activities: { total: activities, published: activitiesPublished },
      },
      learning: { lessons_completed: lessonsCompleted, attempts_last_7_days: attempts7d, active_students_last_7_days: activeStudents7d.length },
      pending: { deletion_requests: pendingDeletion, open_parent_link_codes: openLinkCodes },
    },
  });
});

/* ───────────────────────── Audit logs ───────────────────────── */

// GET /admin/audit-logs?actorUserId&action&targetType&page&limit  (newest first)
const listAudit = {
  query: paginationQuery.extend({
    actorUserId: idParam.optional(),
    action: z.string().max(100).refine(cleanText).optional(),
    targetType: z.string().max(50).refine(cleanText).optional(),
  }),
};
adminOtherRouter.get("/audit-logs", validate(listAudit), async (req, res) => {
  const q = getValid(req, listAudit).query;
  const where = {
    ...(q.actorUserId ? { actor_user_id: q.actorUserId } : {}),
    ...(q.action ? { action: q.action } : {}),
    ...(q.targetType ? { target_type: q.targetType } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.audit_log.count({ where }),
    prisma.audit_log.findMany({ where, orderBy: { id: "desc" }, ...toSkipTake(q) }),
  ]);
  sendResponse(res, { data: rows.map((r) => ({ ...r, id: Number(r.id) })), meta: toPageMeta(q, total) });
});

/* ───────────────────────── Privacy: deletion requests ───────────────────────── */

const deletionSelect = { id: true, student_id: true, requested_by: true, status: true, requested_at: true, completed_at: true } as const;

// GET /admin/privacy/deletion-requests?status&page&limit
const listDeletion = { query: paginationQuery.extend({ status: DeletionStatus.optional() }) };
adminOtherRouter.get("/privacy/deletion-requests", validate(listDeletion), async (req, res) => {
  const q = getValid(req, listDeletion).query;
  const where = q.status ? { status: q.status } : {};
  const [total, data] = await Promise.all([
    prisma.deletion_request.count({ where }),
    prisma.deletion_request.findMany({ where, select: deletionSelect, orderBy: { requested_at: "desc" }, ...toSkipTake(q) }),
  ]);
  sendResponse(res, { data, meta: toPageMeta(q, total) });
});

const requestParams = idParams("requestId");

async function pendingRequest(requestId: number) {
  const row = await prisma.deletion_request.findUnique({ where: { id: requestId }, select: deletionSelect });
  if (!row) throw createAppError("NOT_FOUND", "Deletion request not found");
  if (row.status !== "pending") throw createAppError("VALIDATION_ERROR", "Request is not pending", { status: 409 });
  return row;
}

// POST /admin/privacy/deletion-requests/:requestId/approve
// Deletes the student's account and all learning data (the database cascades from users), then marks
// the request completed. The request row stays, with student_id set to null, as the record of the deletion.
adminOtherRouter.post("/privacy/deletion-requests/:requestId/approve", validate(requestParams), async (req, res) => {
  const { requestId } = getValid(req, requestParams).params;
  const request = await pendingRequest(requestId);
  const data = await prisma.$transaction(async (tx) => {
    const student = request.student_id
      ? await tx.student_profile.findUnique({ where: { id: request.student_id }, select: { user_id: true } })
      : null;
    if (student) await tx.users.delete({ where: { id: student.user_id } });
    const row = await tx.deletion_request.update({
      where: { id: requestId },
      data: { status: "completed", completed_at: new Date() },
      select: deletionSelect,
    });
    await audit(tx, req, "privacy.deletion.approve", { type: "deletion_request", id: requestId }, {
      student_profile_id: request.student_id,
      deleted_user_id: student?.user_id ?? null,
    });
    return row;
  });
  sendResponse(res, { data });
});

// POST /admin/privacy/deletion-requests/:requestId/reject
adminOtherRouter.post("/privacy/deletion-requests/:requestId/reject", validate(requestParams), async (req, res) => {
  const { requestId } = getValid(req, requestParams).params;
  await pendingRequest(requestId);
  const data = await prisma.$transaction(async (tx) => {
    const row = await tx.deletion_request.update({
      where: { id: requestId },
      data: { status: "rejected", completed_at: new Date() },
      select: deletionSelect,
    });
    await audit(tx, req, "privacy.deletion.reject", { type: "deletion_request", id: requestId });
    return row;
  });
  sendResponse(res, { data });
});
