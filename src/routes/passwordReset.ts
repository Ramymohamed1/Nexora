import { Router } from "express";
import { z } from "zod";
import { audit } from "../lib/audit";
import { createAppError } from "../lib/errors";
import { generateLinkCode, hashLinkCode } from "../lib/link-code";
import { hashPassword, isPasswordTooLong } from "../lib/password";
import { prisma } from "../lib/prisma";
import { sendResetCode } from "../lib/reset-code-sender";
import { sendResponse } from "../lib/response";
import { getValid, validate } from "../middlewares/validate";

export const passwordResetRouter = Router();

const MINUTE = 60 * 1000;
const CODE_TTL_MS = 60 * MINUTE; // الكود صالح ساعة
const MAX_ATTEMPTS = 5;
const REQUESTS_PER_HOUR = 5;

// حد مؤقت في الذاكرة لكل username (موجود أو لأ، عشان مانكشفش مين موجود). الحد الحقيقي في AUTH-B.
const requestLog = new Map<string, number[]>();
function tooManyRequests(key: string): boolean {
  const now = Date.now();
  if (requestLog.size > 10000) requestLog.clear();
  const recent = (requestLog.get(key) ?? []).filter((t) => now - t < 60 * MINUTE);
  if (recent.length >= REQUESTS_PER_HOUR) {
    requestLog.set(key, recent);
    return true;
  }
  recent.push(now);
  requestLog.set(key, recent);
  return false;
}
// عداد محاولات لكل username، موجود أو لأ
const failures = new Map<string, number>();
const username = z.string().trim().toLowerCase().min(1).max(50);
const code = z.string().trim().min(1).max(32);

// الكود بيروح لإيميل مين؟
async function resetDestination(user: { id: number; role: string; email: string | null }): Promise<string | null> {
  if (user.role !== "student") return user.email?.toLowerCase() ?? null;

  // الطالب: إيميل ولي الأمر المربوط
  const link = await prisma.parent_student_link.findFirst({
    where: { status: "active", student_profile: { user_id: user.id } },
    orderBy: { confirmed_at: "desc" },
    select: { parent_profile: { select: { users: { select: { email: true } } } } },
  });
  if (link?.parent_profile.users.email) return link.parent_profile.users.email.toLowerCase();

  // لسه معلّق: parent_email بتاع آخر كود ربط مفتوح
  const open = await prisma.parent_link_code.findFirst({
    where: { used_at: null, replaced_at: null, student_profile: { user_id: user.id } },
    orderBy: { created_at: "desc" },
    select: { parent_email: true },
  });
  return open?.parent_email ?? null;
}

// بيتأكد من الكود (من غير ما يستهلكه). نفس الرد لو الـ username غلط أو الكود غلط.
async function checkCode(name: string, plainCode: string) { 
     const tries = failures.get(name) ?? 0;
  if (tries >= MAX_ATTEMPTS) throw createAppError("CODE_ATTEMPTS_EXCEEDED");
  if (failures.size > 10000) failures.clear();
  failures.set(name, tries + 1); // بنحسب المحاولة قبل أي await
 
  const user = await prisma.users.findFirst({
    where: { username: { equals: name, mode: "insensitive" } },
    select: { id: true },
  });
  if (!user) throw createAppError("CODE_INVALID");

  const token = await prisma.password_reset_token.findFirst({
    where: { user_id: user.id, used_at: null },
    orderBy: { created_at: "desc" },
  });
  if (!token) throw createAppError("CODE_INVALID");
  if (token.attempts_count >= MAX_ATTEMPTS) throw createAppError("CODE_ATTEMPTS_EXCEEDED");

  if (token.code_hash !== hashLinkCode(plainCode)) {
    await prisma.password_reset_token.update({
      where: { id: token.id },
      data: { attempts_count: { increment: 1 } },
    });
    throw createAppError("CODE_INVALID");
  }
    failures.set(name, (failures.get(name) ?? 1) - 1); // الكود صح، مانحسبهاش
  if (token.expires_at.getTime() <= Date.now()) throw createAppError("CODE_EXPIRED");
  return { userId: user.id, tokenId: token.id };
}

// POST /auth/password-reset/request  (الخطوة 1)
const requestSchemas = { body: z.strictObject({ username }) };
passwordResetRouter.post("/password-reset/request", validate(requestSchemas), async (req, res) => {
  const { username: name } = getValid(req, requestSchemas).body;
  if (tooManyRequests(name)) throw createAppError("RATE_LIMITED");
    failures.delete(name); // طلب كود جديد بيصفّر المحاولات

  const user = await prisma.users.findFirst({
    where: { username: { equals: name, mode: "insensitive" } },
    select: { id: true, role: true, email: true },
  });
  const target = user ? await resetDestination(user) : null;

  if (user && target) {
    const plain = generateLinkCode();
    await prisma.$transaction(async (tx) => {
      // أي كود قديم لسه مفتوح بيتلغي
      await tx.password_reset_token.updateMany({
        where: { user_id: user.id, used_at: null },
        data: { used_at: new Date() },
      });
      await tx.password_reset_token.create({
        data: {
          user_id: user.id,
          code_hash: hashLinkCode(plain),
          sent_to: target,
          expires_at: new Date(Date.now() + CODE_TTL_MS),
        },
      });
    });
    await sendResetCode(target, plain);
  }

  // دايماً 202 سواء اليوزر موجود ولا لأ
  sendResponse(res, { status: 202 });
});

// POST /auth/password-reset/verify  (الخطوة 2، مابيستهلكش الكود)
const verifySchemas = { body: z.strictObject({ username, code }) };
passwordResetRouter.post("/password-reset/verify", validate(verifySchemas), async (req, res) => {
  const body = getValid(req, verifySchemas).body;
  await checkCode(body.username, body.code);
  sendResponse(res, { data: { valid: true } });
});

// POST /auth/password-reset/confirm  (الخطوة 3)
const confirmSchemas = {
  body: z.strictObject({
    username,
    code,
    newPassword: z
      .string()
      .min(8)
      .max(72)
      .refine((p) => !isPasswordTooLong(p), "Password must be at most 72 bytes"),
  }),
};
passwordResetRouter.post("/password-reset/confirm", validate(confirmSchemas), async (req, res) => {
  const body = getValid(req, confirmSchemas).body;
  const { userId, tokenId } = await checkCode(body.username, body.code);
  const passwordHash = await hashPassword(body.newPassword);
  const now = new Date();

  await prisma.$transaction(async (tx) => {
    const claimed = await tx.password_reset_token.updateMany({
      where: { id: tokenId, used_at: null },
      data: { used_at: now },
    });
    if (claimed.count !== 1) throw createAppError("CODE_INVALID"); // حد استخدمه في نفس اللحظة
    await tx.users.update({ where: { id: userId }, data: { password_hash: passwordHash } });
    // كل الأجهزة تتسجل خروج
    await tx.refresh_token.updateMany({
      where: { user_id: userId, revoked_at: null },
      data: { revoked_at: now },
    });
    await audit(tx, req, "password_reset.confirm", { type: "user", id: userId });
  });

  sendResponse(res);
});