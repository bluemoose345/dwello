/**
 * Stable error codes shared by services and the API layer (spec 13).
 * Messages are safe to show to the caller; never put record data from another
 * scope, secrets or stack traces in them.
 */
export type ErrorCode =
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "validation_failed"
  | "conflict"
  | "version_conflict"
  | "csrf_rejected"
  | "internal_error";

const STATUS: Record<ErrorCode, number> = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  validation_failed: 400,
  conflict: 409,
  version_conflict: 409,
  csrf_rejected: 403,
  internal_error: 500,
};

export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
    this.status = STATUS[code];
  }
}

export const forbidden = (message = "You do not have permission to do that.") => new AppError("forbidden", message);
export const notFoundError = (message = "Not found.") => new AppError("not_found", message);
export const validationFailed = (message: string, details?: unknown) =>
  new AppError("validation_failed", message, details);
