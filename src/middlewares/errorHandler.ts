import type { ErrorRequestHandler } from "express";
import { ZodError } from "zod";
import { createAppError, isAppError, type AppError } from "../lib/errors";
import { logger } from "../lib/logger";
import { sendError } from "../lib/response";
import { zodIssuesToDetails } from "./validate";

const prop = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

/**
 * Columns behind a unique violation. With a driver adapter (@prisma/adapter-pg) Prisma leaves
 * meta.target empty and reports the constraint under meta.driverAdapterError instead.
 */
function uniqueFields(meta: unknown): string[] {
  const target = prop(meta, "target");
  if (Array.isArray(target)) return target.map(String);
  const cause = prop(prop(meta, "driverAdapterError"), "cause");
  const constraint = prop(cause, "constraint");
  const fields = prop(constraint, "fields");
  if (Array.isArray(fields)) return fields.map((f) => String(f).replace(/"/g, ""));
  // Only the index name is known: PostgreSQL names these <table>_<column>_key.
  const index = prop(constraint, "index");
  const prefix = `${String(prop(cause, "table"))}_`;
  return typeof index === "string" && index.startsWith(prefix) && index.endsWith("_key")
    ? [index.slice(prefix.length, -"_key".length)]
    : [];
}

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

  // Prisma: unique value already used (e.g. a duplicate code) -> 409.
  if (name === "PrismaClientKnownRequestError" && prop(err, "code") === "P2002") {
    const fields = uniqueFields(prop(err, "meta"));
    return createAppError("VALIDATION_ERROR", "This value already exists", {
      status: 409,
      details: fields.map((field) => ({ field, message: "already exists" })),
      cause: err,
    });
  }
  // Prisma: a referenced row (e.g. domain_id) does not exist -> 400.
  if (name === "PrismaClientKnownRequestError" && prop(err, "code") === "P2003") {
    return createAppError("VALIDATION_ERROR", "A referenced record does not exist", { cause: err });
  }

  // Express router/static: malformed URI (URIError), missing media file / forbidden path.
  const status = prop(err, "status");
  if (status === 400) return createAppError("VALIDATION_ERROR", undefined, { cause: err });
  if (status === 404) return createAppError("NOT_FOUND", undefined, { cause: err });
  if (status === 403) return createAppError("FORBIDDEN", undefined, { cause: err });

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
