// Expose only fixed, non-identifying phases after a valid browser-bound OAuth
// state has been consumed. No token, user identifier or provider error escapes.
const CALLBACK_FAILURE_PHASES = new Set([
  'token-transport', 'token-timeout', 'token-response', 'identity-input', 'access-token',
  'access-token-format', 'access-token-audience', 'access-token-issuer',
  'access-token-expired', 'access-token-key', 'access-token-signature',
  'access-token-algorithm', 'access-token-client', 'access-token-subject',
  'access-token-grant', 'access-token-timestamps',
  'id-token', 'id-token-audience', 'id-token-issuer',
  'id-token-expired', 'id-token-key', 'id-token-signature',
  'id-token-algorithm', 'id-claims', 'token-binding',
  'principal-storage', 'session',
]);

export const CALLBACK_FAILURE_PHASE_HEADER = 'X-Logbook-Auth-Failure-Phase';

export function isCallbackFailurePhase(value) {
  return CALLBACK_FAILURE_PHASES.has(value);
}

export const AUTH_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/** Standalone page of the auth Workers. Callers pass fixed texts only: never a
 * callback URL, provider message, cookie, code or state. It loads no resource
 * and no script. */
export function authPage(title, message, detail = '') {
  return `<!doctype html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title} – TheLogBook</title>
<style>
:root { color-scheme: dark; font-family: system-ui, sans-serif; background: #000; color: #f5f5f5; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; }
main { box-sizing: border-box; width: min(100%, 30rem); padding: max(1.5rem, env(safe-area-inset-top)) max(1.5rem, env(safe-area-inset-right)) max(1.5rem, env(safe-area-inset-bottom)) max(1.5rem, env(safe-area-inset-left)); }
.brand { font-size: 2rem; font-weight: 800; margin: 0 0 1.5rem; }
h1 { font-size: 1.375rem; line-height: 1.3; }
p { line-height: 1.5; }
.diagnostic { font-size: .875rem; overflow-wrap: anywhere; }
a { display: grid; place-items: center; min-height: 44px; margin-top: 1.5rem; padding: .5rem 1rem; border: 1px solid currentColor; border-radius: .875rem; color: inherit; text-align: center; font-weight: 600; }
a:focus-visible { outline: 2px solid currentColor; outline-offset: 3px; }
</style>
</head>
<body><main><p class="brand">TheLogBook</p><h1>${title}</h1><p>${message}</p>${detail}<a href="/">Torna a TheLogBook</a></main></body>
</html>`;
}

/** Only a browser navigation gets a page; machine clients keep the original
 * failure response. */
function isFailedNavigation(request, response) {
  const acceptsHtml = (request.headers.get('accept') ?? '').split(',').some(value =>
    value.trim().split(';')[0].toLowerCase() === 'text/html');
  return request.method === 'GET' && (request.headers.get('sec-fetch-mode') === 'navigate' || acceptsHtml)
    && response.status >= 400 && response.status <= 599;
}

function failurePage(response, html) {
  // A failed private response cannot carry browser session effects into this page.
  if (response.body) void response.body.cancel().catch(() => {});
  return new Response(html, { status: response.status, headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'X-Robots-Tag': 'noindex, nofollow',
    'Content-Security-Policy': AUTH_PAGE_CSP,
  } });
}

export function presentLoginCallbackFailure(request, response) {
  if (!isFailedNavigation(request, response)) return response;
  const phase = response.status === 503 ? response.headers.get(CALLBACK_FAILURE_PHASE_HEADER) : null;
  const diagnostic = isCallbackFailurePhase(phase)
    ? '<p class="diagnostic">Codice da comunicare se chiedi assistenza: ' + phase + '</p>' : '';
  const message = response.status === 429
    ? 'Troppi tentativi ravvicinati. Attendi qualche minuto, poi torna a TheLogBook e riprova.'
    : 'Non è stato possibile completare l’accesso. I dati del diario non sono stati modificati. Torna a TheLogBook e riprova.';
  return failurePage(response, authPage('Accesso non completato', message, diagnostic));
}

/** The irreversible request may have been recorded before the answer failed:
 * the page never says that it did not start. */
export function presentDeletionCallbackFailure(request, response) {
  return isFailedNavigation(request, response) ? failurePage(response, authPage('Eliminazione non confermata',
    'Non è certo che la richiesta di eliminare l’account sia partita. Torna a TheLogBook e controlla lo stato dell’eliminazione prima di riprovare.')) : response;
}
