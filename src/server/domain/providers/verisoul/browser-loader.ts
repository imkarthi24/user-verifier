/**
 * Runs in the visitor's browser: loads the Verisoul SDK and returns { sessionId }.
 * config: { sdkHost, projectId }. Plain JavaScript as text (see BrowserLoader): no TypeScript, no imports.
 */
export const VERISOUL_LOADER = String.raw`async function (config) {
  var wait = function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };

  if (!window.Verisoul) {
    await new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.async = true;
      script.src = 'https://' + config.sdkHost + '/bundle.js?project_id=' + encodeURIComponent(config.projectId);
      script.setAttribute('verisoul-project-id', config.projectId);
      script.onload = resolve;
      script.onerror = function () { reject(new Error('Verisoul SDK failed to load')); };
      document.head.appendChild(script);
    });
  }

  var lastError;
  for (var attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) await wait(500);
    try {
      var session = await window.Verisoul.session();
      if (session && session.session_id) return { sessionId: session.session_id };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('Verisoul returned no session id');
}`;
