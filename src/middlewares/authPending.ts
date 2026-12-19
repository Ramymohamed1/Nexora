import type { RequestHandler } from "express";
import { createAppError } from "../lib/errors";
import { verifyAccessToken } from "../lib/jwt";
import { prisma } from "../lib/prisma";
import type { Role } from "./auth";

/**
 * زي requireAuth بس بيقبل توكن link_only والحساب pending_parent_link.
 * بنستخدمه بس على الـ endpoints اللي عليها x-allowed-while-pending في الـ contract.
 */
export const requireAuthAllowPending: RequestHandler = async (req, _res, next) => {
  const header = req.header("authorization");
  if (!header?.startsWith("Bearer ")) return next(createAppError("UNAUTHORIZED"));

  const claims = verifyAccessToken(header.slice(7));
  if (!claims) return next(createAppError("UNAUTHORIZED"));

  const id = Number(claims.sub);
  if (!Number.isInteger(id) || id < 1) return next(createAppError("UNAUTHORIZED"));

  const user = await prisma.users.findUnique({
    where: { id },
    select: { id: true, role: true, account_status: true },
  });
  if (!user) return next(createAppError("UNAUTHORIZED"));
  if (user.account_status === "suspended") return next(createAppError("ACCOUNT_SUSPENDED"));

  const scope = user.account_status === "pending_parent_link" ? "link_only" : "full";
  req.user = { id: user.id, role: user.role as Role, scope } as typeof req.user;
  next();
};