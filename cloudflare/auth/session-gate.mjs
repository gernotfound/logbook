// Private, read-only Auth service binding for the candidate D1 replica API.
// Only a future trusted Auth issuer may create/revoke these sessions.
// This Worker has no public route and cannot mint an identity on request.
import { acceptedLegalVersionsSql } from '../sql/accepted-legal-versions.mjs';
import { D1_NOW_MS } from '../sql/d1-time.mjs';
import { CANDIDATE_PILOT_ATTESTATION_PATH, PUBLIC_FITNESS_ATTESTATION_PATH, CANDIDATE_PILOT_RECHECK_VALUE, PUBLIC_FITNESS_RECHECK_VALUE, candidateApiRoutePolicy, requiresCandidatePilotAdmission } from '../api-route-policy.mjs';
import { requirePinnedIdentityRecoveryAccess } from '../recovery/account-erasure-denials.mjs';

export const SESSION_COOKIE = '__Host-logbook_session';
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const HASH = /^[a-f0-9]{64}$/;
const KINDE_UID = /^k_[A-Za-z0-9_-]{43}$/;
const PILOT_UID_CONTEXT = 'thelogbook:pilot-owner:v1:';
const FITNESS_SNAPSHOT_ROUTES = new Set(['/v1/sync/control', '/v1/sync/read', '/v1/sync/scan', '/v1/sync/online/page', '/v1/sync/online/status']);

function json(payload, status) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

// A 32-byte token has a canonical 43-character unpadded base64url encoding.
function canonicalToken(value) {
  if (typeof value !== 'string' || !TOKEN.test(value)) return false;
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '=');
    return binary.length === 32
      && btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '') === value;
  } catch {
    return false;
  }
}

export async function hashSessionSecret(value) {
  if (!canonicalToken(value)) throw new TypeError('invalid-auth-token');
  const raw = new TextEncoder().encode(value);
  const hashed = await crypto.subtle.digest('SHA-256', raw);
  return Array.from(new Uint8Array(hashed), byte => byte.toString(16).padStart(2, '0')).join('');
}

function cookieToken(header) {
  if (typeof header !== 'string' || header.length > 4096) return null;
  const found = header.split(';').map(part => part.trim())
    .filter(part => part.startsWith(SESSION_COOKIE + '='));
  if (found.length !== 1) return null;
  const token = found[0].slice(SESSION_COOKIE.length + 1);
  return canonicalToken(token) ? token : null;
}

function equalHash(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string'
    || !HASH.test(left) || !HASH.test(right)) return false;
  let difference = 0;
  for (let index = 0; index < 64; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

async function authorize(request, env) {
  const url = new URL(request.url);
  const pilot = url.pathname === CANDIDATE_PILOT_ATTESTATION_PATH;
  const publicFitness = url.pathname === PUBLIC_FITNESS_ATTESTATION_PATH;
  const witness = pilot || publicFitness;
  // Private service-binding callers can fold admission into identity
  // authorization. A v2 witness has a distinct path and version from v1.
  const initialPilot = request.headers.get('x-logbook-private-initial-pilot');
  if (initialPilot !== null && (witness || ![CANDIDATE_PILOT_RECHECK_VALUE, PUBLIC_FITNESS_RECHECK_VALUE].includes(initialPilot))) {
    return json({ error: 'unauthorized' }, 403);
  }
  const verifyPilot = witness || initialPilot !== null;
  const publicAdmission = publicFitness || initialPilot === PUBLIC_FITNESS_RECHECK_VALUE;
  if (request.method !== 'POST' || url.origin !== 'https://auth-gate.internal'
    || (url.pathname !== '/__internal/authorize' && !witness) || url.search !== ''
    || request.body !== null) return json({ error: 'not-found' }, 404);
  if (typeof env.API_ORIGIN !== 'string' || !/^https:\/\/[^/]+$/.test(env.API_ORIGIN)
    || request.headers.get('origin') !== env.API_ORIGIN
    || request.headers.get('x-original-method') !== 'POST') {
    return json({ error: 'unauthorized' }, 403);
  }
  const route = request.headers.get('x-original-route');
  const policy = candidateApiRoutePolicy(route);
  if (!policy || (verifyPilot && !requiresCandidatePilotAdmission(route))) {
    return json({ error: 'unauthorized' }, 403);
  }
  const identityOnly = policy.identityOnly;
  const token = cookieToken(request.headers.get('cookie'));
  if (!token) return json({ error: 'unauthorized' }, 401);
  if (!env.DB || typeof env.DB.withSession !== 'function'
    || !env.API_RATE_LIMITER || typeof env.API_RATE_LIMITER.limit !== 'function') {
    return json({ error: 'unavailable' }, 503);
  }

  // Current legal versions are a server-side authorization fence. An old
  // acceptance cannot enable sync merely because its original proof is intact.
  if (!identityOnly && (typeof env.CONSENT_PRIVACY_VERSION !== 'string'
    || typeof env.CONSENT_TERMS_VERSION !== 'string'
    || !/^[A-Za-z0-9._-]{1,32}$/.test(env.CONSENT_PRIVACY_VERSION)
    || !/^[A-Za-z0-9._-]{1,32}$/.test(env.CONSENT_TERMS_VERSION))) {
    return json({ error: 'unavailable' }, 503);
  }
  const tokenHash = await hashSessionSecret(token);
  // Per-location session budget remains independent of the public network
  // budget. The private routes still need authorization before touching D1.
  // Public reads cannot spend the writer quota. Receipt verification has
  // its own budget so recovery remains available after either sync bucket
  // fills. All private checks for a route charge the same session key.
  let bucket = 'sync:';
  if (env.CF07_PUBLIC_FITNESS_ACCESS === 'enabled') {
    if (!verifyPilot && route === '/v1/consent/status') bucket = 'status:';
    if (publicAdmission && FITNESS_SNAPSHOT_ROUTES.has(route)) bucket = 'sync-read:';
    if (publicAdmission && (route === '/v1/sync/receipt' || route === '/v1/sync/online/receipt')) bucket = 'sync-receipt:';
  }
  const limited = await env.API_RATE_LIMITER.limit({ key: bucket + tokenHash });
  if (!limited || limited.success !== true) return json({ error: 'rate-limited' }, 429);

  // Consent bootstrap must authenticate an account with *no* consent row.
  // Sync routes still require the stronger inner join with active consent.
  // Public health admission cannot create data for an account whose
  // verified OAuth callback has not enrolled its immutable erasure target.
  // Rights, sign-out and identity-only observations remain available.
  const enrollmentWitness = publicAdmission
    ? ', EXISTS (SELECT 1 FROM kinde_erasure_targets target WHERE target.uid = p.uid) AS erasure_target_enrolled' : '';
  const identitySql = `
    SELECT p.uid, p.auth_epoch AS fence_epoch, p.verified_at_ms,
      COALESCE(s.consent_revision, 0) AS consent_revision,
      t.csrf_hash, t.issued_at_ms, t.idle_expires_at_ms,
      t.absolute_expires_at_ms, ${D1_NOW_MS} AS observed_at_ms${enrollmentWitness}
    FROM auth_sessions t
    JOIN auth_principals p ON p.uid = t.uid
    LEFT JOIN sync_subjects s ON s.uid = p.uid
    WHERE t.token_hash = ? AND t.revoked_at_ms IS NULL
      AND p.status = 'active' AND t.auth_epoch = p.auth_epoch
  `;
  const syncSql = `
    SELECT p.uid, p.auth_epoch, s.consent_revision, s.fence_epoch,
      p.verified_at_ms, t.csrf_hash, t.issued_at_ms, t.idle_expires_at_ms,
      t.absolute_expires_at_ms, ${D1_NOW_MS} AS observed_at_ms${enrollmentWitness}
    FROM auth_sessions t
    JOIN auth_principals p ON p.uid = t.uid
    JOIN sync_subjects s ON s.uid = p.uid
    JOIN sync_state state ON state.uid = s.uid
    JOIN health_consent_acceptances accepted ON accepted.uid = s.uid
    WHERE t.token_hash = ? AND t.revoked_at_ms IS NULL
      AND p.status = 'active' AND p.verified_at_ms IS NOT NULL
      AND t.auth_epoch = p.auth_epoch
      AND s.status = 'active' AND s.consent_revision >= 1 AND s.consent_revision % 2 = 1
    AND s.erased_before_revision = s.consent_revision - 1
      AND accepted.consent_revision = s.consent_revision AND accepted.over_18_confirmed = 1
      AND accepted.accepted_at_ms > 0
      AND ${acceptedLegalVersionsSql('accepted')}
      AND s.fence_epoch = p.auth_epoch
  `;
  const parameters = identityOnly
    ? [tokenHash]
    : [tokenHash, env.CONSENT_PRIVACY_VERSION, env.CONSENT_TERMS_VERSION];
  const row = await env.DB.withSession('first-primary')
    .prepare(identityOnly ? identitySql : syncSql).bind(...parameters).first();
  const now = row?.observed_at_ms;
  if (!row || !Number.isSafeInteger(now) || now <= 0
    || !Number.isSafeInteger(row.issued_at_ms) || row.issued_at_ms <= 0 || row.issued_at_ms > now
    || !Number.isSafeInteger(row.idle_expires_at_ms) || now >= row.idle_expires_at_ms
    || !Number.isSafeInteger(row.absolute_expires_at_ms) || now >= row.absolute_expires_at_ms
    || !Number.isSafeInteger(row.consent_revision) || row.consent_revision < 0
    || (!identityOnly && row.consent_revision < 1)
    || !Number.isSafeInteger(row.fence_epoch) || row.fence_epoch < 1
    || typeof row.uid !== 'string' || row.uid.length === 0 || row.uid.includes('/')) {
    return json({ error: 'unauthorized' }, 401);
  }
  const emailVerified = Number.isSafeInteger(row.verified_at_ms)
    && row.verified_at_ms > 0 && row.verified_at_ms <= now;
  // A session may be closed before verification or first health consent.
  if (policy.emailVerifiedRequired && !emailVerified) {
    return json({ error: 'unauthorized' }, 401);
  }
  const suppliedCsrf = request.headers.get('x-csrf-token');
  let csrfVerified = false;
  if (suppliedCsrf) {
    if (!canonicalToken(suppliedCsrf)) return json({ error: 'unauthorized' }, 403);
    csrfVerified = equalHash(await hashSessionSecret(suppliedCsrf), row.csrf_hash);
    if (!csrfVerified) return json({ error: 'unauthorized' }, 403);
  }
  if (policy.csrfRequired && !csrfVerified) {
    return json({ error: 'csrf-required' }, 403);
  }
  if (verifyPilot) {
    // Admission never substitutes for the session, legal and Recovery
    // proofs. The public mode does not require an owner digest; it accepts
    // only a current verified Kinde owner, not a caller-supplied UID.
    if (env.CF08_IDENTITY_RECOVERY_FENCE !== 'enabled' || !KINDE_UID.test(row.uid)) {
      return json({ error: 'pilot-unavailable' }, 503);
    }
    if (publicAdmission) {
      if (env.CF07_PUBLIC_FITNESS_ACCESS !== 'enabled'
        || env.CF07_PILOT_ACCESS !== undefined || env.CF07_PILOT_OWNER_SHA256 !== undefined
        || typeof env.CF06_RECOVERY_GENERATION !== 'string'
        || Number(env.CF06_RECOVERY_GENERATION) < 2) {
        return json({ error: 'public-admission-unavailable' }, 503);
      }
      if (row.erasure_target_enrolled !== 1) return json({ error: 'unauthorized' }, 401);
    } else {
      const expected = env.CF07_PILOT_OWNER_SHA256;
      if (env.CF07_PUBLIC_FITNESS_ACCESS !== undefined || env.CF07_PILOT_ACCESS !== 'enabled'
        || !HASH.test(expected ?? '')) {
        return json({ error: 'pilot-unavailable' }, 503);
      }
      const digest = await crypto.subtle.digest('SHA-256',
        new TextEncoder().encode(PILOT_UID_CONTEXT + row.uid));
      const actual = Array.from(new Uint8Array(digest),
        byte => byte.toString(16).padStart(2, '0')).join('');
      if (!equalHash(actual, expected)) {
        return initialPilot === CANDIDATE_PILOT_RECHECK_VALUE
          ? json({ error: 'pilot-unavailable' }, 503)
          : json({ error: 'unauthorized' }, 403);
      }
    }
  }
  // With the opt-in enabled, a restored active principal/session cannot
  // bypass a terminal erasure decision in the independent Recovery D1.
  const recoveryGeneration = await requirePinnedIdentityRecoveryAccess(env, row.uid);
  if (witness) {
    // An attestation is not a session grant or an ACK; never return UID,
    // a token digest or a redirect to a future edge caller.
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  }
  const response = json({
    uid: row.uid,
    authenticated: true,
    emailVerified,
    healthConsentRevision: row.consent_revision,
    fenceEpoch: row.fence_epoch,
    csrfVerified,
    rateGatePassed: true,
    // Only private service-binding consumers see this digest.
    sessionHash: tokenHash,
    ...(verifyPilot ? { pilotAdmissionConfirmed: true } : {}),
  }, 200);
  // Bind the downstream API's first proof to the generation already checked
  // here. The private response header is never a browser-supplied grant.
  if (recoveryGeneration !== null) {
    response.headers.set('x-logbook-private-recovery-generation', String(recoveryGeneration));
  }
  return response;
}

export default {
  async fetch(request, env) {
    try { return await authorize(request, env); }
    catch {
      // Internal SQL/crypto/provider errors must not disclose schema or identity.
      return json({ error: 'unavailable' }, 503);
    }
  },
};
