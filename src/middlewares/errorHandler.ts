import type { ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { createAppError, isAppError, type AppError } from "../lib/errors";
import { logger } from "../lib/logger";
import { sendError } from "../lib/response";
import { zodIssuesToDetails } from "./validate";

const prop = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/** Turns anything that was thrown into an AppError. Unknown errors become INTERNAL_ERROR. */
function normalizeError(err: unknown): AppError {
  if (isAppError(err)) return err;

  if (err instanceof ZodError) {
    return createAppError("VALIDATION_ERROR", undefined, { details: zodIssuesToDetails(err) });
  }

  // body-parser (express.json) errors
  const type = prop(err, "type");
  if (type === "entity.parse.failed") {
    return createAppError("VALIDATION_ERROR", "Malformed JSON body", { cause: err });
  }
  if (type === "entity.too.large") {
    return createAppError("VALIDATION_ERROR", "Request body is too large", { status: 413, cause: err });
  }
  if ((typeof type === "string" && type.startsWith("encoding.")) || type === "charset.unsupported") {
    return createAppError("VALIDATION_ERROR", "Unsupported request encoding", { cause: err });
  }

  // jsonwebtoken (safety net for when auth is added)
  const name = prop(err, "name");
  if (name === "TokenExpiredError" || name === "JsonWebTokenError" || name === "NotBeforeError") {
    return createAppError("UNAUTHORIZED", "Missing or invalid access token", { cause: err });
  }

  // Prisma: a record that an update/delete needed does not exist.
  if (name === "PrismaClientKnownRequestError" && prop(err, "code") === "P2025") {
    return createAppError("NOT_FOUND", undefined, { cause: err });
  }

  return createAppError("INTERNAL_ERROR", undefined, { cause: err });
}

/** The single place where errors become HTTP responses. Must be registered last. */
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);

  const appError = normalizeError(err);

  
  (req.log ?? logger).setBindings({ errorCode: appError.code });
  if (appError.status >= 500) res.err = (appError.cause as Error | undefined) ?? appError;

  sendError(res, appError);
};