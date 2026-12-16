import type { RequestHandler } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { createAppError } from "../lib/errors";
import { prisma } from "../lib/prisma";

export type Role = "student" | "parent" | "admin";

/**
 * Checks the access token (stateless JWT, HS256, JWT_ACCESS_SECRET).
 * Claims: sub = users.id, role, scope ("full" | "link_only"). The login endpoint must sign the same claims.
 *
 * no / bad token -> 401 UNAUTHORIZED · suspended -> 403 ACCOUNT_SUSPENDED
 * link_only token or pending account -> 403 PARENT_LINK_REQUIRED · wrong role -> 403 FORBIDDEN
 */
export function requireAuth(...roles: Role[]): RequestHandler {
  return async (req, _res, next) => {
    const header = req.header("authorization");
    if (!header?.startsWith("Bearer ")) return next(createAppError("UNAUTHORIZED"));

    let claims: jwt.JwtPayload;
    try {
      const decoded = jwt.verify(header.slice(7), env.JWT_ACCESS_SECRET, { algorithms: ["HS256"] });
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
    if (claims.scope === "link_only" || user.account_status === "pending_parent_link") {
      return next(createAppError("PARENT_LINK_REQUIRED"));
    }
    const role = user.role as Role;
    if (roles.length > 0 && !roles.includes(role)) return next(createAppError("FORBIDDEN"));

    req.user = { id: user.id, role, scope: "full" };
    next();
  };
}
