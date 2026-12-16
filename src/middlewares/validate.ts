import type { Request, RequestHandler } from "express";
import { z } from "zod";
import { createAppError, type ErrorDetail } from "../lib/errors";

type Source = "body" | "query" | "params";

export interface RequestSchemas {
  body?: z.ZodType;
  query?: z.ZodType;
  params?: z.ZodType;
}

export type Validated<S extends RequestSchemas> = {
  body: S["body"] extends z.ZodType ? z.output<S["body"]> : undefined;
  query: S["query"] extends z.ZodType ? z.output<S["query"]> : undefined;
  params: S["params"] extends z.ZodType ? z.output<S["params"]> : undefined;
};

function detailsOf(error: z.ZodError, source: Source): ErrorDetail[] {
  return error.issues.map((issue) => {
    const path = issue.path.map(String).join(".");
    return { field: [source === "body" ? "" : source, path].filter(Boolean).join(".") || source, message: issue.message };
  });
}

/** Checks the request against the schemas it was given and keeps the parsed values for the handler. */
export function validate(schemas: RequestSchemas): RequestHandler {
  return (req, _res, next) => {
    const valid: NonNullable<Request["valid"]> = {};
    const details: ErrorDetail[] = [];

    for (const source of ["params", "query", "body"] as const) {
      const schema = schemas[source];
      if (!schema) continue;
      const result = schema.safeParse(req[source]);
      if (result.success) valid[source] = result.data;
      else details.push(...detailsOf(result.error, source));
    }

    if (details.length > 0) return next(createAppError("VALIDATION_ERROR", undefined, { details }));
    req.valid = valid;
    next();
  };
}

/** The parsed values, as the schema typed them. */
export function getValid<S extends RequestSchemas>(req: Request, _schemas: S): Validated<S> {
  return (req.valid ?? {}) as Validated<S>;
}
