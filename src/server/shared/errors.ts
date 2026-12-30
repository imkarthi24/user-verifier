/**
 * Why markers instead of `instanceof`: Next.js can load this file more than once in one process
 * (the instrumentation bundle and the route bundles are compiled separately, and dev hot reload
 * re-creates modules). Each copy has its own classes, so `err instanceof ApiError` can be false
 * for our own errors, and a 401 would turn into a 500.
 * Symbol.for() returns the same symbol in every copy, so isApiError() below always works.
 * Always use isApiError(), never instanceof, to recognise these errors.
 */
const API_ERROR = Symbol.for('verification-service.ApiError');

/** Errors that map to an HTTP status. Thrown by the application layer, mapped by withErrorHandling(). */
export abstract class ApiError extends Error {
  readonly [API_ERROR] = true;
  abstract readonly status: number;
  abstract readonly code: string;

  constructor(
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends ApiError {
  readonly status = 400;
  readonly code = 'VALIDATION_ERROR';
}

export class UnknownMarketError extends ApiError {
  readonly status = 400;
  readonly code = 'UNKNOWN_MARKET';
}

export class UnauthorizedError extends ApiError {
  readonly status = 401;
  readonly code = 'UNAUTHORIZED';
}

/** The request can't be done in the current state, e.g. a verification that was already used. */
export class ConflictError extends ApiError {
  readonly status = 409;
  readonly code = 'CONFLICT';
}

export class PayloadTooLargeError extends ApiError {
  readonly status = 413;
  readonly code = 'PAYLOAD_TOO_LARGE';
}

export class NotFoundError extends ApiError {
  readonly status = 404;
  readonly code = 'NOT_FOUND';
}

export function isApiError(err: unknown): err is ApiError {
  return typeof err === 'object' && err !== null && (err as Record<symbol, unknown>)[API_ERROR] === true;
}
