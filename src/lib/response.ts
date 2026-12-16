import type { Response } from "express";
import type { AppError } from "./errors";

export interface PageMeta {
  page: number;
  limit: number;
  total: number;
}

interface SendResponseOptions<T> {
  status?: number;
  data?: T | null;
  meta?: PageMeta | Record<string, unknown>;
}

/** Every success answer has the same shape: { success: true, data, meta? }. */
export function sendResponse<T>(res: Response, { status = 200, data = null, meta }: SendResponseOptions<T> = {}) {
  return res.status(status).json({ success: true, data, ...(meta ? { meta } : {}) });
}

export function sendError(res: Response, error: Pick<AppError, "status" | "message" | "code" | "details">) {
  return res.status(error.status).json({
    success: false,
    message: error.message,
    code: error.code,
    ...(error.details?.length ? { details: error.details } : {}),
  });
}
