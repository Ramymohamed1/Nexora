import { Router } from "express";
import { z } from "zod";
import { audit } from "../../lib/audit";
import { AccountStatus, UserRole } from "../../lib/enums";
import { createAppError } from "../../lib/errors";
import { paginationQuery, toPageMeta, toSkipTake } from "../../lib/pagination";
import { prisma } from "../../lib/prisma";
import { sendResponse } from "../../lib/response";
import { getValid, validate } from "../../middlewares/validate";
import { idParams } from "./util";

export const adminUsersRouter = Router();

// Never select password_hash.
const userSelect = {
  id: true, username: true, email: true, role: true, account_status: true,
  preferred_language: true, activation_deadline: true, created_at: true,
} as const;

// GET /admin/users?role&accountStatus&page&limit
const listUsers = { query: paginationQuery.extend({ role: UserRole.optional(), accountStatus: AccountStatus.optional() }) };
adminUsersRouter.get("/users", validate(listUsers), async (req, res) => {
  const q = getValid(req, listUsers).query;
  const where = { ...(q.role ? { role: q.role } : {}), ...(q.accountStatus ? { account_status: q.accountStatus } : {}) };
  const [total, data] = await Promise.all([
    prisma.users.count({ where }),
    prisma.users.findMany({ where, select: userSelect, orderBy: { id: "asc" }, ...toSkipTake(q) }),
  ]);
  sendResponse(res, { data, meta: toPageMeta(q, total) });
});

// PATCH /admin/users/:userId  (role and/or account_status)
// Rules: an admin cannot change their own account; pending_parent_link is set only by sign-up;
// the role of a user with a student/parent profile cannot change; suspending logs the user out everywhere.
const updateUser = {
  ...idParams("userId"),
  body: z
    .object({ role: UserRole.optional(), account_status: AccountStatus.optional() })
    .refine((v) => v.role !== undefined || v.account_status !== undefined, { message: "Send role or account_status" }),
};
adminUsersRouter.patch("/users/:userId", validate(updateUser), async (req, res) => {
  const { params, body } = getValid(req, updateUser);
  if (params.userId === req.user!.id) {
    throw createAppError("VALIDATION_ERROR", "You cannot change your own role or status", {
      details: [{ field: "userId", message: "cannot be your own account" }],
    });
  }
  if (body.account_status === "pending_parent_link") {
    throw createAppError("VALIDATION_ERROR", undefined, {
      details: [{ field: "account_status", message: "pending_parent_link is set only by student sign-up" }],
    });
  }
  const user = await prisma.users.findUnique({
    where: { id: params.userId },
    select: { ...userSelect, student_profile: { select: { id: true } }, parent_profile: { select: { id: true } } },
  });
  if (!user) throw createAppError("NOT_FOUND", "User not found");
  if (body.role && body.role !== user.role && (user.student_profile || user.parent_profile)) {
    throw createAppError("VALIDATION_ERROR", undefined, {
      details: [{ field: "role", message: `this user has a ${user.role} profile, so the role cannot change` }],
    });
  }
  if (body.account_status === "active" && user.account_status === "pending_parent_link") {
    throw createAppError("VALIDATION_ERROR", undefined, {
      details: [{ field: "account_status", message: "a pending student becomes active when a parent links the account" }],
    });
  }

  const data = await prisma.$transaction(async (tx) => {
    const row = await tx.users.update({ where: { id: params.userId }, data: body, select: userSelect });
    if (body.account_status === "suspended" && user.account_status !== "suspended") {
      await tx.refresh_token.updateMany({ where: { user_id: params.userId, revoked_at: null }, data: { revoked_at: new Date() } });
    }
    await audit(tx, req, "user.update", { type: "user", id: params.userId }, {
      before: { role: user.role, account_status: user.account_status },
      after: body,
    });
    return row;
  });
  sendResponse(res, { data });
});
