import { randomUUID } from "crypto";
import { Router } from "express";
import { z } from "zod";
import { calculateAge, isAgeAllowed } from "../lib/age";
import { createAppError } from "../lib/errors";
import { signAccessToken } from "../lib/jwt";
import { generateLinkCode, hashLinkCode } from "../lib/link-code";
import { sendLinkCode } from "../lib/link-code-sender";
import { hashPassword, isPasswordTooLong, verifyPassword } from "../lib/password";
import { prisma } from "../lib/prisma";
import { generateRefreshToken, hashRefreshToken, REFRESH_TTL_MS } from "../lib/refresh-token";
import { sendResponse } from "../lib/response";
import { getValid, validate } from "../middlewares/validate";
import { requireAuthAllowPending } from "../middlewares/authPending";
import { rateLimit } from "../lib/rate-limit";

export const authRouter = Router();

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const username = z.string().trim().toLowerCase().min(3).max(50);
const email = z.string().trim().toLowerCase().pipe(z.email().max(255));
const password = z
  .string()
  .min(8)
  .max(72)
  .refine((p) => !isPasswordTooLong(p), "Password must be at most 72 bytes");
const displayName = z.string().trim().min(1).max(100);
const language = z.enum(["ar", "en"]).default("ar");

const studentBody = z.strictObject({
  role: z.literal("student"),
  username,
  password,
  display_name: displayName,
  birth_date: z.iso.date(),
  parent_email: email,
  preferred_language: language,
});

const parentBody = z.strictObject({
  role: z.literal("parent"),
  username,
  email,
  password,
  display_name: displayName,
  phone: z.string().trim().max(30).optional(),
  preferred_language: language,
});

const registerSchemas = { body: z.discriminatedUnion("role", [studentBody, parentBody]) };

const userSelect = {
  id: true,
  username: true,
  email: true,
  role: true,
  account_status: true,
  preferred_language: true,
  activation_deadline: true,
  created_at: true,
} as const;

async function assertAvailable(name: string, mail?: string) {
  const byName = await prisma.users.findFirst({
    where: { username: { equals: name, mode: "insensitive" } },
    select: { id: true },
  });
  if (byName) throw createAppError("USERNAME_TAKEN");
  if (mail) {
    const byMail = await prisma.users.findFirst({
      where: { email: { equals: mail, mode: "insensitive" } },
      select: { id: true },
    });
    if (byMail) throw createAppError("EMAIL_TAKEN");
  }
}

function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: string }).code === "P2002";
}

// POST /auth/register  (student or parent)
authRouter.post("/register", validate(registerSchemas), async (req, res) => {
  const body = getValid(req, registerSchemas).body;
  const now = Date.now();

  const refreshToken = generateRefreshToken();
  const refreshData = {
    token_hash: hashRefreshToken(refreshToken),
    family_id: randomUUID(),
    expires_at: new Date(now + REFRESH_TTL_MS),
  };

  const passwordHash = await hashPassword(body.password);

  if (body.role === "student") {
    const age = calculateAge(body.birth_date);
    if (!isAgeAllowed(age)) throw createAppError("AGE_OUT_OF_RANGE");

    await assertAvailable(body.username);

    const deadline = new Date(now + 7 * DAY);
    const expiresAt = new Date(Math.min(now + 48 * HOUR, deadline.getTime()));
    const code = generateLinkCode();

    let user;
    try {
      user = await prisma.users.create({
        data: {
          username: body.username,
          password_hash: passwordHash,
          role: "student",
          account_status: "pending_parent_link",
          preferred_language: body.preferred_language,
          activation_deadline: deadline,
          refresh_token: { create: refreshData },
          student_profile: {
            create: {
              display_name: body.display_name,
              birth_date: new Date(`${body.birth_date}T00:00:00Z`),
              parent_link_code: {
                create: {
                  parent_email: body.parent_email,
                  code_hash: hashLinkCode(code),
                  expires_at: expiresAt,
                },
              },
            },
          },
        },
        select: userSelect,
      });
    } catch (e) {
      if (isUniqueViolation(e)) await assertAvailable(body.username);
      throw e;
    }

    await sendLinkCode(body.parent_email, code); // الكود مش بيرجع للطالب أبداً

    const accessToken = signAccessToken({ sub: String(user.id), role: "student", scope: "link_only" });
    return sendResponse(res, { status: 201, data: { accessToken, refreshToken, scope: "link_only", user } });
  }

  // parent
  await assertAvailable(body.username, body.email);

  let user;
  try {
    user = await prisma.users.create({
      data: {
        username: body.username,
        email: body.email,
        password_hash: passwordHash,
        role: "parent",
        account_status: "active",
        preferred_language: body.preferred_language,
        refresh_token: { create: refreshData },
        parent_profile: { create: { display_name: body.display_name, phone: body.phone } },
      },
      select: userSelect,
    });
  } catch (e) {
    if (isUniqueViolation(e)) await assertAvailable(body.username, body.email);
    throw e;
  }

  const accessToken = signAccessToken({ sub: String(user.id), role: "parent", scope: "full" });
  return sendResponse(res, { status: 201, data: { accessToken, refreshToken, scope: "full", user } });
});
const loginSchemas = {
  body: z.strictObject({
    identifier: z.string().trim().toLowerCase().min(1).max(255),
    password: z.string().min(1).max(72),
  }),
};

// بنحسب hash وهمي مرة واحدة، عشان وقت الرد يفضل متقارب لو اليوزر مش موجود
const dummyHash = hashPassword("dummy-password-for-timing");

// POST /auth/login
authRouter.post("/login", validate(loginSchemas), async (req, res) => {
  const { identifier, password } = getValid(req, loginSchemas).body;
  // 10 محاولات كل ربع ساعة لنفس اليوزر من نفس الجهاز
  await rateLimit(`login:${req.ip}:${identifier}`, 10, 900);
  // الطالب بيدخل بـ username بس. ولي الأمر والأدمن بـ username أو email
  const user = await prisma.users.findFirst({
    where: identifier.includes("@")
      ? { email: { equals: identifier, mode: "insensitive" }, role: { not: "student" } }
      : { username: { equals: identifier, mode: "insensitive" } },
    select: { ...userSelect, password_hash: true },
  });

  const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash));
  if (!user || !ok) throw createAppError("INVALID_CREDENTIALS");
  if (user.account_status === "suspended") throw createAppError("ACCOUNT_SUSPENDED");

  const scope = user.account_status === "pending_parent_link" ? "link_only" : "full";

  const refreshToken = generateRefreshToken();
  await prisma.refresh_token.create({
    data: {
      user_id: user.id,
      token_hash: hashRefreshToken(refreshToken),
      family_id: randomUUID(),
      expires_at: new Date(Date.now() + REFRESH_TTL_MS),
    },
  });

  const accessToken = signAccessToken({ sub: String(user.id), role: user.role, scope });
  const { password_hash: _omit, ...safeUser } = user;
  return sendResponse(res, { data: { accessToken, refreshToken, scope, user: safeUser } });
});
const refreshSchemas = {
  body: z.strictObject({ refreshToken: z.string().min(1).max(512) }),
};

async function revokeFamily(familyId: string) {
  await prisma.refresh_token.updateMany({
    where: { family_id: familyId, revoked_at: null },
    data: { revoked_at: new Date() },
  });
}

// POST /auth/refresh  (rotation + كشف إعادة الاستخدام)
authRouter.post("/refresh", validate(refreshSchemas), async (req, res) => {
  const { refreshToken } = getValid(req, refreshSchemas).body;

  const old = await prisma.refresh_token.findUnique({
    where: { token_hash: hashRefreshToken(refreshToken) },
  });
  if (!old) throw createAppError("UNAUTHORIZED", "Invalid refresh token");

  // توكن اتلغى قبل كده وجه تاني = إعادة استخدام، فنلغي العيلة كلها
  if (old.revoked_at) {
    await revokeFamily(old.family_id);
    throw createAppError("UNAUTHORIZED", "Invalid refresh token");
  }
  if (old.expires_at.getTime() <= Date.now()) {
    throw createAppError("UNAUTHORIZED", "Refresh token expired");
  }

  const user = await prisma.users.findUnique({ where: { id: old.user_id }, select: userSelect });
  if (!user) throw createAppError("UNAUTHORIZED", "Invalid refresh token");
  if (user.account_status === "suspended") throw createAppError("ACCOUNT_SUSPENDED");

  const newRefreshToken = generateRefreshToken();
  const rotated = await prisma.$transaction(async (tx) => {
    // لو طلبين جم في نفس اللحظة بنفس التوكن، واحد بس ينجح
    const claimed = await tx.refresh_token.updateMany({
      where: { id: old.id, revoked_at: null },
      data: { revoked_at: new Date() },
    });
    if (claimed.count !== 1) return false;

    const created = await tx.refresh_token.create({
      data: {
        user_id: user.id,
        token_hash: hashRefreshToken(newRefreshToken),
        family_id: old.family_id,
        expires_at: new Date(Date.now() + REFRESH_TTL_MS),
      },
      select: { id: true },
    });
    await tx.refresh_token.update({ where: { id: old.id }, data: { replaced_by: created.id } });
    return true;
  });

  if (!rotated) {
    await revokeFamily(old.family_id);
    throw createAppError("UNAUTHORIZED", "Invalid refresh token");
  }

  const scope = user.account_status === "pending_parent_link" ? "link_only" : "full";
  const accessToken = signAccessToken({ sub: String(user.id), role: user.role, scope });
  return sendResponse(res, { data: { accessToken, refreshToken: newRefreshToken, scope, user } });
});
// POST /auth/logout  (مسموح للطالب المعلّق)
authRouter.post("/logout", requireAuthAllowPending, validate(refreshSchemas), async (req, res) => {
  const { refreshToken } = getValid(req, refreshSchemas).body;

  const token = await prisma.refresh_token.findUnique({
    where: { token_hash: hashRefreshToken(refreshToken) },
    select: { user_id: true, family_id: true },
  });

  // لو التوكن مش موجود أو مش بتاع المستخدم ده، بنرد 200 برضه عشان منكشفش حاجة
  if (token && token.user_id === req.user!.id) {
    await revokeFamily(token.family_id);
  }
  return sendResponse(res);
});

// GET /auth/me  (مسموح للطالب المعلّق)
authRouter.get("/me", requireAuthAllowPending, async (req, res) => {
  const user = await prisma.users.findUnique({ where: { id: req.user!.id }, select: userSelect });
  if (!user) throw createAppError("UNAUTHORIZED");
  return sendResponse(res, { data: user });
});

// PATCH /auth/me/language  (مسموح للطالب المعلّق)
const languageSchemas = {
  body: z.strictObject({ preferred_language: z.enum(["ar", "en"]) }),
};

authRouter.patch("/me/language", requireAuthAllowPending, validate(languageSchemas), async (req, res) => {
  const { preferred_language } = getValid(req, languageSchemas).body;
  const user = await prisma.users.update({
    where: { id: req.user!.id },
    data: { preferred_language },
    select: userSelect,
  });
  return sendResponse(res, { data: user });
});