import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  CORS_ORIGINS: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean)),
  DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().default("redis://localhost:6379"),
  // Access tokens (stateless JWT, HS256). Claims: sub = users.id, role, scope ('full' | 'link_only').
  JWT_ACCESS_SECRET: z.string().min(16),
  // Lesson pictures/videos: lesson_media.url is relative to MEDIA_BASE_URL. Local /media folder now, cloud bucket later.
  MEDIA_BASE_URL: z.url().default("http://localhost:3000/media"),
  MEDIA_DIR: z.string().default("media"),

  // Public address of this API (used in payment callback and test-checkout links).
  APP_BASE_URL: z.url().default("http://localhost:3000"),
  // Payments: "mock" = local test checkout page (no real money, development only); "paymob" = real Paymob.
  PAYMENT_PROVIDER: z.enum(["mock", "paymob"]).default("mock"),
  PAYMOB_BASE_URL: z.url().default("https://accept.paymob.com"),
  PAYMOB_SECRET_KEY: z.string().optional(),
  PAYMOB_PUBLIC_KEY: z.string().optional(),
  PAYMOB_INTEGRATION_IDS: z
    .string()
    .default("")
    .transform((v) => v.split(",").map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0)),
  // HMAC secret shared with Paymob; every webhook is verified with it.
  PAYMOB_HMAC_SECRET: z.string().optional(),
  // Where Paymob sends the parent back after paying (a page of the parent website/app).
  PAYMENT_RETURN_URL: z.url().optional(),
}).superRefine((e, ctx) => {
  if (e.PAYMENT_PROVIDER === "paymob") {
    for (const key of ["PAYMOB_SECRET_KEY", "PAYMOB_PUBLIC_KEY", "PAYMOB_HMAC_SECRET"] as const) {
      if (!e[key]) ctx.addIssue({ code: "custom", path: [key], message: "required when PAYMENT_PROVIDER=paymob" });
    }
    if (e.PAYMOB_INTEGRATION_IDS.length === 0) {
      ctx.addIssue({ code: "custom", path: ["PAYMOB_INTEGRATION_IDS"], message: "required when PAYMENT_PROVIDER=paymob" });
    }
  }
  if (e.NODE_ENV === "production" && e.PAYMENT_PROVIDER === "mock") {
    ctx.addIssue({ code: "custom", path: ["PAYMENT_PROVIDER"], message: "mock payments are not allowed in production" });
  }
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error(`Invalid environment configuration:\n${z.prettifyError(parsed.error)}`);
  process.exit(1);
}

export const env = parsed.data;