import publicFitnessCutover from '../config/public-fitness-cutover.json' with { type: 'json' };
import { routePublicFitnessFirstPartyApi } from './first-party-api-candidate.mjs';
import { PUBLIC_D1_ROUTES } from './public-d1-route-list.mjs';
import { presentDeletionCallbackFailure, presentLoginFailure } from './auth/kinde-callback-failure.mjs';

// Only explicitly reviewed paths can reach the appropriate private Worker.
// No wildcard, asset fallback or /__/auth/* proxy is allowed.
const KINDE_AUTH_ROUTES = new Set([
  '/api/auth/invite',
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

// Opened by the browser itself, not by a fetch: their failure would be shown raw.
const LOGIN_NAVIGATIONS = new Set([
  '/api/auth/kinde/start',
  '/api/auth/kinde/register',
  '/api/auth/kinde/callback',
]);

// One mode, chosen by the reviewed source; no browser header or runtime
// environment flag can select it.
export function createPublicAuthProxy({ fitnessEnabled = false } = {}) {
  return {
    async fetch(request, env) {
      let url;
      try { url = new URL(request.url); } catch { return new Response(null, {
        status: 404, headers: { 'Cache-Control': 'no-store' },
      }); }
      if (!FIRST_PARTY_ROUTES.has(url.pathname)) return new Response(null, {
        status: 404, headers: { 'Cache-Control': 'no-store' },
      });
      // A prepared private v2 proof does not open the public gateway. Once
      // the coordinated release is selected, the private checks still apply.
      if (fitnessEnabled !== true && PUBLIC_D1_ROUTES.includes(url.pathname)) {
        return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
      }
      const response = await routePublicFitnessFirstPartyApi(request, {
        APP_ORIGIN: env?.APP_ORIGIN,
        KINDE_HTTP: env?.KINDE_HTTP,
        D1_API: env?.D1_API,
        SESSION_RATE_LIMITER: env?.SESSION_RATE_LIMITER,
      }, { enforcePublicSessionLimit: true });
      if (LOGIN_NAVIGATIONS.has(url.pathname)) return presentLoginFailure(request, response);
      if (url.pathname === '/api/auth/kinde/deletion/callback') return presentDeletionCallbackFailure(request, response);
      return response;
    },
  };
}

export default createPublicAuthProxy({ fitnessEnabled: publicFitnessCutover.mode === 'fitness' });
