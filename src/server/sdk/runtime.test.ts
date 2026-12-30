import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserLoader } from '../domain/verifier/verifier';
import { buildSdkSource } from './runtime';

/** Runs the real script text the way a browser would, with fake timers and a fake fetch. */

const VERIFY_URL = 'https://verify.example.test/v1/verify';
const works = (token: string): BrowserLoader => ({ source: 'async function (config) { return { token: config.t }; }', config: { t: token } });
const blocked: BrowserLoader = { source: "async function () { throw new Error('blocked'); }", config: {} };
const throwsAtOnce: BrowserLoader = { source: "function () { throw new Error('boom'); }", config: {} };
const hangs: BrowserLoader = { source: 'function () { return new Promise(function () {}); }', config: {} };

type Fetch = (url: string, init: RequestInit) => Promise<Pick<Response, 'ok' | 'status'>>;
const never = () => new Promise<never>(() => {});

function start(loaders: Record<string, BrowserLoader>, fetchImpl: Fetch = async () => ({ ok: true, status: 200 })) {
  const window = new EventTarget() as EventTarget & { UserVerifier?: { run(options: unknown): void } };
  const ready = vi.fn();
  window.addEventListener('userverifier:ready', ready);
  const fetch = vi.fn(fetchImpl);
  const source = buildSdkSource(VERIFY_URL, new Map(Object.entries(loaders)));
  new Function('window', 'fetch', 'console', source)(window, fetch, { warn: vi.fn() });

  const onDone = vi.fn();
  window.UserVerifier!.run({ verificationId: 'v-1', onDone });
  const sent = () => JSON.parse(String(fetch.mock.calls[0]?.[1].body));
  return { ready, fetch, onDone, sent };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('sdk.js runtime', () => {
  it('announces itself, posts every token once, and reports SUBMITTED once', async () => {
    const { ready, fetch, onDone, sent } = start({ verisoul: works('a'), research_defender: works('b') });
    expect(ready).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(VERIFY_URL, expect.objectContaining({ method: 'POST', credentials: 'omit' }));
    expect(sent()).toEqual({ verificationId: 'v-1', tokens: { verisoul: { token: 'a' }, research_defender: { token: 'b' } } });
    expect(onDone).toHaveBeenCalledExactlyOnceWith({ verificationId: 'v-1', status: 'SUBMITTED' });
  });

  it.each([
    ['is blocked', blocked],
    ['throws at once', throwsAtOnce],
  ])('a provider that %s has no token; the others are still sent', async (_name, broken) => {
    const { onDone, sent } = start({ verisoul: broken, research_defender: works('b') });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent().tokens).toEqual({ research_defender: { token: 'b' } });
    expect(onDone).toHaveBeenCalledExactlyOnceWith({ verificationId: 'v-1', status: 'SUBMITTED' });
  });

  it('waits at most 10 s for a provider that hangs', async () => {
    const { fetch, onDone, sent } = start({ verisoul: hangs, research_defender: works('b') });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(sent().tokens).toEqual({ research_defender: { token: 'b' } });
    expect(onDone).toHaveBeenCalledOnce();
  });

  it('without providers it still submits, so the verification gets completed', async () => {
    const { onDone, sent } = start({});
    await vi.advanceTimersByTimeAsync(10);
    expect(sent()).toEqual({ verificationId: 'v-1', tokens: {} });
    expect(onDone).toHaveBeenCalledOnce();
  });

  it.each<[string, Fetch]>([
    ['the network fails', async () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the server refuses', async () => ({ ok: false, status: 409 })],
  ])('FAILED once when %s', async (_name, fetchImpl) => {
    const { onDone } = start({ verisoul: works('a') }, fetchImpl);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onDone).toHaveBeenCalledExactlyOnceWith({ verificationId: 'v-1', status: 'FAILED' });
  });

  it('TIMEOUT once, within 25 s, when everything hangs', async () => {
    const { onDone } = start({ verisoul: hangs }, never);
    await vi.advanceTimersByTimeAsync(24_900);
    expect(onDone).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(101);
    expect(onDone).toHaveBeenCalledExactlyOnceWith({ verificationId: 'v-1', status: 'TIMEOUT' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onDone).toHaveBeenCalledOnce();
  });

  it('an answer that arrives after the time limit does not call onDone again', async () => {
    const { onDone } = start({}, () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, status: 200 }), 20_000)));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onDone).toHaveBeenCalledExactlyOnceWith({ verificationId: 'v-1', status: 'TIMEOUT' });
  });
});
