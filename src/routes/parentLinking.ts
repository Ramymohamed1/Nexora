import { Router } from "express";
import type { Request } from "express";
import { z } from "zod";
import { audit } from "../lib/audit";
import { createAppError } from "../lib/errors";
import { generateLinkCode, hashLinkCode } from "../lib/link-code";
import { sendLinkCode } from "../lib/link-code-sender";
import { prisma } from "../lib/prisma";
import { sendResponse } from "../lib/response";
import { idParam } from "../lib/schema";
import { requireAuth } from "../middlewares/auth";
import { requireAuthAllowPending } from "../middlewares/authPending";
import { getValid, validate } from "../middlewares/validate";

export const parentLinkingRouter = Router();

const HOUR = 60 * 60 * 1000;
const CODE_TTL_MS = 48 * HOUR;
// حد مؤقت: 5 أكواد لكل طالب في الساعة (لحد ما نعمل rate limiting حقيقي في AUTH-B)
const RESEND_LIMIT = 5;
const MAX_ATTEMPTS = 5;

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
 // الطالب اللي اتربط قبل كده (واتفك ربطه) مالوش مهلة تفعيل
const everLinked =
  (await prisma.parent_student_link.count({
    where: { student_id: student.id, confirmed_at: { not: null } },
  })) > 0;
if (student.pending && student.deadline && !everLinked) expiresAt = Math.min(expiresAt, student.deadline.getTime());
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

const approveSchemas = {
  body: z.strictObject({ code: z.string().trim().min(1).max(32) }),
};

// POST /parent/link-codes/approve  (ولي الأمر)
parentLinkingRouter.post("/parent/link-codes/approve", requireAuth("parent"), validate(approveSchemas), async (req, res) => {
  const { code } = getValid(req, approveSchemas).body;
  const now = new Date();

  const parent = await prisma.parent_profile.findUnique({
    where: { user_id: req.user!.id },
    select: { id: true, users: { select: { email: true } } },
  });
  const parentEmail = parent?.users.email?.toLowerCase();
  if (!parent || !parentEmail) throw createAppError("FORBIDDEN", "This account has no parent profile");

  const found = await prisma.parent_link_code.findFirst({
    where: { code_hash: hashLinkCode(code), used_at: null, replaced_at: null },
  });

  if (!found) {
    // كود غلط: بنحسبها محاولة على الأكواد المفتوحة المبعوتة لإيميل ولي الأمر ده
    const mine = await prisma.parent_link_code.findMany({
      where: { parent_email: parentEmail, used_at: null, replaced_at: null, expires_at: { gt: now } },
      select: { id: true, attempts_count: true },
    });
    if (mine.length > 0 && mine.every((c) => c.attempts_count >= MAX_ATTEMPTS)) {
      throw createAppError("CODE_ATTEMPTS_EXCEEDED");
    }
    if (mine.length > 0) {
      await prisma.parent_link_code.updateMany({
        where: { id: { in: mine.map((c) => c.id) } },
        data: { attempts_count: { increment: 1 } },
      });
    }
    throw createAppError("CODE_INVALID");
  }

  if (found.parent_email !== parentEmail) throw createAppError("FORBIDDEN", "Parent email does not match the code");
  if (found.attempts_count >= MAX_ATTEMPTS) throw createAppError("CODE_ATTEMPTS_EXCEEDED");
  if (found.expires_at <= now) throw createAppError("CODE_EXPIRED");
  if (found.approved_at) throw createAppError("LINK_ALREADY_EXISTS");

  const live = await prisma.parent_student_link.findMany({
    where: { student_id: found.student_id, status: { in: ["pending", "active"] } },
    select: { parent_id: true },
  });
  if (live.some((l) => l.parent_id === parent.id)) throw createAppError("LINK_ALREADY_EXISTS");
  if (live.length >= 2) throw createAppError("PARENT_LIMIT_REACHED");

  try {
    const link = await prisma.$transaction(async (tx) => {
      await tx.parent_link_code.update({
        where: { id: found.id },
        data: { approved_at: now, parent_id: parent.id },
      });
      const created = await tx.parent_student_link.create({
        data: {
          parent_id: parent.id,
          student_id: found.student_id,
          link_code_id: found.id,
          status: "pending",
          expires_at: found.expires_at,
        },
        select: linkSelect,
      });
      await audit(tx, req, "parent_link.approve", { type: "parent_student_link", id: created.id }, {
        student_id: created.student_id,
        parent_id: created.parent_id,
      });
      return created;
    });
    sendResponse(res, { data: link });
  } catch (e) {
    const err = e as { code?: string; message?: string };
    if (err.code === "P2002") throw createAppError("LINK_ALREADY_EXISTS");
    if (String(err.message).includes("more than 2 linked parents")) throw createAppError("PARENT_LIMIT_REACHED");
    throw e;
  }
});

const confirmSchemas = {
  body: z.strictObject({ code: z.string().trim().min(1).max(32), confirm: z.boolean() }),
};

// POST /student/link-codes/confirm  (الطالب، مسموح وهو معلّق)
parentLinkingRouter.post("/student/link-codes/confirm", requireAuthAllowPending, validate(confirmSchemas), async (req, res) => {
  const { code, confirm } = getValid(req, confirmSchemas).body;
  const student = await currentStudent(req);
  const now = new Date();

  const found = await prisma.parent_link_code.findFirst({
    where: { student_id: student.id, code_hash: hashLinkCode(code), used_at: null, replaced_at: null },
  });

  if (!found) {
    // كود غلط: بنحسبها محاولة على الأكواد المفتوحة للطالب ده
    const open = await prisma.parent_link_code.findMany({
      where: { student_id: student.id, used_at: null, replaced_at: null, expires_at: { gt: now } },
      select: { id: true, attempts_count: true },
    });
    if (open.length > 0 && open.every((c) => c.attempts_count >= MAX_ATTEMPTS)) {
      throw createAppError("CODE_ATTEMPTS_EXCEEDED");
    }
    if (open.length > 0) {
      await prisma.parent_link_code.updateMany({
        where: { id: { in: open.map((c) => c.id) } },
        data: { attempts_count: { increment: 1 } },
      });
    }
    throw createAppError("CODE_INVALID");
  }

  if (found.attempts_count >= MAX_ATTEMPTS) throw createAppError("CODE_ATTEMPTS_EXCEEDED");
  if (found.expires_at <= now) throw createAppError("CODE_EXPIRED");
  if (!found.approved_at) throw createAppError("PARENT_APPROVAL_PENDING");

  const link = await prisma.parent_student_link.findFirst({
    where: { link_code_id: found.id, status: "pending" },
    select: { id: true },
  });
  if (!link) throw createAppError("CODE_INVALID");

  // confirm=true بيفعّل الربط (والـ trigger في الداتابيز بيفعّل حساب الطالب)، و false بيرفضه
  const updated = await prisma.$transaction(async (tx) => {
    await tx.parent_link_code.update({ where: { id: found.id }, data: { used_at: now } });
    const result = await tx.parent_student_link.update({
      where: { id: link.id },
      data: confirm ? { status: "active", confirmed_at: now } : { status: "rejected" },
      select: linkSelect,
    });
    await audit(tx, req, confirm ? "parent_link.confirm" : "parent_link.reject", { type: "parent_student_link", id: result.id }, {
      student_id: result.student_id,
      parent_id: result.parent_id,
    });
    return result;
  });
  sendResponse(res, { data: updated });
});

const revokeSchemas = { params: z.object({ linkId: idParam }) };

// POST /links/:linkId/revoke  (طالب أو ولي أمر أو أدمن، مسموح والطالب معلّق)
parentLinkingRouter.post("/links/:linkId/revoke", requireAuthAllowPending, validate(revokeSchemas), async (req, res) => {
  const { linkId } = getValid(req, revokeSchemas).params;
  const role = req.user!.role;
  const userId = req.user!.id;

  const found = await prisma.parent_student_link.findUnique({
    where: { id: linkId },
    select: {
      ...linkSelect,
      parent_profile: { select: { user_id: true } },
      student_profile: { select: { user_id: true } },
    },
  });

  // لو الرابط مش بتاع المستخدم ده بنرد 404 عشان منكشفش إنه موجود
  const notFound = createAppError("NOT_FOUND");
  if (!found) throw notFound;
  const isMine =
    role === "admin" ||
    (role === "parent" && found.parent_profile.user_id === userId) ||
    (role === "student" && found.student_profile.user_id === userId);
  if (!isMine) throw notFound;

  const { parent_profile, student_profile, ...current } = found;

  // لو الرابط اتقفل قبل كده بنرجّعه زي ما هو (نفس النتيجة لو الطلب اتكرر)
  if (current.status !== "pending" && current.status !== "active") {
    return sendResponse(res, { data: current });
  }

  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    if (current.link_code_id) {
      await tx.parent_link_code.updateMany({
        where: { id: current.link_code_id, used_at: null },
        data: { used_at: now },
      });
    }
    // لما ولي الأمر يلغي، بنقفل جلسات الطالب
    if (role === "parent") {
      await tx.refresh_token.updateMany({
        where: { user_id: student_profile.user_id, revoked_at: null },
        data: { revoked_at: now },
      });
    }
    const result = await tx.parent_student_link.update({
      where: { id: linkId },
      data: { status: "revoked", revoked_at: now, revoked_by: role },
      select: linkSelect,
    });

    // لو ده كان آخر ربط فعّال، الطالب يرجع pending_parent_link (بيحتفظ بحسابه وتقدمه)
    const stillLinked = await tx.parent_student_link.count({
      where: { student_id: result.student_id, status: "active" },
    });
    let returnedToPending = false;
    if (stillLinked === 0) {
      const moved = await tx.users.updateMany({
        where: { id: student_profile.user_id, account_status: "active" },
        data: {
          account_status: "pending_parent_link",
          activation_deadline: new Date(now.getTime() + 7 * 24 * HOUR),
        },
      });
      returnedToPending = moved.count > 0;
    }

    await audit(tx, req, "parent_link.revoke", { type: "parent_student_link", id: result.id }, {
      student_id: result.student_id,
      parent_id: result.parent_id,
      revoked_by: role,
      student_returned_to_pending: returnedToPending,
    });
    return result;
  });

  sendResponse(res, { data: updated });
});