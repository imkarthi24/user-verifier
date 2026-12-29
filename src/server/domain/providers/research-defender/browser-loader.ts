/**
 * Runs in the visitor's browser: collects RD's device data and gets a single-use token. Returns { token, pass }.
 * config: { env, publishableKey }. Plain JavaScript as text (see BrowserLoader): no TypeScript, no imports.
 * Follows https://docs.repdata.com/research-defender/guides/search/04-s2s-integration
 */
export const RESEARCH_DEFENDER_LOADER = String.raw`async function (config) {
  var base = 'https://' + config.env + '.rtymgt.com';

  var library = await import(base + '/static/js/rd_sys_util.min.js?v=2.0.1');
  await library.init({ key: config.publishableKey, env: config.env });
  await new Promise(function (resolve) { setTimeout(resolve, 1000); }); // RD: time to collect its data
  var pass = library.pass_params();

  var response = await fetch(
    base + '/api/v3/respondents/get_token/' + encodeURIComponent(config.publishableKey),
    { credentials: 'include' } // sends RD's cookies, which it uses to find duplicates
  );
  if (!response.ok) throw new Error('RD get_token failed: ' + response.status);

  var text = await response.text();
  var body;
  try { body = JSON.parse(text); } catch (err) { body = JSON.parse(text.slice(0, -1)); } // RD sometimes adds a stray character
  var token = body.results && body.results[0] && body.results[0].token;
  if (!token) throw new Error('RD returned no token');

  return pass ? { token: token, pass: pass } : { token: token };
}`;
