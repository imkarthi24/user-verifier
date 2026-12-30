import { isIP } from 'node:net';
import { z } from 'zod';
import { getRootLogger } from '../logging/pino-logger';
import { isApiError, isNotImplementedError, PayloadTooLargeError, ValidationError } from '../shared/errors';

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

/**
 * Lets any website's page call the route from the browser. That is safe for /v1/verify: it uses no cookies
 * or API key, needs a one-use verification id, and never returns the decision.
 */
export function withCors<C>(handler: Handler<C>): Handler<C> {
  return async (req, ctx) => {
    const res = await handler(req, ctx);
    res.headers.set('Access-Control-Allow-Origin', '*');
    return res;
  };
}

/** The browser's question before a cross-site POST with a JSON body. */
export function preflightResponse(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
    },
  });
}

const MAX_BODY_BYTES = 8 * 1024;

/** Parses the JSON body, or throws a 400, or a 413 as soon as it is over 8 KB. */
export async function readJson(req: Request): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of req.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) throw new PayloadTooLargeError(`Body must be at most ${MAX_BODY_BYTES} bytes`);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ValidationError('Body must be valid JSON');
  }
}

/** Front Door sets X-Azure-ClientIP. Trusted because the App Service only accepts our Front Door's traffic. */
export function clientInfo(req: Request): { ip?: string; userAgent?: string } {
  const ip = req.headers.get('x-azure-clientip')?.trim();
  return {
    ip: ip && isIP(ip) ? ip : undefined,
    userAgent: req.headers.get('user-agent')?.slice(0, 512), // long ones are legitimate: shorten, don't refuse
  };
}

/** "Bearer abc" → "abc"; anything else → null. */
export function parseBearer(header: string | null): string | null {
  const match = header?.match(/^Bearer\s+(\S+)$/i);
  return match?.[1] ?? null;
}
