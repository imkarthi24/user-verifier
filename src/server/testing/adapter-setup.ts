import { vi } from 'vitest';
import type { HttpRequest, HttpResponse } from '../clients/http-client';
import { silentLogger } from '../logging/logger';
import type { BaseVerifierDeps } from '../domain/verifier/base-verifier';
import { CircuitBreaker, DEFAULT_BREAKER_OPTIONS } from '../domain/verifier/circuit-breaker';
import { systemClock } from '../shared/clock';

/** Dependencies for an adapter test: a fake vendor that always gives `answer`, and a log that is recorded. */
export function adapterDeps(answer: HttpResponse) {
  const request = vi.fn(async (_req: HttpRequest) => answer);
  const log = { ...silentLogger, info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const breaker = new CircuitBreaker(DEFAULT_BREAKER_OPTIONS, systemClock);
  const deps: BaseVerifierDeps = { http: { request }, breakers: { for: () => breaker }, clock: systemClock, log };
  const logged = () => JSON.stringify([log.info.mock.calls, log.warn.mock.calls, log.error.mock.calls]);
  return { deps, request, logged };
}

/** Turns a BrowserLoader's source into a function, with the given browser globals. */
export function runLoader(
  source: string,
  config: Record<string, string>,
  globals: Record<string, unknown>,
): Promise<Record<string, string>> {
  // import() can't load a URL in Node, so tests provide importLibrary instead.
  const code = source.replace('import(', 'importLibrary(');
  return new Function(...Object.keys(globals), `return (${code});`)(...Object.values(globals))(config);
}
