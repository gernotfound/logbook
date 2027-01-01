// Private same-origin Kinde HTTP boundary reached only through the public
// frontend's OAuth/session-only service binding. Health APIs are not served
// here: consent, keys and sync belong to the private API Worker.
import { claimKindeOAuthSession, createKindeDeletionOAuthFlow, createKindeOAuthFlow, GUEST_REGISTRATION_HASH_CONTEXT } from './kinde-oauth-flow.mjs';
import { DELETION_CALLBACK_PATH, DELETION_START_PATH, handleKindeManualDeletion } from './kinde-manual-deletion-http.mjs';
import { DELETION_STATUS_PATH, readKindeDeletionStatus } from './kinde-deletion-status.mjs';
import { acceptKindeDeletionWebhook, KINDE_DELETION_WEBHOOK_PATH } from './kinde-deletion-webhook.mjs';
import { privateOAuthRateKey } from './oauth-rate-bucket.mjs';
import { enterInvite, INVITE_PATH } from './invite-codes.mjs';
import { readKindeEntryShortcut } from './kinde-entry-navigation.mjs';
import { fetchPrivateAuthGate } from './private-auth-gate-response.mjs';
import { hashSessionSecret, readSessionCookie } from './session-gate.mjs';
import logoutWorker from '../api/logout-worker.mjs';
import { strictlyEmptyPost } from '../http/strict-empty-post.mjs';
import { D1_NOW_MS } from '../sql/d1-time.mjs';
import { createKindeErasureKeyring } from '../jobs/kinde-erasure-keyring.mjs';
import { createKindeErasureTargetWriter } from '../jobs/kinde-erasure-target-store.mjs';
import { requirePinnedIdentityRecoveryAccess, requirePinnedIdentityRecoveryReady } from '../recovery/account-erasure-denials.mjs';

const ROUTES = new Map([
  [INVITE_PATH, 'POST'],
  ['/api/auth/kinde/start', 'POST'],
  ['/api/auth/kinde/register', 'POST'],
  ['/api/auth/kinde/callback', 'GET'],
  ['/api/auth/kinde/transfer/status', 'POST'],
  ['/api/auth/session', 'POST'],
  ['/api/auth/logout', 'POST'],
  [DELETION_START_PATH, 'POST'],
  [DELETION_CALLBACK_PATH, 'GET'],
  [DELETION_STATUS_PATH, 'GET'],
  [KINDE_DELETION_WEBHOOK_PATH, 'POST'],
]);
const INTERNAL_AUTH = 'https://auth-gate.internal/__internal/authorize';
const UID = /^k_[A-Za-z0-9_-]{43}$/;
const HASH = /^[a-f0-9]{64}$/;

function json(error, status, extraHeaders = {}) {
  return Response.json({ error }, { status, headers: {
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow',
    ...extraHeaders,
  } });
}

function sameOrigin(request, origin) {
  if (request.headers.get('origin') !== origin) return false;
  const fetchSite = request.headers.get('sec-fetch-site');
  return fetchSite === null || fetchSite === 'same-origin';
}

function originConfiguration(env) {
  if (typeof env?.APP_ORIGIN !== 'string') return false;
  try {
    const url = new URL(env.APP_ORIGIN);
    return url.protocol === 'https:' && url.origin === env.APP_ORIGIN
      && !url.username && !url.password && !url.port;
  } catch { return false; }
}

function validateClaims(claims) {
  return !!claims && typeof claims === 'object' && !Array.isArray(claims)
    && claims.authenticated === true && claims.rateGatePassed === true
    && typeof claims.emailVerified === 'boolean' && UID.test(claims.uid)
    && Number.isSafeInteger(claims.fenceEpoch) && claims.fenceEpoch >= 1
    && Number.isSafeInteger(claims.healthConsentRevision)
    && claims.healthConsentRevision >= 0
    && typeof claims.sessionHash === 'string' && HASH.test(claims.sessionHash);
}

async function optionalErasureEnrollment(env) {
  if (env.CF06_DELETION_ENROLLMENT_ENABLED !== 'enabled') return null;
  return createKindeErasureTargetWriter(await createKindeErasureKeyring(env.KINDE_ISSUER, env, true));
}

// A 401 alone cannot authorize deletion of a workout. Only the exact revoked
// credential pair with D1's replacement marker receives this cleanup hint.
async function sessionSuperseded(request, env) {
  const session = readSessionCookie(request.headers.get('cookie'));
  const csrf = request.headers.get('x-csrf-token');
  if (!session || !csrf) return null;
  try {
    const [sessionHash, csrfHash] = await Promise.all([hashSessionSecret(session), hashSessionSecret(csrf)]);
    const row = await env.DB.withSession('first-primary').prepare(`
      SELECT t.uid FROM auth_sessions t JOIN auth_principals p ON p.uid = t.uid
      WHERE t.token_hash = ? AND t.csrf_hash = ? AND t.superseded_by_login = 1
        AND t.revoked_at_ms IS NOT NULL AND p.status = 'active' AND t.auth_epoch = p.auth_epoch
    `).bind(sessionHash, csrfHash).first();
    if (!UID.test(row?.uid ?? '')) return null;
    await requirePinnedIdentityRecoveryAccess(env, row.uid);
    // Bind cleanup to the former owner without publishing identity on a denial.
    const proof = await crypto.subtle.digest('SHA-256', new TextEncoder()
      .encode('logbook:workout-replacement:v1:user:' + row.uid + ':' + csrfHash));
    return Array.from(new Uint8Array(proof), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch { return null; }
}

function cookieForClaimedSession(header, claimedCookies) {
  const kept = typeof header === 'string' && header !== ''
    ? header.split(';').map(part => part.trim()).filter(part =>
      part !== ''
      && !part.startsWith('__Host-logbook_session=')
      && !part.startsWith('__Host-logbook_csrf='))
    : [];
  return [...kept, ...claimedCookies.map(value => value.split(';')[0])].join('; ');
}

async function sessionStatus(request, env) {
  if (!env.AUTH_GATE || typeof env.AUTH_GATE.fetch !== 'function') return json('unavailable', 503);
  try {
    let cookie = request.headers.get('cookie') ?? '';
    let claimedCookies = null;
    if ((cookie.includes('__Host-logbook_oauth_claim=')
      || cookie.includes('__Host-logbook_oauth_p'))
      && env.DB && typeof env.DB.withSession === 'function') {
      claimedCookies = await claimKindeOAuthSession(env.DB, request, async uid => {
        await requirePinnedIdentityRecoveryAccess(env, uid);
      });
      if (claimedCookies) {
        // Logout leaves the previous session cookies in the browser. AuthGate
        // accepts only one session cookie, so the claimed pair must replace them.
        cookie = cookieForClaimedSession(cookie, claimedCookies);
      }
    }
    const { status, claims } = await fetchPrivateAuthGate(env.AUTH_GATE, new Request(INTERNAL_AUTH, {
      method: 'POST', signal: request.signal,
      headers: {
        origin: env.APP_ORIGIN,
        'x-original-method': 'POST',
        'x-original-route': '/v1/consent/status',
        cookie,
      },
    }));
    if (status < 200 || status >= 300) {
      const superseded = status === 401 ? await sessionSuperseded(request, env) : null;
      return json(status === 401 || status === 403
        ? 'unauthorized' : status === 429 ? 'rate-limited' : 'unavailable',
      [401, 403, 429].includes(status) ? status : 503,
      superseded ? { 'x-logbook-session-superseded': superseded } : {});
    }
    // Identity status reflects the gate; fitness permissions are enforced elsewhere.
    if (!validateClaims(claims)) return json('unavailable', 503);
    await requirePinnedIdentityRecoveryAccess(env, claims.uid);
    const headers = new Headers({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    if (claimedCookies) {
      headers.set('x-logbook-session-claimed', '1');
      for (const value of claimedCookies) headers.append('Set-Cookie', value);
      headers.append('Set-Cookie', '__Host-logbook_oauth_claim=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0');
      for (const part of cookie.split(';')) {
        const name = part.trim().split('=')[0];
        if (/^__Host-logbook_oauth_p[1-9][0-9]*$/.test(name)) {
          headers.append('Set-Cookie', name + '=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0');
        }
      }
    }
    return Response.json({
      authenticated: true, uid: claims.uid, emailVerified: claims.emailVerified,
      fenceEpoch: claims.fenceEpoch,
      healthConsentRevision: claims.healthConsentRevision,
    }, { headers });
  } catch { return json('unavailable', 503); }
}

async function guestTransferStatus(request, env) {
  const id = request.headers.get('x-logbook-guest-transfer-intent');
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) return json('invalid-transfer-intent', 400);
  if (!env.AUTH_GATE || typeof env.AUTH_GATE.fetch !== 'function'
    || !env.DB || typeof env.DB.withSession !== 'function') return json('unavailable', 503);
  try {
    const { status, claims } = await fetchPrivateAuthGate(env.AUTH_GATE, new Request(INTERNAL_AUTH, {
      method: 'POST', signal: request.signal, headers: {
        origin: env.APP_ORIGIN, 'x-original-method': 'POST',
        'x-original-route': '/v1/auth/guest-transfer/status',
        cookie: request.headers.get('cookie') ?? '',
        'x-csrf-token': request.headers.get('x-csrf-token') ?? '',
      },
    }));
    if (status !== 200 || !validateClaims(claims) || claims.csrfVerified !== true) {
      return json(status === 401 ? 'unauthorized' : status === 429 ? 'rate-limited' : 'unavailable',
        status === 401 ? 401 : status === 429 ? 429 : status === 403 ? 403 : 503);
    }
    const digest = await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(GUEST_REGISTRATION_HASH_CONTEXT + id));
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    // The immutable binding, not the session, says which account this transfer
    // created: whoever left midway resumes it with an ordinary login.
    const row = await env.DB.withSession('first-primary').prepare(`
      SELECT 1 AS matched FROM auth_sessions t
      JOIN auth_principals p ON p.uid = t.uid
      JOIN kinde_guest_registration_bindings b ON b.uid = p.uid
      WHERE t.token_hash = ? AND t.uid = ? AND t.auth_epoch = ? AND t.auth_epoch = 1
        AND b.guest_transfer_hash = ?
        AND t.revoked_at_ms IS NULL AND p.status = 'active'
        AND p.auth_epoch = t.auth_epoch
        AND t.issued_at_ms <= ${D1_NOW_MS}
        AND t.idle_expires_at_ms > ${D1_NOW_MS}
        AND t.absolute_expires_at_ms > ${D1_NOW_MS}
    `).bind(claims.sessionHash, claims.uid, claims.fenceEpoch, hash).first();
    // A restored primary must not override a terminal independent denial.
    await requirePinnedIdentityRecoveryAccess(env, claims.uid);
    if (row?.matched !== 1) return json('transfer-attempt-not-matched', 409);
    return Response.json({ status: 'matched', uid: claims.uid, fenceEpoch: claims.fenceEpoch }, {
      headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow' },
    });
  } catch { return json('unavailable', 503); }
}

async function openInvite(request, env) {
  if (!env.AUTH_RATE_LIMITER || typeof env.AUTH_RATE_LIMITER.limit !== 'function'
    || !env.DB || typeof env.DB.withSession !== 'function') return json('unavailable', 503);
  try {
    const rate = await env.AUTH_RATE_LIMITER.limit({ key: privateOAuthRateKey(request) });
    if (rate?.success !== true) return json('rate-limited', 429);
    const cookie = await enterInvite(env.DB, request);
    if (cookie === null) return json('invite-rejected', 403);
    return new Response(null, { status: 204, headers: {
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow', 'Set-Cookie': cookie,
    } });
  } catch { return json('unavailable', 503); }
}

async function logout(request, env) {
  if (!env.AUTH_GATE || typeof env.AUTH_GATE.fetch !== 'function'
    || !env.DB || typeof env.DB.prepare !== 'function'
    || typeof env.DB.withSession !== 'function') return json('unavailable', 503);
  try {
    const delegated = new Request(env.APP_ORIGIN + '/v1/auth/logout', {
      method: 'POST',
      headers: {
        origin: env.APP_ORIGIN,
        cookie: request.headers.get('cookie') ?? '',
        'x-csrf-token': request.headers.get('x-csrf-token') ?? '',
      },
    });
    // Existing logout verifies the current principal epoch and session CSRF
    // using the private AuthGate, then the conditional D1 session revocation.
    // It is NOT a Kinde SSO logout and never purges the device vault.
    return await logoutWorker.fetch(delegated, {
      DB: env.DB, AUTH_GATE: env.AUTH_GATE, API_ORIGIN: env.APP_ORIGIN,
    });
  } catch { return json('unavailable', 503); }
}

/**
 * @param {{
 *  fetchImpl?: typeof fetch,
 *  keySet?: (header: import('jose').JWSHeaderParameters, token: import('jose').FlattenedJWSInput) => Promise<CryptoKey | Uint8Array>,
 * }} [dependencies]
 */
export function createKindeHttpHandler({ fetchImpl = fetch, keySet } = {}) {
  return async function fetchKindeHttp(request, env) {
    let url;
    try { url = new URL(request.url); } catch { return json('not-found', 404); }
    const expectedMethod = ROUTES.get(url.pathname);
    if (!expectedMethod) return json('not-found', 404);
    const deletion = url.pathname === DELETION_START_PATH || url.pathname === DELETION_CALLBACK_PATH
      || url.pathname === DELETION_STATUS_PATH;
    const webhook = url.pathname === KINDE_DELETION_WEBHOOK_PATH;
    if (deletion && env.CF06_MANUAL_DELETION_ENABLED !== 'enabled') return json('not-found', 404);
    if (webhook && env.CF06_KINDE_WEBHOOK_ENABLED !== 'enabled') return json('not-found', 404);
    if (request.method !== expectedMethod) return json('method-not-allowed', 405);
    if (!originConfiguration(env) || url.origin !== env.APP_ORIGIN || url.hash) {
      return json('unavailable', 503);
    }
    const callback = url.pathname === '/api/auth/kinde/callback' || url.pathname === DELETION_CALLBACK_PATH;
    const receiptStatus = url.pathname === DELETION_STATUS_PATH;
    if (!webhook && !callback && (readKindeEntryShortcut(url, request.headers.has('x-logbook-guest-transfer-intent')) === undefined
      || (request.headers.has('content-length')
        && request.headers.get('content-length') !== '0')
      || (receiptStatus
        ? ((request.headers.has('origin') && request.headers.get('origin') !== env.APP_ORIGIN)
          || (request.headers.has('sec-fetch-site')
            && request.headers.get('sec-fetch-site') !== 'same-origin'))
        : !sameOrigin(request, env.APP_ORIGIN)))) {
      return json('origin-or-input-rejected', 403);
    }
    if (callback && request.body !== null) return json('origin-or-input-rejected', 403);
    if (webhook && url.search !== '') return json('origin-or-input-rejected', 403);
    if (!callback && !webhook && request.body !== null) {
      if (!await strictlyEmptyPost(request)) return json('origin-or-input-rejected', 403);
      // All first-party POST routes require an actually empty body. Reconstruct the
      // request so downstream guards do not misread a drained stream as input.
      request = new Request(request.url, { method: 'POST', headers: request.headers });
    }

    if (webhook) {
      if (!env.AUTH_RATE_LIMITER || typeof env.AUTH_RATE_LIMITER.limit !== 'function') return json('unavailable', 503);
      try {
        const rate = await env.AUTH_RATE_LIMITER.limit({ key: privateOAuthRateKey(request) });
        if (rate?.success !== true) return json('rate-limited', 429);
        return await acceptKindeDeletionWebhook(request, env.DB, env.KINDE_ISSUER, keySet);
      } catch { return json('unavailable', 503); }
    }

    if (url.pathname === INVITE_PATH) return openInvite(request, env);
    if (url.pathname === '/api/auth/session') return sessionStatus(request, env);
    if (url.pathname === '/api/auth/kinde/transfer/status') return guestTransferStatus(request, env);
    if (url.pathname === '/api/auth/logout') return logout(request, env);

    if (url.pathname === DELETION_STATUS_PATH) {
      if (!env.AUTH_RATE_LIMITER || typeof env.AUTH_RATE_LIMITER.limit !== 'function') return json('unavailable', 503);
      try {
        const rate = await env.AUTH_RATE_LIMITER.limit({ key: privateOAuthRateKey(request) });
        if (rate?.success !== true) return json('rate-limited', 429);
        const pin = env.CF06_RECOVERY_GENERATION;
        return readKindeDeletionStatus(request, env.DB, env.RECOVERY_DB,
          typeof pin === 'string' && /^[1-9][0-9]*$/.test(pin) ? Number(pin) : null);
      } catch { return json('unavailable', 503); }
    }

    // OAuth must not create state or sessions without the private authorization boundary.
    if (!env.AUTH_GATE || typeof env.AUTH_GATE.fetch !== 'function'
      || !env.DB || typeof env.DB.withSession !== 'function'
      || !env.AUTH_RATE_LIMITER || typeof env.AUTH_RATE_LIMITER.limit !== 'function') {
      return json('unavailable', 503);
    }
    try {
      const configuration = {
        issuer: env.KINDE_ISSUER, clientId: env.KINDE_CLIENT_ID,
        clientSecret: env.KINDE_CLIENT_SECRET,
        apiAudience: env.KINDE_API_AUDIENCE,
        appOrigin: env.APP_ORIGIN,
      };
      const dependencies = {
        fetchImpl, keySet,
        rateLimit: async candidate => {
          // The private binding accepts only gateway-derived attribution.
          // An old gateway or a request without attribution uses its own cap.
          const limiter = await env.AUTH_RATE_LIMITER.limit({
            key: privateOAuthRateKey(candidate),
          });
          return limiter?.success === true;
        },
      };
      if (deletion) {
        const flow = createKindeDeletionOAuthFlow(configuration, {
          ...dependencies, requireRecoveryReady: () => requirePinnedIdentityRecoveryReady(env),
        });
        return handleKindeManualDeletion(request, env, flow);
      }
      const flow = createKindeOAuthFlow(configuration, {
        ...dependencies, ensureErasureTarget: await optionalErasureEnrollment(env),
        requireAccountAccess: async uid => { await requirePinnedIdentityRecoveryAccess(env, uid); },
        requireRecoveryReady: () => requirePinnedIdentityRecoveryReady(env),
      });
      return callback ? flow.complete(env.DB, request) : flow.start(env.DB, request);
    } catch { return json('unavailable', 503); }
  };
}

export default {
  fetch: createKindeHttpHandler(),
};
