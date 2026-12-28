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
 * and no script, so it repeats the tokens of public/appearance.css: a test
 * compares them. The layout is the one of the sign-in screen.
 * @param {string} title @param {string[]} paragraphs @param {string} [detail] */
export function authPage(title, paragraphs, detail = '') {
  return `<!doctype html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title} – TheLogBook</title>
<style>
:root { color-scheme: dark; font-family: ui-monospace, "SF Mono", Menlo, "Roboto Mono", Consolas, "DejaVu Sans Mono", monospace; letter-spacing: -0.05em; line-height: 1.5; background: #000000; color: #f5f5f5; -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body { margin: 0; }
main { box-sizing: border-box; width: min(100%, 29.5rem); margin: 0 auto; padding: calc(env(safe-area-inset-top, 0px) + 1.5rem) max(1rem, env(safe-area-inset-right, 0px)) max(1rem, env(safe-area-inset-bottom, 0px)) max(1rem, env(safe-area-inset-left, 0px)); text-align: center; }
.brand { margin: 0 0 1.25rem; color: #ffffff; font-size: 2.25rem; font-weight: 800; line-height: 1.25; }
.panel { padding: 1.5rem; border: 1px solid #3a3a3a; background: #080808; }
h1 { margin: 0; font-size: 1.25rem; line-height: 1.25; overflow-wrap: anywhere; }
p { margin: 0.875rem 0 0; color: #adadad; font-size: 0.875rem; }
.diagnostic { font-size: 0.8125rem; overflow-wrap: anywhere; }
a { box-sizing: border-box; display: flex; align-items: center; justify-content: center; min-height: 3.25rem; margin-top: 1.25rem; padding: 0.75rem; border: 1px solid #ffffff; color: #ffffff; font-size: 0.875rem; font-weight: 700; text-decoration: none; }
a:active { background: #1f1f1f; }
a:focus-visible { outline: 2px solid #ffffff; outline-offset: 2px; }
</style>
</head>
<body><main><p class="brand">TheLogBook</p><div class="panel"><h1>${title}</h1>${paragraphs.map(text => `<p>${text}</p>`).join('')}${detail}<a href="/">Torna a TheLogBook</a></div></main></body>
</html>`;
}

/** Only a browser navigation gets a page; machine clients keep the original
 * failure response. The sign-in form is a POST navigation. */
function isFailedNavigation(request, response) {
  const acceptsHtml = (request.headers.get('accept') ?? '').split(',').some(value =>
    value.trim().split(';')[0].toLowerCase() === 'text/html');
  return (request.method === 'GET' || request.method === 'POST') && (request.headers.get('sec-fetch-mode') === 'navigate' || acceptsHtml)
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

/** For every step the browser itself opens: the sign-in or registration form
 * and the return from Kinde. */
export function presentLoginFailure(request, response) {
  if (!isFailedNavigation(request, response)) return response;
  const phase = response.status === 503 ? response.headers.get(CALLBACK_FAILURE_PHASE_HEADER) : null;
  const diagnostic = isCallbackFailurePhase(phase)
    ? '<p class="diagnostic">Codice da comunicare se chiedi assistenza: ' + phase + '</p>' : '';
  const message = response.status === 429
    ? ['Troppi tentativi ravvicinati. Attendi qualche minuto, poi torna a TheLogBook e riprova.']
    : ['Non è stato possibile completare l’accesso. I dati del diario non sono stati modificati. Torna a TheLogBook e riprova.'];
  return failurePage(response, authPage('Accesso non completato', message, diagnostic));
}

/** The irreversible request may have been recorded before the answer failed:
 * the page never says that it did not start. */
export function presentDeletionCallbackFailure(request, response) {
  return isFailedNavigation(request, response) ? failurePage(response, authPage('Eliminazione non confermata',
    ['Non è certo che la richiesta di eliminare l’account sia partita. Torna a TheLogBook e controlla lo stato dell’eliminazione prima di riprovare.'])) : response;
}
