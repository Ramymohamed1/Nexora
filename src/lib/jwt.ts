import * as jwt from "jsonwebtoken";
import { env } from "../config/env";

export type TokenScope = "full" | "link_only";

export interface AccessClaims {
  sub: string;      // users.id
  role: string;     // student | parent | admin
  scope: TokenScope;
}

const ACCESS_TTL_SECONDS = 15 * 60;

export function signAccessToken(c: AccessClaims): string {
  return jwt.sign({ role: c.role, scope: c.scope }, env.JWT_ACCESS_SECRET, {
    algorithm: "HS256",
    subject: c.sub,
    expiresIn: ACCESS_TTL_SECONDS,
  });
}

// بترجّع null لو التوكن غلط أو منتهي، ومش بترمي error
export function verifyAccessToken(token: string): AccessClaims | null {
  try {
    const p = jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: ["HS256"] });
    if (typeof p === "string" || !p.sub) return null;
    const scope = p.scope === "link_only" ? "link_only" : p.scope === "full" ? "full" : null;
    if (!scope || typeof p.role !== "string") return null;
    return { sub: p.sub, role: p.role, scope };
  } catch {
    return null;
  }
}