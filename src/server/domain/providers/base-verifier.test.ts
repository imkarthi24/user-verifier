import { describe, it } from 'vitest';

/**
 * Build step 2b. Use a tiny test subclass of BaseVerifier with a scripted callApi,
 * and vi.useFakeTimers() for timeouts and the 300 ms retry delay.
 */
describe('BaseVerifier.verify', () => {
  it.todo('OK: maps the body via mapResponse and sets attemptCount 1, latencyMs, httpStatus');
  it.todo('times out after timeoutMs → TIMEOUT (the AbortSignal is aborted)');
  it.todo('retries once after 300 ms on a network error / 5xx / 429, then succeeds → OK, attemptCount 2');
  it.todo('does not retry a 4xx (other than 429) → ERROR, attemptCount 1');
  it.todo('gives up after 1 + maxRetries attempts → ERROR or TIMEOUT');
  it.todo('mapResponse throwing → ERROR, raw.response kept');
  it.todo('breaker open → SKIPPED / CIRCUIT_OPEN without calling callApi');
  it.todo('records success / failure on the breaker');
  it.todo('never throws, whatever callApi does');
  it.todo('raw.request never contains the API key');
});
