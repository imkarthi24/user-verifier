import { z } from 'zod';
import { getRootLogger } from '../logging/pino-logger';
import { isApiError, isNotImplementedError, ValidationError } from '../shared/errors';

/**
 * Framework-agnostic HTTP helpers (standard Request/Response only, no Next.js imports).
 * Every route handler is wrapped in withErrorHandling().
 */

type Handler<C> = (req: Request, ctx: C) => Promise<Response>;

export function withErrorHandling<C = unknown>(handler: Handler<C>): Handler<C> {
  return async (req, ctx) => {
    const requestId = req.headers.get('x-request-id') ?? crypto.randomUUID();
    let res: Response;
    try {
      res = await handler(req, ctx);
    } catch (err) {
      res = toErrorResponse(err, requestId, req);
    }
    res.headers.set('x-request-id', requestId);
    return res;
  };
}

function toErrorResponse(err: unknown, requestId: string, req: Request): Response {
  if (isApiError(err)) {
    return errorJson(err.status, err.code, err.message, err.details);
  }
  // Zod errors only come from parsing the request inside the route, so instanceof is safe here.
  if (err instanceof z.ZodError) {
    const details = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    return errorJson(400, 'VALIDATION_ERROR', 'Request validation failed', details);
  }
  if (isNotImplementedError(err)) {
    return errorJson(501, 'NOT_IMPLEMENTED', err.message);
  }
  // Unexpected: log everything, return nothing internal (no stack traces in responses).
  getRootLogger().error({ err, requestId, method: req.method, url: req.url }, 'unhandled error');
  return errorJson(500, 'INTERNAL_ERROR', 'Internal error', { requestId });
}

function errorJson(status: number, code: string, message: string, details?: unknown): Response {
  return Response.json({ error: { code, message, ...(details === undefined ? {} : { details }) } }, { status });
}

/** Parses the JSON body or throws a 400. */
export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new ValidationError('Body must be valid JSON');
  }
}

/** "Bearer abc" → "abc"; anything else → null. */
export function parseBearer(header: string | null): string | null {
  const match = header?.match(/^Bearer\s+(\S+)$/i);
  return match?.[1] ?? null;
}
