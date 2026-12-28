import { readOpenRecoveryGeneration } from '../recovery/independent-owner-fence.mjs';
import { requireIndependentAccountAccess } from '../recovery/account-erasure-denials.mjs';
import { confirmKindeManualErasure } from '../jobs/kinde-manual-erasure-confirmation.mjs';
import { AUTH_PAGE_CSP, authPage } from './kinde-callback-failure.mjs';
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

async function verifiedDeletionClaims(request, env, generation) {
  const { status, claims, recoveryGeneration } = await fetchPrivateAuthGate(env.AUTH_GATE, new Request(INTERNAL_AUTH, {
    method: 'POST', signal: request.signal, headers: {
      origin: env.APP_ORIGIN, 'x-original-method': 'POST',
      'x-original-route': '/v1/account/deletion/start',
      cookie: request.headers.get('cookie') ?? '',
      'x-csrf-token': request.headers.get('x-csrf-token') ?? '',
    },
  }));
  if (status < 200 || status >= 300) return null;
  if (recoveryGeneration !== generation) throw new Error('unproven-deletion-generation');
  return claims?.authenticated === true && claims.csrfVerified === true
    && claims.rateGatePassed === true && typeof claims.emailVerified === 'boolean'
    && UID.test(claims.uid) && Number.isSafeInteger(claims.fenceEpoch) && claims.fenceEpoch >= 1
    && HASH.test(claims.sessionHash) ? claims : null;
}

/**
 * Private, opt-in handler of a confirmed UI action. Keep the Recovery
 * gate on both sides of OAuth start before releasing the redirect or its
 * JSON equivalent to the browser.
 * @param {Request} request
 * @param {any} env
 * @param {ReturnType<typeof import('./kinde-oauth-flow.mjs').createKindeDeletionOAuthFlow>} flow
 */
export async function handleKindeManualDeletion(request, env, flow) {
  const generation = externalGeneration(env);
  if (generation === null || env.CF08_IDENTITY_RECOVERY_FENCE !== 'enabled' || !env.RECOVERY_DB || env.RECOVERY_DB === env.DB
    || typeof env.RECOVERY_DB.withSession !== 'function'
    || !env.AUTH_GATE || typeof env.AUTH_GATE.fetch !== 'function') return unavailable();
  try {
    if (new URL(request.url).pathname === DELETION_START_PATH) {
      await readOpenRecoveryGeneration(env.RECOVERY_DB, generation);
      const claims = await verifiedDeletionClaims(request, env, generation);
      if (!claims) return unavailable(403);
      await requireIndependentAccountAccess(env.RECOVERY_DB, claims.uid, generation);
      const target = await env.DB.withSession('first-primary').prepare(`
        SELECT target.uid FROM kinde_erasure_targets target
        JOIN auth_principals principal ON principal.uid = target.uid
        WHERE target.uid = ? AND principal.status = 'active' AND principal.auth_epoch = ?
      `).bind(claims.uid, claims.fenceEpoch).first();
      if (target?.uid !== claims.uid) return unavailable();
      const started = await flow.start(env.DB, request, claims, generation);
      if (started.status !== 303 && started.status !== 200) return started;
      await requireIndependentAccountAccess(env.RECOVERY_DB, claims.uid, generation);
      return started;
    }
    const result = await confirmKindeManualErasure(env.DB, env.RECOVERY_DB,
      flow.complete, request, generation);
    const accepted = result.outcome === 'accepted';
    if (!accepted && result.outcome !== 'pending') return unavailable(result.outcome === 'reauthentication-rejected' ? 403 : 503);
    const headers = new Headers({ 'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow' });
    headers.append('Set-Cookie', '__Host-logbook_session=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0');
    headers.append('Set-Cookie', '__Host-logbook_csrf=; Path=/; Secure; SameSite=Lax; Max-Age=0');
    headers.append('Set-Cookie', '__Host-logbook_delete_oauth=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0');
    const status = accepted ? 200 : 202;
    // The deletion is only starting: the page never says that it is finished.
    const title = accepted ? 'Stiamo eliminando il tuo account' : 'Richiesta di eliminazione ricevuta';
    const paragraphs = [
      accepted
        ? 'L’eliminazione dell’account e dei dati del diario salvati online è iniziata. Continua da sola anche se chiudi questa pagina: non serve ripetere la richiesta.'
        : 'L’eliminazione dell’account e dei dati del diario salvati online partirà da sola, anche se chiudi questa pagina: non serve ripetere la richiesta.',
      'Più tardi riapri TheLogBook su questo dispositivo, tocca «Stato dell’eliminazione» e poi «Controlla lo stato dell’eliminazione»: quando l’account risulta eliminato, viene cancellata anche la copia del diario rimasta qui.',
    ];
    if (request.headers.get('accept')?.split(',').some(value => value.split(';', 1)[0].trim() === 'text/html')) {
      headers.set('Content-Type', 'text/html; charset=utf-8');
      headers.set('Content-Security-Policy', AUTH_PAGE_CSP);
      return new Response(authPage(title, paragraphs), { status, headers });
    }
    return new Response([title + '.', ...paragraphs].join(' '), { status, headers });
  } catch { return unavailable(); }
}
