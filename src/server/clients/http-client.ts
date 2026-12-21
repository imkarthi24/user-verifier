import { NotImplementedError } from '../shared/errors';

/**
 * Thin wrapper over fetch so adapters stay small and can be tested with msw.
 * Contract:
 *   - Resolves for ANY HTTP status (the adapter decides what a 4xx/5xx means).
 *   - Rejects only for network errors and aborts (the AbortSignal from BaseVerifier enforces the timeout).
 *   - body is parsed JSON when the response is JSON, otherwise the raw text.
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

export class FetchHttpClient implements HttpClient {
  async request(_req: HttpRequest): Promise<HttpResponse> {
    // TODO(2b): fetch(url, { method, headers: { 'content-type': 'application/json', ...headers },
    //   body: body === undefined ? undefined : JSON.stringify(body), signal }),
    //   then parse JSON if the content-type says so, else text. Do not throw on non-2xx.
    throw new NotImplementedError('FetchHttpClient.request', '2b');
  }
}
