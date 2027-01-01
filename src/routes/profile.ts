import { Router } from "express";
import { z } from "zod";
import { audit } from "../lib/audit";
import { createAppError } from "../lib/errors";
import { hashPassword, isPasswordTooLong } from "../lib/password";
import { prisma } from "../lib/prisma";
import { sendResponse } from "../lib/response";
import { requireAuth } from "../middlewares/auth";
import { getValid, validate } from "../middlewares/validate";

export const profileRouter = Router();

const displayName = z.string().trim().min(1).max(100);

// ---------- Student profile ----------
const studentSelect = {
  id: true,
  user_id: true,
  display_name: true,
  birth_date: true,
  grade_band: true,
  learning_mode: true,
  diagnostic_completed: true,
  onboarding_completed: true,
  xp_points: true,
  streak_days: true,
  daily_goal_minutes: true,
} as const;

// birth_date بيرجع YYYY-MM-DD
const toDateOnly = <T extends { birth_date: Date }>(p: T) => ({
  ...p,
  birth_date: p.birth_date.toISOString().slice(0, 10),
});

profileRouter.get("/student/profile", requireAuth("student"), async (req, res) => {
  const profile = await prisma.student_profile.findUnique({
    where: { user_id: req.user!.id },
    select: studentSelect,
  });
  if (!profile) throw createAppError("NOT_FOUND");
  sendResponse(res, { data: toDateOnly(profile) });
});

const studentPatch = {
  body: z.strictObject({
    display_name: displayName.optional(),
    learning_mode: z.enum(["self_directed", "personalized"]).optional(),
    onboarding_completed: z.boolean().optional(),
    daily_goal_minutes: z.number().int().min(1).max(1440).optional(),
  }),
};
profileRouter.patch("/student/profile", requireAuth("student"), validate(studentPatch), async (req, res) => {
  const body = getValid(req, studentPatch).body;
  const profile = await prisma.student_profile.update({
    where: { user_id: req.user!.id },
    data: body,
    select: studentSelect,
  });
  sendResponse(res, { data: toDateOnly(profile) });
});

// ---------- Parent profile ----------
const parentSelect = { id: true, user_id: true, display_name: true, phone: true } as const;

profileRouter.get("/parent/profile", requireAuth("parent"), async (req, res) => {
  const profile = await prisma.parent_profile.findUnique({
    where: { user_id: req.user!.id },
    select: parentSelect,
  });
  if (!profile) throw createAppError("NOT_FOUND");
  sendResponse(res, { data: profile });
});

const parentPatch = {
  body: z.strictObject({
    display_name: displayName.optional(),
    phone: z.string().trim().max(30).nullable().optional(),
  }),
};
profileRouter.patch("/parent/profile", requireAuth("parent"), validate(parentPatch), async (req, res) => {
  const body = getValid(req, parentPatch).body;
  const profile = await prisma.parent_profile.update({
    where: { user_id: req.user!.id },
    data: body,
    select: parentSelect,
  });
  sendResponse(res, { data: profile });
});

// ---------- Parent resets the child's password ----------
const resetChild = {
  params: z.strictObject({ studentId: z.coerce.number().int().min(1).max(2147483647) }),
  body: z.strictObject({
    new_password: z
      .string()
      .min(8)
      .max(72)
      .refine((p) => !isPasswordTooLong(p), "Password must be at most 72 bytes"),
  }),
};
profileRouter.post(
  "/parent/students/:studentId/reset-password",
  requireAuth("parent"),
  validate(resetChild),
  async (req, res) => {
    const { params, body } = getValid(req, resetChild);

    // لازم يكون فيه ربط active بين ولي الأمر ده والطالب ده
    const link = await prisma.parent_student_link.findFirst({
      where: { student_id: params.studentId, status: "active", parent_profile: { user_id: req.user!.id } },
      select: { student_profile: { select: { user_id: true } } },
    });
    if (!link) throw createAppError("NOT_LINKED");

    const userId = link.student_profile.user_id;
    const passwordHash = await hashPassword(body.new_password);
    const now = new Date();

    await prisma.$transaction(async (tx) => {
      await tx.users.update({ where: { id: userId }, data: { password_hash: passwordHash } });
      // قفل كل الـ sessions وأي كود استرجاع لسه مفتوح
      await tx.refresh_token.updateMany({ where: { user_id: userId, revoked_at: null }, data: { revoked_at: now } });
      await tx.password_reset_token.updateMany({ where: { user_id: userId, used_at: null }, data: { used_at: now } });
      await audit(tx, req, "parent.reset_child_password", { type: "user", id: userId });
    });

    sendResponse(res);
  },
);