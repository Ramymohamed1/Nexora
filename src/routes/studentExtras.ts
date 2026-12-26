import { Router } from "express";
import { z } from "zod";
import { studentHasPremium } from "../lib/access";
import { certificateSerial } from "../lib/certificates";
import { createAppError } from "../lib/errors";
import { notifyParents } from "../lib/notify";
import { studentIdOf } from "../lib/parentAccess";
import { prisma } from "../lib/prisma";
import { sendResponse } from "../lib/response";
import { idParam } from "../lib/schema";
import { requireAuth } from "../middlewares/auth";
import { getValid, validate } from "../middlewares/validate";

export const studentExtrasRouter = Router();
const COOLDOWN_MS = 24 * 60 * 60 * 1000; // after a parent says "Not now", the child can ask again after a day

// POST /student/premium-requests  { lesson_id? } — the child taps "Ask my parent" on a locked lesson.
const createSchema = { body: z.object({ lesson_id: idParam.optional() }).default({}) };
studentExtrasRouter.post("/premium-requests", requireAuth("student"), validate(createSchema), async (req, res) => {
  const { lesson_id } = getValid(req, createSchema).body;
  const studentId = await studentIdOf(req.user!.id);
  if (await studentHasPremium(req.user!.id)) throw createAppError("SUBSCRIPTION_ALREADY_ACTIVE");

  const lesson = lesson_id
    ? await prisma.lesson.findFirst({ where: { id: lesson_id, is_published: true }, select: { id: true, unit: true, title_en: true, title_ar: true } })
    : null;
  if (lesson_id && !lesson) throw createAppError("NOT_FOUND", "Lesson not found");

  const select = { id: true, student_id: true, lesson_id: true, status: true, created_at: true, responded_at: true } as const;
  const pending = await prisma.premium_request.findFirst({ where: { student_id: studentId, status: "pending" }, select });
  if (pending) return sendResponse(res, { data: { ...pending, already_requested: true } }); // parents were already told

  const last = await prisma.premium_request.findFirst({
    where: { student_id: studentId, status: "dismissed" }, orderBy: { responded_at: "desc" }, select: { responded_at: true },
  });
  if (last?.responded_at && Date.now() - last.responded_at.getTime() < COOLDOWN_MS) {
    throw createAppError("RATE_LIMITED", "Your parent answered recently. You can ask again tomorrow.");
  }

  let row;
  try {
    row = await prisma.premium_request.create({ data: { student_id: studentId, lesson_id: lesson?.id }, select });
  } catch (err) {
    if ((err as { code?: string }).code !== "P2002") throw err; // two taps at once: the other one won
    const again = await prisma.premium_request.findFirst({ where: { student_id: studentId, status: "pending" }, select });
    return sendResponse(res, { data: { ...again, already_requested: true } });
  }
  const me = await prisma.student_profile.findUnique({ where: { id: studentId }, select: { display_name: true } });
  const name = me?.display_name ?? "";
  await notifyParents(studentId, "premium_request", {
    title_en: `${name} asked for Premium`,
    title_ar: `${name} طلب الاشتراك المميز`,
    body_en: lesson ? `Tried to open a Premium lesson in Unit ${lesson.unit}: ${lesson.title_en}.` : "Would like to unlock all lessons.",
    body_ar: lesson ? `حاول فتح درس مميز في الوحدة ${lesson.unit}: ${lesson.title_ar}.` : "يريد فتح كل الدروس.",
    data: { premium_request_id: row.id, lesson_id: lesson?.id ?? null },
  });
  sendResponse(res, { status: 201, data: { ...row, already_requested: false } });
});

// GET /student/certificates — the child's own certificates.
studentExtrasRouter.get("/certificates", requireAuth("student"), async (req, res) => {
  const studentId = await studentIdOf(req.user!.id);
  const rows = await prisma.certificate.findMany({ where: { student_id: studentId }, orderBy: { issued_at: "desc" } });
  sendResponse(res, { data: rows.map((c) => ({ ...c, serial: certificateSerial(c.id) })) });
});

/** GET /certificates/:certificateId — everything the certificate page needs (the child's own, or a linked child's). */
export const certificatesRouter = Router();
const certParams = { params: z.object({ certificateId: idParam }) };
certificatesRouter.get("/:certificateId", requireAuth("student", "parent"), validate(certParams), async (req, res) => {
  const { certificateId } = getValid(req, certParams).params;
  const c = await prisma.certificate.findUnique({
    where: { id: certificateId },
    include: { student_profile: { select: { id: true, user_id: true, display_name: true } }, domains: { select: { id: true, code: true, title_en: true, title_ar: true } } },
  });
  const notFound = createAppError("NOT_FOUND", "Certificate not found");
  if (!c) throw notFound;
  if (req.user!.role === "student" && c.student_profile.user_id !== req.user!.id) throw notFound;
  if (req.user!.role === "parent") {
    const link = await prisma.parent_student_link.findFirst({
      where: { student_id: c.student_id, status: "active", parent_profile: { user_id: req.user!.id } }, select: { id: true },
    });
    if (!link) throw notFound;
  }
  sendResponse(res, {
    data: {
      id: c.id, serial: certificateSerial(c.id), unit: c.unit, title_en: c.title_en, title_ar: c.title_ar, issued_at: c.issued_at,
      student: { id: c.student_profile.id, display_name: c.student_profile.display_name },
      domain: c.domains,
    },
  });
});
