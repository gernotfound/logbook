// First-party boundary for the staged Kinde/D1 cutover. Its callers
// must be deliberately enabled in the frontend Worker configuration after GO.
// Never fall back to Static Assets for recognized API paths.
import { edgeOAuthRateBucket, edgeSessionRateKey, OAUTH_RATE_BUCKET_HEADER } from './auth/oauth-rate-bucket.mjs';
import { CANDIDATE_PILOT_ATTESTATION_PATH, CANDIDATE_PILOT_RECHECK_HEADER, CANDIDATE_PILOT_RECHECK_VALUE, PUBLIC_FITNESS_ATTESTATION_PATH, PUBLIC_FITNESS_RECHECK_VALUE, candidateApiRoutePolicy, requiresCandidatePilotAdmission } from './api-route-policy.mjs';
import { KINDE_DELETION_WEBHOOK_PATH, MAX_KINDE_WEBHOOK_BYTES } from './auth/kinde-deletion-webhook.mjs';
import { INVITE_HEADER, INVITE_PATH } from './auth/invite-codes.mjs';
import { readKindeEntryShortcut } from './auth/kinde-entry-navigation.mjs';

const KINDE_ROUTES = new Map([
  [INVITE_PATH, 'POST'],
  ['/api/auth/kinde/start', 'POST'],
  ['/api/auth/kinde/register', 'POST'],
  ['/api/auth/kinde/callback', 'GET'],
  ['/api/auth/kinde/transfer/status', 'POST'],
  ['/api/auth/kinde/deletion/start', 'POST'],
  ['/api/auth/kinde/deletion/callback', 'GET'],
  ['/api/auth/kinde/deletion/status', 'GET'],
  [KINDE_DELETION_WEBHOOK_PATH, 'POST'],
  ['/api/auth/session', 'POST'],
  ['/api/auth/logout', 'POST'],
]);
const MAX_CALLBACK_QUERY_BYTES = 4_096;
const PILOT_PREFLIGHT_TIMEOUT_MS = 10_000;
const FORWARDED = [
  'accept', 'accept-language', 'content-type', 'cookie', 'origin',
  'sec-fetch-site', 'x-csrf-token',
];

function denied(status) {
  return new Response(null, { status, headers: {
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
  } });
}

function configuredOrigin(env) {
  if (typeof env?.APP_ORIGIN !== 'string') return false;
  try {
    const url = new URL(env.APP_ORIGIN);
    return url.protocol === 'https:' && url.origin === env.APP_ORIGIN
      && url.pathname === '/' && !url.username && !url.password && !url.port;
  } catch { return false; }
}

function permittedRoute(path) {
  if (path === KINDE_DELETION_WEBHOOK_PATH) return {
    binding: 'KINDE_HTTP', method: 'POST', maxBodyBytes: MAX_KINDE_WEBHOOK_BYTES,
  };
  if (KINDE_ROUTES.has(path)) return { binding: 'KINDE_HTTP', method: KINDE_ROUTES.get(path), maxBodyBytes: 0 };
  const policy = candidateApiRoutePolicy(path);
  if (policy?.public === true && Number.isSafeInteger(policy.maxBodyBytes)
    && policy.maxBodyBytes >= 0) return { binding: 'D1_API', method: 'POST', maxBodyBytes: policy.maxBodyBytes };
  return null;
}

// An edge route must never be enough to grant fitness. The service binding
// must return the exact 204 pilot witness after checking the *current* Kinde
// session and independent Recovery. No document body is sent during preflight.
async function requireCandidateAdmissionWitness(request, env, service, path, headers, admissionPath) {
  const pilotHeaders = new Headers();
  for (const key of ['origin', 'cookie', 'x-csrf-token', 'sec-fetch-site']) {
    const value = headers.get(key);
    if (value !== null) pilotHeaders.set(key, value);
  }
  pilotHeaders.set('x-original-route', path);
  if (request.signal.aborted) return denied(503);
  const controller = new AbortController();
  const expired = Symbol('pilot-preflight-timeout');
  let cancelRequest;
  const disconnected = new Promise(resolve => { cancelRequest = resolve; });
  const onDisconnect = () => { controller.abort(); cancelRequest(expired); };
  request.signal.addEventListener('abort', onDisconnect, { once: true });
  if (request.signal.aborted) onDisconnect();
  let timer;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => { controller.abort(); resolve(expired); }, PILOT_PREFLIGHT_TIMEOUT_MS);
  });
  try {
    const witness = await Promise.race([
      service.fetch(new Request(env.APP_ORIGIN + admissionPath, {
        method: 'POST', headers: pilotHeaders, redirect: 'manual', signal: controller.signal,
      })),
      deadline,
      disconnected,
    ]);
    if (witness === expired || !(witness instanceof Response)
      || controller.signal.aborted || witness.type === 'opaque'
      || witness.type === 'opaqueredirect' || witness.type === 'error') return denied(503);
    if ([401, 403, 429].includes(witness.status)) return denied(witness.status);
    const directives = witness.headers.get('cache-control')?.toLowerCase().split(',') ?? [];
    if (witness.status !== 204 || witness.body !== null
      || witness.headers.has('set-cookie') || witness.headers.has('location')
      || (witness.headers.get('content-length') !== null
        && witness.headers.get('content-length') !== '0')
      || !directives.some(value => value.trim() === 'no-store')) return denied(503);
    return null;
  } catch { return denied(503); }
  finally {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', onDisconnect);
    controller.abort();
  }
}

/**
 * Candidate service-binding gateway; it does not create identity, grant consent,
 * decrypt an ADK or acknowledge a journal. Private Workers independently check
 * AuthGate, CSRF, owner, consent and D1. Public D1_API binding must be
 * separately approved and verified; this module alone grants no cutover.
 *
 * OAuth callbacks arrive from Kinde's 303; the separate signed webhook POST
 * is cross-origin and carries no browser credentials or trusted metadata.
 * All other POSTs require the same-origin browser boundary.
 * Redirects are handled by the browser, never followed by this Worker with
 * cookies, and unrecognized paths cannot be rewritten to the SPA shell.
 */
async function routeFirstPartyCandidate(request, env, { enforcePublicSessionLimit = false, admission = null } = {}) {
  let url;
  try { url = new URL(request.url); } catch { return denied(404); }
  const route = permittedRoute(url.pathname);
  if (!route) return denied(404);
  if (request.method !== route.method) return denied(405);
  if (!configuredOrigin(env) || url.origin !== env.APP_ORIGIN
    || url.hash || request.bodyUsed) return denied(503);

  const callback = url.pathname === '/api/auth/kinde/callback'
    || url.pathname === '/api/auth/kinde/deletion/callback';
  if ((!callback && readKindeEntryShortcut(url, request.headers.has('x-logbook-guest-transfer-intent')) === undefined)
    || (callback && url.search.length > MAX_CALLBACK_QUERY_BYTES)
    || (callback && request.body !== null)) return denied(400);
  if (request.method === 'POST' && url.pathname !== KINDE_DELETION_WEBHOOK_PATH
    && (request.headers.get('origin') !== env.APP_ORIGIN
      || (request.headers.has('sec-fetch-site')
        && request.headers.get('sec-fetch-site') !== 'same-origin'))) return denied(403);

  const declared = request.headers.get('content-length');
  if (declared !== null) {
    if (!/^\d+$/.test(declared) || Number(declared) > route.maxBodyBytes) return denied(413);
  }
  const service = env[route.binding];
  if (!service || typeof service.fetch !== 'function') return denied(503);

  // The public ingress consumes its own network budget before calling
  // Kinde. AuthGate still checks the private session and its per-cookie limit.
  if (enforcePublicSessionLimit && (url.pathname === '/api/auth/session'
    || url.pathname === '/api/auth/kinde/transfer/status')) {
    const limiter = env.SESSION_RATE_LIMITER;
    if (typeof limiter?.limit !== 'function') return denied(503);
    try {
      const result = await limiter.limit({ key: await edgeSessionRateKey(request) });
      if (result?.success === false) return denied(429);
      if (result?.success !== true) return denied(503);
    } catch { return denied(503); }
  }

  // Only the fields required by the candidate Workers cross the service
  // boundary. User-controlled x-original-*, Authorization and forwarded-host
  // headers must not become trusted metadata inside a private Worker.
  const headers = new Headers();
  for (const key of url.pathname === KINDE_DELETION_WEBHOOK_PATH ? ['content-type'] : FORWARDED) {
    const value = request.headers.get(key);
    if (value !== null) headers.set(key, value);
  }
  if (['/api/auth/kinde/start', '/api/auth/kinde/register',
    '/api/auth/kinde/transfer/status'].includes(url.pathname)) {
    const transfer = request.headers.get('x-logbook-guest-transfer-intent');
    if (transfer !== null) headers.set('x-logbook-guest-transfer-intent', transfer);
  }
  if (url.pathname === INVITE_PATH) {
    const code = request.headers.get(INVITE_HEADER);
    if (code !== null) headers.set(INVITE_HEADER, code);
  }
  if (url.pathname === '/api/auth/kinde/deletion/status') {
    const binding = request.headers.get('x-logbook-deletion-receipt-binding');
    if (binding !== null) headers.set('x-logbook-deletion-receipt-binding', binding);
  }
  if (admission && route.binding === 'D1_API' && requiresCandidatePilotAdmission(url.pathname)) {
    const rejected = await requireCandidateAdmissionWitness(request, env, service, url.pathname, headers,
      admission === PUBLIC_FITNESS_RECHECK_VALUE ? PUBLIC_FITNESS_ATTESTATION_PATH : CANDIDATE_PILOT_ATTESTATION_PATH);
    if (rejected) return rejected;
    // The preflight is not a lasting grant. The private D1 handler must
    // independently recheck session, consent and Recovery on the real request.
    if (request.bodyUsed || request.signal.aborted) return denied(503);
    // Do not forward any browser-supplied version of this marker. It creates
    // only an obligation to check AuthGate again at D1, never authorization.
    headers.set(CANDIDATE_PILOT_RECHECK_HEADER, admission);
  }
  let response;
  try {
    if (callback || url.pathname === INVITE_PATH || url.pathname === '/api/auth/kinde/start'
      || url.pathname === '/api/auth/kinde/register'
      || url.pathname === '/api/auth/kinde/deletion/start'
      || url.pathname === '/api/auth/kinde/deletion/status'
      || url.pathname === KINDE_DELETION_WEBHOOK_PATH) {
      // Only this gateway may set the private rate bucket. The allowlist
      // above already dropped any client version of that header.
      const bucket = await edgeOAuthRateBucket(request);
      if (bucket) headers.set(OAUTH_RATE_BUCKET_HEADER, bucket);
    }
    response = await service.fetch(new Request(request, {
      headers, redirect: 'manual',
    }));
  } catch { return denied(503); }
  if (!(response instanceof Response) || response.type === 'opaque'
    || response.type === 'opaqueredirect' || response.type === 'error') return denied(503);
  // Auth responses (including multiple Set-Cookie headers and OAuth 303)
  // pass through intact; never buffer, parse or cache a sensitive body.
  const directives = response.headers.get('cache-control')?.toLowerCase().split(',') ?? [];
  if (!directives.some(value => value.trim() === 'no-store')) return denied(502);
  // The fitness Worker may return data or an error, never control browser
  // authentication state or navigation. Kinde alone owns those responses.
  if (route.binding === 'D1_API' && (response.headers.has('set-cookie')
    || response.headers.has('location') || (response.status >= 300 && response.status < 400))) {
    return denied(502);
  }
  return response;
}

/**
 * Private synthetic candidate transport used by internal isolated fixtures.
 * It cannot publish routes: the sole deployed frontend entrypoint uses the
 * strict public-admission variant below; the reviewed release mode controls ingress.
 */
export function routeCandidateFirstPartyApi(request, env, options = {}) {
  return routeFirstPartyCandidate(request, env, {
    enforcePublicSessionLimit: options.enforcePublicSessionLimit === true,
    admission: null,
  });
}

/** Owner-only transport for synthetic pilot regressions, not public ingress. */
export function routePilotAdmittedFirstPartyApi(request, env, options = {}) {
  return routeFirstPartyCandidate(request, env, {
    enforcePublicSessionLimit: options.enforcePublicSessionLimit === true,
    admission: CANDIDATE_PILOT_RECHECK_VALUE,
  });
}

/** Public account admission uses a version-distinct private witness. The
 * public ingress selects this path only through the reviewed release mode. */
export function routePublicFitnessFirstPartyApi(request, env, options = {}) {
  return routeFirstPartyCandidate(request, env, {
    enforcePublicSessionLimit: options.enforcePublicSessionLimit === true,
    admission: PUBLIC_FITNESS_RECHECK_VALUE,
  });
}
