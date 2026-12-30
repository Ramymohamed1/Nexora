import { Router } from "express";
import type { Request } from "express";
import { z } from "zod";
import { createAppError } from "../lib/errors";
import { generateLinkCode, hashLinkCode } from "../lib/link-code";
import { sendLinkCode } from "../lib/link-code-sender";
import { prisma } from "../lib/prisma";
import { sendResponse } from "../lib/response";
import { requireAuthAllowPending } from "../middlewares/authPending";
import { getValid, validate } from "../middlewares/validate";

export const parentLinkingRouter = Router();

const HOUR = 60 * 60 * 1000;
const CODE_TTL_MS = 48 * HOUR;
// حد مؤقت: 5 أكواد لكل طالب في الساعة (لحد ما نعمل rate limiting حقيقي في AUTH-B)
const RESEND_LIMIT = 5;

const linkSelect = {
  id: true, parent_id: true, student_id: true, link_code_id: true, status: true,
  created_at: true, expires_at: true, confirmed_at: true, revoked_at: true, revoked_by: true,
} as const;

// الطالب الحالي (الدور لازم student)
async function currentStudent(req: Request) {
  if (req.user!.role !== "student") throw createAppError("FORBIDDEN");
  const s = await prisma.student_profile.findUnique({
    where: { user_id: req.user!.id },
    select: { id: true, users: { select: { account_status: true, activation_deadline: true } } },
  });
  if (!s) throw createAppError("FORBIDDEN", "This account has no student profile");
  return {
    id: s.id,
    pending: s.users.account_status === "pending_parent_link",
    deadline: s.users.activation_deadline,
  };
}

// GET /student/links
parentLinkingRouter.get("/student/links", requireAuthAllowPending, async (req, res) => {
  const student = await currentStudent(req);
  const data = await prisma.parent_student_link.findMany({
    where: { student_id: student.id },
    select: linkSelect,
    orderBy: { created_at: "desc" },
  });
  sendResponse(res, { data });
});

// POST /student/link-codes/resend
const resendSchemas = {
  body: z
    .strictObject({ parent_email: z.string().trim().toLowerCase().pipe(z.email().max(255)).optional() })
    .default({}),
};

parentLinkingRouter.post("/student/link-codes/resend", requireAuthAllowPending, validate(resendSchemas), async (req, res) => {
  const { parent_email } = getValid(req, resendSchemas).body;
  const student = await currentStudent(req);
  const now = Date.now();

  // الأكواد المفتوحة (لسه ما اتستخدمتش ولا اتبدلت)
  const open = await prisma.parent_link_code.findMany({
    where: { student_id: student.id, used_at: null, replaced_at: null },
    orderBy: { created_at: "desc" },
    select: { parent_email: true },
  });

  const target = parent_email ?? open[0]?.parent_email;
  if (!target) {
    throw createAppError("VALIDATION_ERROR", "parent_email is required", {
      details: [{ field: "parent_email", message: "Required" }],
    });
  }

  const recent = await prisma.parent_link_code.count({
    where: { student_id: student.id, created_at: { gte: new Date(now - HOUR) } },
  });
  if (recent >= RESEND_LIMIT) throw createAppError("RATE_LIMITED");

  // حد أقصى ولي أمرين، ومنع تكرار نفس ولي الأمر
  const live = await prisma.parent_student_link.findMany({
    where: { student_id: student.id, status: { in: ["pending", "active"] } },
    select: { parent_profile: { select: { users: { select: { email: true } } } } },
  });
  if (live.some((l) => l.parent_profile.users.email?.toLowerCase() === target)) {
    throw createAppError("LINK_ALREADY_EXISTS");
  }
  if (live.length >= 2) throw createAppError("PARENT_LIMIT_REACHED");

  // الكود صالح 48 ساعة، ومش بعد activation_deadline (للطالب المعلّق بس)
  let expiresAt = now + CODE_TTL_MS;
  if (student.pending && student.deadline) expiresAt = Math.min(expiresAt, student.deadline.getTime());
  if (expiresAt <= now) throw createAppError("CODE_EXPIRED", "The activation period has ended");

  const code = generateLinkCode();
  const row = await prisma.$transaction(async (tx) => {
    // أي كود مفتوح بيتبدل بالجديد
    await tx.parent_link_code.updateMany({
      where: { student_id: student.id, used_at: null, replaced_at: null },
      data: { replaced_at: new Date() },
    });
    return tx.parent_link_code.create({
      data: {
        student_id: student.id,
        parent_email: target,
        code_hash: hashLinkCode(code),
        expires_at: new Date(expiresAt),
      },
      select: { parent_email: true, expires_at: true, created_at: true },
    });
  });

  await sendLinkCode(target, code); // الكود مش بيرجع للطالب
  sendResponse(res, { status: 201, data: row });
});