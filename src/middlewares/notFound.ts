import type { RequestHandler } from "express";
import { createAppError } from "../lib/errors";

export const notFound: RequestHandler = (req, _res, next) => {
  next(createAppError("NOT_FOUND", `Route not found: ${req.method} ${req.path}`));
};