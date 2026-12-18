import { randomBytes, createHash } from "crypto";

export const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 أيام

export function generateRefreshToken(): string {
  return randomBytes(48).toString("base64url");
}

// SHA-256 hex = 64 حرف، نفس طول عمود token_hash
export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}