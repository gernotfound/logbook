import { routeCandidateFirstPartyApi } from './first-party-api-candidate.mjs';
import { PUBLIC_D1_ROUTES } from './public-d1-route-list.mjs';

// Only explicitly reviewed paths can reach the appropriate private Worker.
// No wildcard, asset fallback or legacy Firebase /__/auth/* proxy is allowed.
const KINDE_AUTH_ROUTES = new Set([
  '/api/auth/kinde/start',
  '/api/auth/kinde/callback',
  '/api/auth/session',
  '/api/auth/logout',
]);
const FIRST_PARTY_ROUTES = new Set([...KINDE_AUTH_ROUTES, ...PUBLIC_D1_ROUTES]);
const UID = /^k_[A-Za-z0-9_-]{43}$/;
const HASH = /^[0-9a-f]{64}$/;

async function authorizedTestOwner(request, env) {
  if (!env?.KINDE_HTTP || typeof env.KINDE_HTTP.fetch !== 'function'
    || !HASH.test(env.D1_TEST_OWNER_SHA256 ?? '')
    || typeof env.D1_TEST_EXPIRES_AT !== 'string'
    || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(env.D1_TEST_EXPIRES_AT)) return false;
  const expiry = Date.parse(env.D1_TEST_EXPIRES_AT);
  if (!Number.isFinite(expiry) ||
    new Date(expiry).toISOString().replace('.000Z', 'Z') !== env.D1_TEST_EXPIRES_AT) return false;
  const remaining = expiry - Date.now();
  if (!Number.isFinite(remaining) || remaining <= 0 || remaining > 7 * 24 * 60 * 60 * 1000) return false;
  try {
    const response = await env.KINDE_HTTP.fetch(new Request(env.APP_ORIGIN + '/api/auth/session', {
      method: 'POST', redirect: 'manual', headers: {
        origin: env.APP_ORIGIN,
        'sec-fetch-site': 'same-origin',
        'x-logbook-owner-preflight': '1',
        cookie: request.headers.get('cookie') ?? '',
      },
    }));
    if (!(response instanceof Response) || response.status !== 200
      || response.headers.get('cache-control')?.toLowerCase().split(',').some(x => x.trim() === 'no-store') !== true
      || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')
      || response.headers.has('set-cookie') || response.headers.has('location')) return false;
    const session = await response.json();
    if (!session || session.authenticated !== true || session.emailVerified !== true
      || typeof session.uid !== 'string' || !UID.test(session.uid)
      || !Number.isSafeInteger(session.fenceEpoch)
      || session.fenceEpoch < 1 || !Number.isSafeInteger(session.healthConsentRevision)
      || session.healthConsentRevision < 0) return false;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(session.uid));
    const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    return hash === env.D1_TEST_OWNER_SHA256;
  } catch { return false; }
}

export default {
  async fetch(request, env) {
    let url;
    try { url = new URL(request.url); } catch { return new Response(null, {
      status: 404, headers: { 'Cache-Control': 'no-store' },
    }); }
    if (!FIRST_PARTY_ROUTES.has(url.pathname)) return new Response(null, {
      status: 404, headers: { 'Cache-Control': 'no-store' },
    });
    // The public Static Assets release is automatic after an approved main
    // merge. Shipping a reviewed binding must not itself activate health APIs.
    // An anonymous wrong-method probe must not reveal newly enabled D1 routes.
    if (PUBLIC_D1_ROUTES.includes(url.pathname)
      && (env?.D1_GATEWAY_ENABLED !== 'enabled' || request.method !== 'POST')) {
      return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    return routeCandidateFirstPartyApi(request, {
      APP_ORIGIN: env?.APP_ORIGIN,
      KINDE_HTTP: env?.KINDE_HTTP,
      D1_API: env?.D1_API,
      authorizeD1: candidate => authorizedTestOwner(candidate, env),
    });
  },
};
