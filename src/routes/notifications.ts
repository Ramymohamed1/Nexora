import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "../../generated/prisma/client";
import { createAppError } from "../lib/errors";
import { paginationQuery, toPageMeta, toSkipTake } from "../lib/pagination";
import { prisma } from "../lib/prisma";
import { sendResponse } from "../lib/response";
import { idParam } from "../lib/schema";
import { requireAuth } from "../middlewares/auth";
import { getValid, validate } from "../middlewares/validate";

export const notificationsRouter = Router();

const select = {
  id: true, student_id: true, type: true, title_en: true, title_ar: true, body_en: true, body_ar: true,
  data: true, read_at: true, created_at: true,
} as const;
const out = (n: { id: bigint } & Record<string, unknown>) => ({ ...n, id: Number(n.id) });

// GET /notifications?studentId=&unread=true&page=&limit=   (newest first; meta.unread = unread count)
const listSchema = {
  query: paginationQuery.extend({
    studentId: idParam.optional(),
    unread: z.enum(["true", "false"]).optional().transform((v) => v === "true"),
  }),
};
notificationsRouter.get("/", requireAuth("parent"), validate(listSchema), async (req, res) => {
  const q = getValid(req, listSchema).query;
  const where: Prisma.notificationWhereInput = {
    user_id: req.user!.id,
    ...(q.studentId ? { student_id: q.studentId } : {}),
    ...(q.unread ? { read_at: null } : {}),
  };
  const [rows, total, unread] = await Promise.all([
    prisma.notification.findMany({ where, select, orderBy: [{ created_at: "desc" }, { id: "desc" }], ...toSkipTake(q) }),
    prisma.notification.count({ where }),
    prisma.notification.count({ where: { user_id: req.user!.id, read_at: null } }),
  ]);
  sendResponse(res, { data: rows.map(out), meta: { ...toPageMeta(q, total), unread } });
});

// POST /notifications/read-all  { student_id? }
const readAllSchema = { body: z.object({ student_id: idParam.optional() }).default({}) };
notificationsRouter.post("/read-all", requireAuth("parent"), validate(readAllSchema), async (req, res) => {
  const { student_id } = getValid(req, readAllSchema).body;
  const r = await prisma.notification.updateMany({
    where: { user_id: req.user!.id, read_at: null, ...(student_id ? { student_id } : {}) },
    data: { read_at: new Date() },
  });
  sendResponse(res, { data: { marked: r.count } });
});

// POST /notifications/:notificationId/read
const oneSchema = { params: z.object({ notificationId: z.coerce.bigint().positive() }) };
notificationsRouter.post("/:notificationId/read", requireAuth("parent"), validate(oneSchema), async (req, res) => {
  const { notificationId } = getValid(req, oneSchema).params;
  const n = await prisma.notification.findFirst({ where: { id: notificationId, user_id: req.user!.id }, select: { id: true, read_at: true } });
  if (!n) throw createAppError("NOT_FOUND", "Notification not found"); // someone else's looks the same as missing
  const row = await prisma.notification.update({
    where: { id: n.id }, data: { read_at: n.read_at ?? new Date() }, select,
  });
  sendResponse(res, { data: out(row) });
});
