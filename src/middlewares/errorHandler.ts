import type { ErrorRequestHandler, RequestHandler } from "express";
import { createAppError, isAppError } from "../lib/errors";
import { sendError } from "../lib/response";

/** Nothing matched: answer with the same error shape as everything else. */
export const notFound: RequestHandler = (req, _res, next) => {
  next(createAppError("NOT_FOUND", `No route for ${req.method} ${req.path}`));
};

/** Prisma errors that mean something a client can act on, rather than a server fault. */
function fromPrisma(code: string | undefined) {
  if (code === "P2025") return createAppError("NOT_FOUND");
  if (code === "P2002") return createAppError("CONFLICT", "That value is already taken");
  if (code === "P2003") return createAppError("CONFLICT", "Another record still refers to this one");
  return null;
}

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (isAppError(err)) return sendError(res, err);
  const prismaError = fromPrisma((err as { code?: string }).code);
  if (prismaError) return sendError(res, prismaError);

  console.error(err);
  return sendError(res, createAppError("INTERNAL_ERROR"));
};
