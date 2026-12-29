/**
 * Thin wrapper over fetch so adapters stay small and can be tested with a fake.
 * Contract:
 *   - Resolves for ANY HTTP status (the adapter decides what a 4xx/5xx means).
 *   - Rejects with NetworkError when no complete response arrived, and with signal.reason when aborted
 *     (the AbortSignal from BaseVerifier enforces the timeout).
 *   - Rejects with a plain Error when the request itself is invalid (bad URL or header value).
 *   - body is parsed JSON when the response is JSON, otherwise the raw text.
 *   - Error messages never contain the URL or header values: both can hold secrets (RD's key is in the URL).
 */
export interface HttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: unknown; // serialised as JSON
  signal: AbortSignal;
}

export interface HttpResponse {
  status: number;
  body: unknown;
}

export interface HttpClient {
  request(req: HttpRequest): Promise<HttpResponse>;
}

/** Thrown by adapters for a non-2xx response, so BaseVerifier.isRetryable() can inspect the status. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`HTTP ${status}`);
    this.name = 'HttpError';
  }
}

/** Returns a 2xx response; throws HttpError for anything else. */
export function assertOk(res: HttpResponse): HttpResponse {
  if (res.status < 200 || res.status > 299) throw new HttpError(res.status, res.body);
  return res;
}

/** No complete response: DNS failure, connection refused or reset, TLS error, ... `code` is e.g. ECONNREFUSED. */
export class NetworkError extends Error {
  constructor(readonly code?: string) {
    super(code ? `Network error (${code})` : 'Network error');
    this.name = 'NetworkError';
  }
}

export class FetchHttpClient implements HttpClient {
  async request({ method, url, headers, body, signal }: HttpRequest): Promise<HttpResponse> {
    // Checked before fetch() so that bad input is not mistaken for a network problem. A header can carry
    // a browser token, so a user could otherwise trigger "network errors" and open the circuit breaker.
    if (!URL.canParse(url)) throw new Error('Invalid request URL');
    const requestHeaders = toHeaders(headers);
    if (body !== undefined && !requestHeaders.has('content-type')) {
      requestHeaders.set('content-type', 'application/json');
    }
    const payload = body === undefined ? undefined : JSON.stringify(body);

    try {
      const res = await fetch(url, { method, headers: requestHeaders, body: payload, signal, cache: 'no-store' });
      const text = await res.text(); // inside the try: the connection can also drop, or time out, mid-body
      return { status: res.status, body: parseBody(text, res.headers.get('content-type')) };
    } catch (err) {
      if (signal.aborted) throw signal.reason;
      throw new NetworkError(errorCode(err)); // the original error is dropped on purpose: it may contain the URL
    }
  }
}

function toHeaders(headers: Record<string, string> | undefined): Headers {
  try {
    return new Headers(headers);
  } catch {
    throw new Error('Invalid request header');
  }
}

/** Malformed JSON is returned as text: the adapter's mapResponse rejects it and the text is kept for debugging. */
function parseBody(text: string, contentType: string | null): unknown {
  if (!contentType?.toLowerCase().includes('json')) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** fetch() rejects with TypeError('fetch failed'); the useful code is on its cause. */
function errorCode(err: unknown): string | undefined {
  const cause = err instanceof Error ? (err.cause as { code?: unknown } | undefined) : undefined;
  return typeof cause?.code === 'string' ? cause.code : undefined;
}
