/**
 * Why markers instead of `instanceof`: Next.js can load this file more than once in one process
 * (the instrumentation bundle and the route bundles are compiled separately, and dev hot reload
 * re-creates modules). Each copy has its own classes, so `err instanceof ApiError` can be false
 * for our own errors, and a 401 would turn into a 500.
 * Symbol.for() returns the same symbol in every copy, so the is*() checks below always work.
 * Always use isApiError() / isNotImplementedError(), never instanceof, to recognise these errors.
 */
const API_ERROR = Symbol.for('verification-service.ApiError');
const NOT_IMPLEMENTED = Symbol.for('verification-service.NotImplementedError');

function hasMarker(err: unknown, marker: symbol): boolean {
  return typeof err === 'object' && err !== null && (err as Record<symbol, unknown>)[marker] === true;
}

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

/**
 * Placeholder for skeleton code. Each one names its build step (docs/CLASS-ARCHITECTURE.md §8).
 * Find open work with:  grep -rn "NotImplementedError(" src
 * The HTTP layer maps it to 501 so a half-built endpoint is obvious.
 */
export class NotImplementedError extends Error {
  readonly [NOT_IMPLEMENTED] = true;

  constructor(what: string, buildStep: string) {
    super(`${what} is not implemented yet (build step ${buildStep}, see docs/CLASS-ARCHITECTURE.md §8)`);
    this.name = 'NotImplementedError';
  }
}

export function isApiError(err: unknown): err is ApiError {
  return hasMarker(err, API_ERROR);
}

export function isNotImplementedError(err: unknown): err is NotImplementedError {
  return hasMarker(err, NOT_IMPLEMENTED);
}
