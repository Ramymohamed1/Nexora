import { Redis } from "ioredis";
import { env } from "../config/env";
import { createAppError } from "./errors";

const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 });
redis.on("error", (err) => console.warn("Redis error:", err.message));

// بيرمي RATE_LIMITED لو الـ key اتستخدم أكتر من limit في المدة
export async function rateLimit(key: string, limit: number, windowSeconds: number) {
  let count = 0;
  try {
    const result = await redis.multi().set(`rl:${key}`, 0, "EX", windowSeconds, "NX").incr(`rl:${key}`).exec();
    count = Number(result?.[1]?.[1] ?? 0);
  } catch {
    return; // لو Redis واقع، مانوقفش السيرفر
  }
  if (count > limit) throw createAppError("RATE_LIMITED");
}