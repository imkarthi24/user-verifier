/** Errors that map to an HTTP status. Thrown by the application layer, mapped by withErrorHandling(). */
export abstract class ApiError extends Error {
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

export class ForbiddenError extends ApiError {
  readonly status = 403;
  readonly code = 'FORBIDDEN';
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
  constructor(what: string, buildStep: string) {
    super(`${what} is not implemented yet (build step ${buildStep}, see docs/CLASS-ARCHITECTURE.md §8)`);
    this.name = 'NotImplementedError';
  }
}
