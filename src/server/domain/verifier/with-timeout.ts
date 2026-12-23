import { ProviderTimeoutError } from './failures';

/**
 * Runs `call` and rejects with ProviderTimeoutError after timeoutMs, aborting the signal it was given.
 * The race also covers an adapter that forgets to pass the signal on: we still return in time.
 */
export async function withTimeout<T>(timeoutMs: number, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const err = new ProviderTimeoutError(timeoutMs);
      reject(err); // before abort(), so the race always ends with this error
      controller.abort(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([call(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
