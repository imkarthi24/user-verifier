// Acts as a calling app (like a TPS page) against the running service:  npm run sdk:test-page [-- --with-rd]
// Needs TEST_PAGE_API_KEY (in .env or the environment): a key of a survey requester, from npm run key:create.
//   /       explains the test
//   /check  creates a verification, then serves the page a visitor would get, with our script in it
//   /result what the calling app's server does after onDone: reads the decision
// Research Defender's keys may belong to a production account, so its browser code is disabled unless
// --with-rd is given. Without a token our server never calls it either.
import console from 'node:console';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import process from 'node:process';
import { URL } from 'node:url';

const { fetch } = globalThis;
process.loadEnvFile();
const port = Number(process.env.TEST_PAGE_PORT ?? 3201);
const service = process.env.PUBLIC_BASE_URL;
const apiKey = process.env.TEST_PAGE_API_KEY;
const withRd = process.argv.includes('--with-rd');
if (!service || !apiKey) {
  console.error('Set PUBLIC_BASE_URL and TEST_PAGE_API_KEY in .env (create a key with: npm run key:create -- TPSWEB)');
  process.exit(1);
}

const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
async function call(path, init) {
  const res = await fetch(`${service}${path}`, { headers, ...init });
  if (!res.ok) throw new Error(`${path} answered ${res.status}: ${await res.text()}`);
  return res.json();
}

const createVerification = () =>
  call('/v1/verifications', {
    method: 'POST',
    body: JSON.stringify({ market: 'IN', projectId: 1, panelistId: 1, uniqueId: `test-${randomUUID()}`, dfpScore: 29 }),
  });

/** The real script, except that RD's address no longer exists. */
async function scriptWithoutRd(sdkUrl) {
  const source = (await (await fetch(sdkUrl)).text()).replaceAll('.rtymgt.com', '.rd-disabled.invalid');
  if (source.includes('rtymgt')) throw new Error("RD's address is still in the script");
  return source;
}

const escapeHtml = (text) => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const html = (body) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>sdk.js test</title>
<style>
  body { font: 16px/1.5 system-ui; max-width: 46rem; margin: 3rem auto; padding: 0 1rem }
  pre { background: #f3f3f3; color: #111; padding: 1rem; overflow: auto }
</style>
<h1>sdk.js test</h1>
${body}
</html>`;

const startPage = html(`<p>Runs one verification the way a calling app would, against ${escapeHtml(service)}.
Verisoul receives this browser's IP address and device details. Research Defender is <strong>${withRd ? 'on' : 'off'}</strong>.</p>
<p><a href="/check">Start the test</a></p>`);

const checkPage = (verificationId, scriptUrl) => html(`<p id="status" role="status">Checking…</p>
<pre id="out" hidden></pre>
<p><a href="/check">Run again</a></p>
<script src="${escapeHtml(scriptUrl)}" async></script>
<script>
  var id = ${JSON.stringify(verificationId)}, started = Date.now(), calls = 0, finished = false;
  var statusLine = document.getElementById('status'), out = document.getElementById('out');

  function done(result) {
    if (result) calls++;
    if (finished) return;
    finished = true;
    var ms = Date.now() - started;
    fetch('/result?id=' + id).then(function (res) { return res.text(); }).then(function (text) {
      out.textContent = text; out.hidden = false;
      statusLine.textContent = (result ? 'onDone: ' + result.status : 'Our script never answered; the page went on by itself')
        + ' after ' + ms + ' ms, called ' + calls + ' time(s). What the calling app\\'s server reads:';
    });
  }
  function start() { window.UserVerifier.run({ verificationId: id, onDone: done }); }
  setTimeout(done, 30000); // safety net if our script never loads
  if (window.UserVerifier) start(); else window.addEventListener('userverifier:ready', start);
</script>`);

const server = createServer(async (req, res) => {
  const send = (code, type, body) => res.writeHead(code, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' }).end(body);
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/') return send(200, 'text/html', startPage);
    if (url.pathname === '/check') {
      const { verificationId, sdkUrl } = await createVerification();
      const scriptUrl = withRd ? sdkUrl : `/sdk.js${new URL(sdkUrl).search}`;
      return send(200, 'text/html', checkPage(verificationId, scriptUrl));
    }
    if (url.pathname === '/sdk.js') {
      return send(200, 'application/javascript', await scriptWithoutRd(`${service}/v1/sdk.js${url.search}`));
    }
    if (url.pathname === '/result') {
      const result = await call(`/v1/verifications/${encodeURIComponent(url.searchParams.get('id') ?? '')}`);
      return send(200, 'application/json', JSON.stringify(result, null, 2));
    }
    send(404, 'text/plain', 'Not found');
  } catch (err) {
    console.error(err.message);
    send(502, 'text/plain', err.message);
  }
});
server.on('error', (err) => {
  console.error(err.message);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => console.log(`Open http://localhost:${port} (Ctrl+C to stop). Research Defender: ${withRd ? 'ON' : 'off'}`));
