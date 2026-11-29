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
    if (PUBLIC_D1_ROUTES.includes(url.pathname) && env?.D1_GATEWAY_ENABLED !== 'enabled') {
      return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    return routeCandidateFirstPartyApi(request, {
      APP_ORIGIN: env?.APP_ORIGIN,
      KINDE_HTTP: env?.KINDE_HTTP,
      D1_API: env?.D1_API,
    });
  },
};
