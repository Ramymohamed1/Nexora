
export const ERROR_STATUS = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INVALID_CREDENTIALS: 401,
  ACCOUNT_SUSPENDED: 403,
  PARENT_LINK_REQUIRED: 403,
  USERNAME_TAKEN: 409,
  EMAIL_TAKEN: 409,
  AGE_OUT_OF_RANGE: 422,
  CODE_INVALID: 400,
  CODE_EXPIRED: 410,
  PARENT_APPROVAL_PENDING: 409,
  CODE_ATTEMPTS_EXCEEDED: 429,
  PARENT_LIMIT_REACHED: 409,
  LINK_ALREADY_EXISTS: 409,
  NOT_LINKED: 403,
  HINTS_NOT_ALLOWED: 403,
  NO_MORE_HINTS: 409,
  ATTEMPT_ALREADY_SUBMITTED: 409,
  PREREQUISITES_NOT_MET: 409,
  PREMIUM_REQUIRED: 403,
  SUBSCRIPTION_ALREADY_ACTIVE: 409,
  PREREQUISITE_CYCLE: 422,
  LESSON_NOT_PUBLISHABLE: 422,
  RATE_LIMITED: 429,
  INVALID_SIGNATURE: 401,
  PAYMENT_PROVIDER_UNAVAILABLE: 502,
  INTERNAL_ERROR: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

const DEFAULT_MESSAGES: Record<ErrorCode, string> = {
  VALIDATION_ERROR: "Validation failed",
  UNAUTHORIZED: "Missing or invalid access token",
  FORBIDDEN: "You are not allowed to perform this action",
  NOT_FOUND: "Resource not found",
  INVALID_CREDENTIALS: "Invalid username or password",
  ACCOUNT_SUSPENDED: "This account is suspended",
  PARENT_LINK_REQUIRED: "A linked parent is required before using this endpoint",
  USERNAME_TAKEN: "Username is already taken",
  EMAIL_TAKEN: "Email is already registered",
  AGE_OUT_OF_RANGE: "Student age must be between 10 and 18",
  CODE_INVALID: "The code is invalid",
  CODE_EXPIRED: "The code has expired",
  PARENT_APPROVAL_PENDING: "The parent has not approved this code yet",
  CODE_ATTEMPTS_EXCEEDED: "Too many wrong attempts, request a new code",
  PARENT_LIMIT_REACHED: "A student can have at most 2 linked parents",
  LINK_ALREADY_EXISTS: "A link with this parent already exists",
  NOT_LINKED: "The student is not linked to this parent",
  HINTS_NOT_ALLOWED: "Hints are not allowed for this attempt",
  NO_MORE_HINTS: "No more hints are available",
  ATTEMPT_ALREADY_SUBMITTED: "This attempt was already submitted",
  PREREQUISITES_NOT_MET: "Prerequisites are not met",
  PREMIUM_REQUIRED: "A premium subscription is required",
  SUBSCRIPTION_ALREADY_ACTIVE: "A subscription is already active",
  PREREQUISITE_CYCLE: "The prerequisites would create a cycle",
  LESSON_NOT_PUBLISHABLE: "The lesson cannot be published",
  RATE_LIMITED: "Too many requests, please try again later",
  INVALID_SIGNATURE: "Invalid signature",
  PAYMENT_PROVIDER_UNAVAILABLE: "The payment provider is unavailable",
  INTERNAL_ERROR: "Internal server error",
};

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