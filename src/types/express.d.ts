import type { Role } from "../middlewares/auth";

declare global {
  namespace Express {
    interface Request {
      /** Set by requireAuth. */
      user?: { id: number; role: Role };
      /** Set by validate: the parsed body, query and params. */
      valid?: Partial<Record<"body" | "query" | "params", unknown>>;
    }
  }
}
