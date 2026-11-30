import { readOpenRecoveryGeneration } from '../recovery/independent-owner-fence.mjs';
import { requireIndependentAccountAccess } from '../recovery/account-erasure-denials.mjs';
import { confirmKindeManualErasure } from '../jobs/kinde-manual-erasure-confirmation.mjs';
import { fetchPrivateAuthGate } from './private-auth-gate-response.mjs';

export const DELETION_START_PATH = '/api/auth/kinde/deletion/start';
export const DELETION_CALLBACK_PATH = '/api/auth/kinde/deletion/callback';
const INTERNAL_AUTH = 'https://auth-gate.internal/__internal/authorize';
const UID = /^k_[A-Za-z0-9_-]{43}$/;
const HASH = /^[a-f0-9]{64}$/;

function unavailable(status = 503) {
  return Response.json({ error: 'account-deletion-unavailable' }, {
    status, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow' },
  });
}

function externalGeneration(env) {
  const pin = env.CF06_RECOVERY_GENERATION;
  if (typeof pin !== 'string' || !/^[1-9][0-9]*$/.test(pin)) return null;
  const number = Number(pin);
  return Number.isSafeInteger(number) ? number : null;
}

async function verifiedDeletionClaims(request, env) {
  const { status, claims } = await fetchPrivateAuthGate(env.AUTH_GATE, new Request(INTERNAL_AUTH, {
    method: 'POST', headers: {
      origin: env.APP_ORIGIN, 'x-original-method': 'POST',
      'x-original-route': '/v1/account/deletion/start',
      cookie: request.headers.get('cookie') ?? '',
      'x-csrf-token': request.headers.get('x-csrf-token') ?? '',
    },
  }));
  if (status < 200 || status >= 300) return null;
  return claims?.authenticated === true && claims.csrfVerified === true
    && claims.rateGatePassed === true && typeof claims.emailVerified === 'boolean'
    && UID.test(claims.uid) && Number.isSafeInteger(claims.fenceEpoch) && claims.fenceEpoch >= 1
    && HASH.test(claims.sessionHash) ? claims : null;
}

/**
 * Private, opt-in candidate for a confirmed UI action. The public gateway and
 * Kinde Worker manifest do not expose these paths or bind Recovery today.
 * Never send an OAuth redirect if the owner's encrypted provider target or
 * independently authorized recovery generation is not already readable.
 * @param {Request} request
 * @param {any} env
 * @param {ReturnType<typeof import('./kinde-oauth-flow.mjs').createKindeDeletionOAuthFlow>} flow
 */
export async function handleKindeManualDeletion(request, env, flow) {
  const generation = externalGeneration(env);
  if (generation === null || !env.RECOVERY_DB || env.RECOVERY_DB === env.DB
    || typeof env.RECOVERY_DB.withSession !== 'function'
    || !env.AUTH_GATE || typeof env.AUTH_GATE.fetch !== 'function') return unavailable();
  try {
    if (new URL(request.url).pathname === DELETION_START_PATH) {
      await readOpenRecoveryGeneration(env.RECOVERY_DB, generation);
      const claims = await verifiedDeletionClaims(request, env);
      if (!claims) return unavailable(403);
      await requireIndependentAccountAccess(env.RECOVERY_DB, claims.uid);
      const target = await env.DB.withSession('first-primary').prepare(`
        SELECT target.uid FROM kinde_erasure_targets target
        JOIN auth_principals principal ON principal.uid = target.uid
        WHERE target.uid = ? AND principal.status = 'active' AND principal.auth_epoch = ?
      `).bind(claims.uid, claims.fenceEpoch).first();
      if (target?.uid !== claims.uid) return unavailable();
      const started = await flow.start(env.DB, request, claims);
      if (started.status !== 303) return started;
      await readOpenRecoveryGeneration(env.RECOVERY_DB, generation);
      await requireIndependentAccountAccess(env.RECOVERY_DB, claims.uid);
      return started;
    }
    const result = await confirmKindeManualErasure(env.DB, env.RECOVERY_DB,
      flow.complete, request, generation);
    if (result.outcome !== 'accepted') return unavailable(result.outcome === 'reauthentication-rejected' ? 403 : 503);
    const headers = new Headers({ 'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow' });
    headers.append('Set-Cookie', '__Host-logbook_session=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0');
    headers.append('Set-Cookie', '__Host-logbook_csrf=; Path=/; Secure; SameSite=Lax; Max-Age=0');
    headers.append('Set-Cookie', '__Host-logbook_delete_oauth=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0');
    return new Response('Richiesta di cancellazione account acquisita. La cancellazione dei dati e dell’identità Kinde è ancora in elaborazione.',
      { status: 200, headers });
  } catch { return unavailable(); }
}
