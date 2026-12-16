import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import { createAppError } from "../lib/errors";
import { prisma } from "../lib/prisma";

export type Role = "student" | "parent" | "admin";

/**
 * Checks the access token (HS256, JWT_ACCESS_SECRET, claims sub = users.id and role) and, when roles are
 * given, that the account holds one of them. The role is read from the database, not from the token, so a
 * changed role takes effect immediately.
 */
export function requireAuth(...roles: Role[]): RequestHandler {
  return async (req, _res, next) => {
    const header = req.header("authorization");
    if (!header?.startsWith("Bearer ")) return next(createAppError("UNAUTHORIZED"));

    const secret = process.env.JWT_ACCESS_SECRET;
    if (!secret) return next(createAppError("INTERNAL_ERROR", "JWT_ACCESS_SECRET is not configured"));

    let claims: jwt.JwtPayload;
    try {
      const decoded = jwt.verify(header.slice(7), secret, { algorithms: ["HS256"] });
      if (typeof decoded === "string") return next(createAppError("UNAUTHORIZED"));
      claims = decoded;
    } catch (err) {
      return next(createAppError("UNAUTHORIZED", undefined, { cause: err }));
    }

    const id = Number(claims.sub);
    if (!Number.isInteger(id) || id < 1) return next(createAppError("UNAUTHORIZED"));

    const user = await prisma.users.findUnique({ where: { id }, select: { id: true, role: true, account_status: true } });
    if (!user) return next(createAppError("UNAUTHORIZED"));
    if (user.account_status === "suspended") return next(createAppError("ACCOUNT_SUSPENDED"));

    const role = user.role as Role;
    if (roles.length > 0 && !roles.includes(role)) return next(createAppError("FORBIDDEN"));

    req.user = { id: user.id, role };
    next();
  };
}
