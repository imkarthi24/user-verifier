// Checks the Verisoul adapter with a real browser session:  npm run verisoul:test-page [-- MDFLSS]
// Serves one page on this machine. It runs our browser loader to get a session id, then scores the
// session with our adapter and the keys in .env. The response is saved as a test sample in
// __fixtures__/, with everything that could identify a person or device replaced. An existing sample is
// kept, because tests use it: delete the file first to replace it.
import console from 'node:console';
import { existsSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import process from 'node:process';
import { URL } from 'node:url';
import { createServer as createViteServer } from 'vite'; // only to load our TypeScript files
import { redactSample } from './redact-sample.mjs';

const requesterCode = process.argv[2] ?? 'TPSWEB';
const port = Number(process.env.TEST_PAGE_PORT ?? 3200);
const fixtures = 'src/server/domain/providers/verisoul/__fixtures__';
process.loadEnvFile();

const vite = await createViteServer({
  configFile: false,
  appType: 'custom',
  logLevel: 'error',
  server: { middlewareMode: true, ws: false, watch: null },
});
const load = (path) => vite.ssrLoadModule(`/src/server/${path}.ts`);
const { envSecretStore, getProviderConfig } = await load('config/env');
const { FetchHttpClient } = await load('clients/http-client');
const { silentLogger } = await load('logging/logger');
const { systemClock } = await load('shared/clock');
const { CircuitBreaker, CircuitBreakers, DEFAULT_BREAKER_OPTIONS } = await load('domain/verifier/circuit-breaker');
const { VendorCredentials } = await load('domain/verifier/vendor-credentials');
const { VerisoulVerifier } = await load('domain/providers/verisoul/verisoul-verifier');

const config = getProviderConfig().verisoul;
if (!config) fail('VERISOUL_API_URL and VERISOUL_SDK_HOST are not set in .env');
if (!new URL(config.apiUrl).hostname.match(/^(api\.sandbox\.verisoul\.ai|127\.0\.0\.1)$/)) {
  fail('This page is for the Verisoul sandbox only. Check VERISOUL_API_URL in .env');
}

const verifier = new VerisoulVerifier(config, {
  http: new FetchHttpClient(),
  breakers: new CircuitBreakers(() => new CircuitBreaker(DEFAULT_BREAKER_OPTIONS, systemClock)),
  clock: systemClock,
  log: silentLogger,
});
const credentials = await new VendorCredentials({
  secrets: envSecretStore,
  registry: { get: () => verifier },
  clock: systemClock,
  log: { ...silentLogger, error: (fields, message) => console.error(message, fields) },
}).get('verisoul', requesterCode);
if (!credentials) fail(`No usable Verisoul keys for ${requesterCode} in .env`);

async function score(sessionId) {
  const { raw, ...result } = await verifier.verify(
    { publicId: 'test-page', requesterCode, credentials, clientData: { sessionId }, panelistId: 1, projectId: 1 },
    { timeoutMs: 15_000, maxRetries: 0 },
  );
  const response = redactSample(raw?.response ?? null);
  const sample = `${fixtures}/sandbox-${result.verdict?.toLowerCase() ?? 'no-verdict'}.json`;
  let savedAs;
  if (result.status === 'OK' && !existsSync(sample)) {
    savedAs = sample;
    writeFileSync(savedAs, `${JSON.stringify(response, null, 2)}\n`);
  }
  console.log(`${result.status} ${result.verdict ?? result.errorMessage ?? ''} (${result.latencyMs} ms)${savedAs ? `, saved ${savedAs}` : ''}`);
  return { result: { ...result, providerReference: undefined }, savedAs, response };
}

const loader = verifier.browserLoader(credentials);
const page = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Verisoul sandbox test</title>
<style>
  body { font: 16px/1.5 system-ui; max-width: 46rem; margin: 3rem auto; padding: 0 1rem }
  button { font: inherit; padding: .5rem 1rem }
  pre { background: #f3f3f3; color: #111; padding: 1rem; overflow: auto }
</style>
<h1>Verisoul sandbox test</h1>
<p>Loads Verisoul's script, gets a session id, and scores it with our adapter as ${JSON.stringify(requesterCode).replaceAll('<', '&lt;')}.
Verisoul's sandbox receives this browser's IP address and device details.</p>
<button id="run">Run the test</button>
<p id="status" role="status"></p>
<pre id="out" hidden></pre>
<script>
  const loader = (${loader.source});
  const config = ${JSON.stringify(loader.config).replaceAll('<', '\\u003c')};
  const status = document.getElementById('status'), out = document.getElementById('out'), run = document.getElementById('run');
  run.onclick = async () => {
    run.disabled = true; out.hidden = true;
    try {
      status.textContent = 'Getting a session id…';
      const clientData = await loader(config);
      status.textContent = 'Scoring the session…';
      const res = await fetch('/score', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(clientData) });
      const answer = await res.json();
      if (!res.ok) throw new Error(answer.error);
      status.textContent = answer.savedAs ? 'Done. Sample saved to ' + answer.savedAs : 'The adapter returned ' + answer.result.status + '. No new sample saved.';
      out.textContent = JSON.stringify(answer, null, 2); out.hidden = false;
    } catch (err) {
      status.textContent = 'Failed: ' + err.message;
    }
    run.disabled = false;
  };
</script>
</html>`;

const server = createHttpServer(async (req, res) => {
  const send = (status, type, body) => res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(body);
  try {
    if (req.method === 'GET' && req.url === '/') return send(200, 'text/html; charset=utf-8', page);
    // Requiring JSON stops other websites from posting here through the browser.
    if (req.method === 'POST' && req.url === '/score' && req.headers['content-type'] === 'application/json') {
      let text = '';
      for await (const chunk of req) text += chunk;
      const { sessionId } = JSON.parse(text);
      return send(200, 'application/json', JSON.stringify(await score(sessionId)));
    }
    send(404, 'text/plain', 'Not found');
  } catch (err) {
    send(500, 'application/json', JSON.stringify({ error: err.message }));
  }
});
server.on('error', (err) => fail(err.message));
server.listen(port, '127.0.0.1', () => console.log(`Open http://localhost:${port} (Ctrl+C to stop)`));

function fail(message) {
  console.error(message);
  process.exit(1);
}
