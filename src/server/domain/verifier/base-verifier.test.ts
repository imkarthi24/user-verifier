import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { FetchHttpClient, HttpError, NetworkError } from '../../clients/http-client';
import { type Logger, silentLogger } from '../../logging/logger';
import { systemClock } from '../../shared/clock';
import type { VerifyContext } from '../types';
import { type ApiCallResult, BaseVerifier, type MappedFields } from './base-verifier';
import { CircuitBreaker, DEFAULT_BREAKER_OPTIONS } from './circuit-breaker';
import type { BrowserLoader } from './verifier';

type CallApi = (ctx: VerifyContext, signal: AbortSignal) => Promise<ApiCallResult>;

const ctx: VerifyContext = { publicId: 'v1', requesterCode: 'TPSWEB', credentials: {}, clientData: { token: 'tok-secret' } };
const opts = { timeoutMs: 1000, maxRetries: 1 };
const response: ApiCallResult = { httpStatus: 200, body: { score: 42 }, sent: { session: 's1' } };

const succeeds: CallApi = async () => response;
const hangs: CallApi = () => new Promise(() => {});
const throws =
  (err: unknown): CallApi =>
  async () => {
    throw err;
  };

/** Plays one step per attempt; the last step repeats. */
class ScriptedVerifier extends BaseVerifier {
  readonly code = 'scripted';
  readonly credentialsSchema = z.record(z.string(), z.string());
  readonly signals: AbortSignal[] = [];
  steps: CallApi[] = [succeeds];
  map: (body: unknown) => MappedFields = (body) => ({ score: (body as { score: number }).score, flags: ['vpn'] });
  retryable?: (err: unknown) => boolean;

  browserLoader(): BrowserLoader {
    return { source: '', config: {} };
  }

  protected callApi(c: VerifyContext, signal: AbortSignal): Promise<ApiCallResult> {
    this.signals.push(signal);
    return this.steps[Math.min(this.signals.length, this.steps.length) - 1]!(c, signal);
  }

  protected mapResponse(body: unknown): MappedFields {
    return this.map(body);
  }

  protected override isRetryable(err: unknown): boolean {
    return this.retryable ? this.retryable(err) : super.isRetryable(err);
  }
}

function setup(...steps: CallApi[]) {
  const breaker = new CircuitBreaker(DEFAULT_BREAKER_OPTIONS, systemClock);
  const canCall = vi.spyOn(breaker, 'canCall');
  const record = vi.spyOn(breaker, 'record');
  const log = { ...silentLogger, info: vi.fn(), warn: vi.fn(), error: vi.fn() } satisfies Logger;
  const verifier = new ScriptedVerifier({ http: new FetchHttpClient(), breakers: { for: () => breaker }, clock: systemClock, log });
  if (steps.length > 0) verifier.steps = steps;
  return { verifier, canCall, record, log };
}

/** Runs verify() to the end, moving the fake timers (and Date) past every timeout and retry wait. */
async function run(verifier: BaseVerifier, options = opts) {
  const promise = verifier.verify(ctx, options);
  await vi.runAllTimersAsync();
  return promise;
}

describe('BaseVerifier.verify', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('OK: maps the body and sets attemptCount, latencyMs, httpStatus and raw', async () => {
    const { verifier, record } = setup(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
      return response;
    });

    expect(await run(verifier)).toEqual({
      status: 'OK',
      score: 42,
      flags: ['vpn'],
      httpStatus: 200,
      attemptCount: 1,
      latencyMs: 120,
      raw: { request: { session: 's1' }, response: { score: 42 } },
    });
    expect(record.mock.calls).toEqual([[true]]);
    expect(vi.getTimerCount()).toBe(0); // the timeout timer is cleared
  });

  it('times out after timeoutMs → TIMEOUT, and aborts the signal', async () => {
    const { verifier, record } = setup(
      (_ctx, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    );

    const result = await run(verifier, { timeoutMs: 1000, maxRetries: 0 });

    expect(result).toMatchObject({ status: 'TIMEOUT', attemptCount: 1, latencyMs: 1000 });
    expect(verifier.signals[0]!.aborted).toBe(true);
    expect(record.mock.calls).toEqual([[false]]);
  });

  it('times out even when the adapter ignores the signal', async () => {
    const { verifier } = setup(hangs);
    expect(await run(verifier, { timeoutMs: 1000, maxRetries: 0 })).toMatchObject({ status: 'TIMEOUT', latencyMs: 1000 });
  });

  it.each([
    { name: 'a network error', err: new NetworkError('ECONNRESET') },
    { name: 'HTTP 500', err: new HttpError(500, 'oops') },
    { name: 'HTTP 503', err: new HttpError(503, 'oops') },
    { name: 'HTTP 429', err: new HttpError(429, 'slow down') },
  ])('retries $name after 300 ms, then succeeds', async ({ err }) => {
    const { verifier, record } = setup(throws(err), succeeds);

    const promise = verifier.verify(ctx, opts);
    await vi.advanceTimersByTimeAsync(299);
    expect(verifier.signals).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(await promise).toMatchObject({ status: 'OK', score: 42, attemptCount: 2, latencyMs: 300 });
    expect(record.mock.calls).toEqual([[true]]); // one record per verify(), not per attempt
  });

  it('retries a timeout with a fresh signal and the full timeout', async () => {
    const { verifier } = setup(hangs, succeeds);
    expect(await run(verifier)).toMatchObject({ status: 'OK', attemptCount: 2, latencyMs: 1300 });
    expect(verifier.signals.map((s) => s.aborted)).toEqual([true, false]);
  });

  it.each([400, 401, 404])('does not retry HTTP %i → ERROR, and the breaker counts the vendor as up', async (status) => {
    const { verifier, record } = setup(throws(new HttpError(status, { error: 'bad token' })));
    expect(await run(verifier)).toMatchObject({
      status: 'ERROR',
      httpStatus: status,
      attemptCount: 1,
      errorMessage: `HTTP ${status}`,
      raw: { response: { error: 'bad token' } },
    });
    expect(record.mock.calls).toEqual([[true]]);
  });

  it('gives up after 1 + maxRetries attempts; the last failure decides the status', async () => {
    const { verifier, record } = setup(hangs, throws(new HttpError(502, 'bad gateway')));
    expect(await run(verifier, { timeoutMs: 1000, maxRetries: 2 })).toMatchObject({
      status: 'ERROR',
      httpStatus: 502,
      attemptCount: 3,
      latencyMs: 1600,
    });
    expect(record.mock.calls).toEqual([[false]]);
  });

  it('mapResponse throwing → ERROR without a retry, raw.response kept', async () => {
    const { verifier, record } = setup();
    verifier.map = () => {
      throw new Error('score is missing');
    };
    expect(await run(verifier)).toMatchObject({
      status: 'ERROR',
      httpStatus: 200,
      attemptCount: 1,
      errorMessage: 'Unexpected response: score is missing',
      raw: { request: { session: 's1' }, response: { score: 42 } },
    });
    expect(record.mock.calls).toEqual([[true]]);
  });

  it('breaker open → SKIPPED / CIRCUIT_OPEN without calling callApi', async () => {
    const { verifier, canCall, record } = setup();
    canCall.mockReturnValue(false);
    expect(await run(verifier)).toEqual({
      status: 'SKIPPED',
      skipReason: 'CIRCUIT_OPEN',
      flags: [],
      attemptCount: 0,
      latencyMs: 0,
    });
    expect(verifier.signals).toHaveLength(0);
    expect(record).not.toHaveBeenCalled();
  });

  it('with a real breaker: a failing vendor opens it, bad tokens do not', async () => {
    const calls = DEFAULT_BREAKER_OPTIONS.minCalls;
    const once = { timeoutMs: 1000, maxRetries: 0 };

    const badTokens = setup(throws(new HttpError(400, 'bad token'))).verifier;
    for (let i = 0; i < calls; i++) await run(badTokens, once);
    expect(await run(badTokens, once)).toMatchObject({ status: 'ERROR' });

    const down = setup(throws(new HttpError(500, 'down'))).verifier;
    for (let i = 0; i < calls; i++) await run(down, once);
    expect(await run(down, once)).toMatchObject({ status: 'SKIPPED', skipReason: 'CIRCUIT_OPEN' });
  });

  it('an adapter that turns off retries still reports the failure to the breaker', async () => {
    const { verifier, record } = setup(throws(new HttpError(500, 'down')));
    verifier.retryable = () => false;
    expect(await run(verifier)).toMatchObject({ status: 'ERROR', attemptCount: 1 });
    expect(record.mock.calls).toEqual([[false]]);
  });

  it.each([
    { name: 'an Error', thrown: new TypeError('bug'), message: 'bug' },
    { name: 'a string', thrown: 'boom', message: 'boom' },
    { name: 'undefined', thrown: undefined, message: 'undefined' },
    { name: 'an object String() rejects', thrown: Object.create(null), message: 'Unknown error' },
  ])('never throws when callApi throws $name', async ({ thrown, message }) => {
    const { verifier, record } = setup(throws(thrown));
    expect(await run(verifier)).toMatchObject({ status: 'ERROR', attemptCount: 1, errorMessage: message });
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('never throws when callApi throws synchronously', async () => {
    const { verifier } = setup(() => {
      throw new Error('sync bug');
    });
    expect(await run(verifier)).toMatchObject({ status: 'ERROR', errorMessage: 'sync bug' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never throws when isRetryable throws, and still reports to the breaker', async () => {
    const { verifier, record, log } = setup(throws(new HttpError(500, 'down')));
    verifier.retryable = () => {
      throw new Error('bug');
    };
    expect(await run(verifier)).toMatchObject({ status: 'ERROR', attemptCount: 1 });
    expect(record.mock.calls).toEqual([[false]]);
    expect(log.error).toHaveBeenCalledTimes(1);
  });

  it('logs one line per verify(), without the token or any request or response body', async () => {
    const { verifier, log } = setup(throws(new HttpError(500, 'vendor-body')), succeeds);
    await run(verifier);

    const lines = [...log.info.mock.calls, ...log.warn.mock.calls, ...log.error.mock.calls];
    expect(lines).toEqual([[expect.objectContaining({ status: 'OK', attempts: 2, latencyMs: 300 }), 'provider call']]);
    expect(JSON.stringify(lines)).not.toMatch(/tok-secret|vendor-body|session|score/);
  });
});
