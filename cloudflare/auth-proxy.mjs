import { routePublicFitnessFirstPartyApi } from './first-party-api-candidate.mjs';
import { PUBLIC_D1_ROUTES } from './public-d1-route-list.mjs';

// Only explicitly reviewed paths can reach the appropriate private Worker.
// No wildcard, asset fallback or legacy Firebase /__/auth/* proxy is allowed.
const KINDE_AUTH_ROUTES = new Set([
  '/api/auth/kinde/start',
  '/api/auth/kinde/register',
  '/api/auth/kinde/callback',
  '/api/auth/kinde/transfer/status',
  '/api/auth/kinde/deletion/start',
  '/api/auth/kinde/deletion/callback',
  '/api/auth/kinde/deletion/status',
  '/api/auth/kinde/deletion/event',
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
    // The owner-only test authorization is retired. All fitness routes stay
    // unreachable until the coordinated public fitness cutover; the v2
    // private account admission proof alone does not publish these routes.
    if (PUBLIC_D1_ROUTES.includes(url.pathname)) {
      return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    return routePublicFitnessFirstPartyApi(request, {
      APP_ORIGIN: env?.APP_ORIGIN,
      KINDE_HTTP: env?.KINDE_HTTP,
      D1_API: env?.D1_API,
      SESSION_RATE_LIMITER: env?.SESSION_RATE_LIMITER,
    }, { enforcePublicSessionLimit: true });
  },
};
