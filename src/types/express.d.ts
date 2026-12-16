declare global {
  namespace Express {
    interface Request {
        
      valid?: { body?: unknown; query?: unknown; params?: unknown };

      rawBody?: Buffer;

      /** Set by requireAuth(). */
      user?: { id: number; role: "student" | "parent" | "admin"; scope: "full" };
    }
  }
}

export {};