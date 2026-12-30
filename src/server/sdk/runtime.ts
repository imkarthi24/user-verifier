import type { BrowserLoader } from '../domain/verifier/verifier';

/**
 * The part of /v1/sdk.js that is the same for everyone. Runs in the visitor's browser, so it is plain
 * JavaScript as text: no TypeScript, no imports. Contract: docs/CLIENT-SDK.md §6.
 *  - providers: { [code]: { load: async function (config), config } }
 *  - onDone is called exactly once per run(), whatever happens
 */
const RUNTIME = String.raw`function (verifyUrl, providers) {
  var LOADER_MS = 10000, VERIFY_MS = 15000, TOTAL_MS = 25000;

  function within(ms, promise) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject(new Error('TIMEOUT')); }, ms);
      promise.then(resolve, reject).then(function () { clearTimeout(timer); });
    });
  }

  // Never rejects: a provider that fails, is blocked or is too slow just has no token.
  async function collectTokens() {
    var tokens = {};
    await Promise.all(Object.keys(providers).map(async function (code) {
      try {
        tokens[code] = await within(LOADER_MS, providers[code].load(providers[code].config));
      } catch (err) {
        console.warn('UserVerifier: no token from ' + code, err);
      }
    }));
    return tokens;
  }

  async function submit(verificationId) {
    var body = JSON.stringify({ verificationId: verificationId, tokens: await collectTokens() });
    var response = await within(VERIFY_MS, fetch(verifyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      body: body
    }));
    if (!response.ok) throw new Error('verify failed: ' + response.status);
  }

  function run(options) {
    within(TOTAL_MS, submit(options.verificationId)).then(
      function () { return 'SUBMITTED'; },
      function (err) { return err && err.message === 'TIMEOUT' ? 'TIMEOUT' : 'FAILED'; }
    ).then(function (status) {
      // Outside the promise, so an error in the page's own code shows up in its console as usual.
      setTimeout(function () { options.onDone({ verificationId: options.verificationId, status: status }); }, 0);
    });
  }

  window.UserVerifier = { run: run };
  window.dispatchEvent(new Event('userverifier:ready'));
}`;

/** Puts the runtime and the providers' loaders into one script. Everything in it is public. */
export function buildSdkSource(verifyUrl: string, loaders: ReadonlyMap<string, BrowserLoader>): string {
  const providers = [...loaders].map(
    ([code, { source, config }]) => `${JSON.stringify(code)}: { load: ${source}, config: ${JSON.stringify(config)} }`,
  );
  return `(${RUNTIME})(${JSON.stringify(verifyUrl)}, {\n${providers.join(',\n')}\n});\n`;
}
