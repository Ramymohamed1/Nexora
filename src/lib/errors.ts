/**
 * The error shape the API answers with. Every handler throws one of these (or lets the error handler
 * turn an unexpected error into INTERNAL_ERROR), so a client only ever sees `{ success: false, message, code, details? }`.
 */

export const ERROR_STATUS = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  ACCOUNT_SUSPENDED: 403,
  CONFLICT: 409,
  PREREQUISITE_CYCLE: 422,
  NOT_PUBLISHABLE: 422,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

const DEFAULT_MESSAGES: Record<ErrorCode, string> = {
  VALIDATION_ERROR: "Validation failed",
  UNAUTHORIZED: "Missing or invalid access token",
  FORBIDDEN: "You are not allowed to perform this action",
  NOT_FOUND: "Resource not found",
  ACCOUNT_SUSPENDED: "This account is suspended",
  CONFLICT: "The request conflicts with the current state",
  PREREQUISITE_CYCLE: "These prerequisites would form a loop",
  NOT_PUBLISHABLE: "This content is not ready to be published",
  RATE_LIMITED: "Too many requests, please try again later",
  INTERNAL_ERROR: "Internal server error",
};

/** One field of a request and what is wrong with it. */
export interface ErrorDetail {
  field: string;
  message: string;
}

export interface AppError extends Error {
  readonly isAppError: true;
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: ErrorDetail[];
}

export interface AppErrorOptions {
  status?: number;
  details?: ErrorDetail[];
  cause?: unknown;
}

export function createAppError(code: ErrorCode, message?: string, options: AppErrorOptions = {}): AppError {
  const error = new Error(message ?? DEFAULT_MESSAGES[code], { cause: options.cause });
  error.name = "AppError";
  return Object.assign(error, {
    isAppError: true as const,
    code,
    status: options.status ?? ERROR_STATUS[code],
    details: options.details,
  });
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof Error && (value as Partial<AppError>).isAppError === true;
}
