// Trusted consent endpoint of the private API Worker, reached only through the
// public gateway. Claims come only from the AuthGate; every decision is also
// bound to the independent Recovery database.
import { strictlyEmptyPost } from '../http/strict-empty-post.mjs';
import { candidateApiRoutePolicy } from '../api-route-policy.mjs';
import { D1_NOW_MS } from '../sql/d1-time.mjs';
import { commitKindeHealthReacceptance } from './consent-reacceptance.mjs';
import { recordVerifiedRenewedConsent, armRenewedHealthWithdrawal } from '../recovery/renewed-consent-fence.mjs';
import { requireCurrentIndependentSyncFence } from '../recovery/runtime-sync-fence.mjs';
import { TERMINAL_HEALTH_ERASURE_PROVEN_SQL } from '../sql/terminal-health-erasure-proof.mjs';
import { fetchPrivateAuthGate } from '../auth/private-auth-gate-response.mjs';
import { requireIndependentAccountAccess } from '../recovery/account-erasure-denials.mjs';
import { PilotAdmissionRateLimitedError, requireCandidatePilotOperation } from './pilot-admission.mjs';
import {
  armIndependentHealthWithdrawal, enrollIndependentOwner,
  recordVerifiedHealthWithdrawal, recordVerifiedInitialConsent, requireIndependentOwnerFence, readOpenRecoveryGeneration,
} from '../recovery/independent-owner-fence.mjs';

const INTERNAL = 'https://auth-gate.internal/__internal/authorize';
const HASH = /^[a-f0-9]{64}$/;
const VERSION = /^[A-Za-z0-9._-]{1,32}$/;

function json(payload, status = 200, headers = {}) {
  return Response.json(payload, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers },
  });
}

async function trustedClaims(request, env, route) {
  if (!env.AUTH_GATE || typeof env.AUTH_GATE.fetch !== 'function') return null;
  const headers = new Headers({
    origin: env.API_ORIGIN,
    'x-original-method': 'POST',
    'x-original-route': route,
    cookie: request.headers.get('cookie') ?? '',
    'x-csrf-token': request.headers.get('x-csrf-token') ?? '',
  });
  const result = await fetchPrivateAuthGate(env.AUTH_GATE, new Request(INTERNAL, { method: 'POST', headers, signal: request.signal }));
  if (result.status < 200 || result.status >= 300) return { errorStatus: result.status === 429 ? 429 : result.status === 401 ? 401 : result.status === 403 ? 403 : 503 };
  const claims = result.claims;
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)
    || claims.authenticated !== true || claims.rateGatePassed !== true
    || typeof claims.uid !== 'string' || claims.uid.length < 1 || claims.uid.length > 128
    || claims.uid.includes('/') || claims.uid.trim() !== claims.uid
    || !Number.isSafeInteger(claims.fenceEpoch) || claims.fenceEpoch < 1
    || !Number.isSafeInteger(claims.healthConsentRevision) || claims.healthConsentRevision < 0
    || !HASH.test(claims.sessionHash ?? '') || typeof claims.emailVerified !== 'boolean'
    || typeof claims.csrfVerified !== 'boolean') return null;
  const recoveryGeneration = result.recoveryGeneration ?? null;
  if (recoveryGeneration === null && env.CF07_PUBLIC_FITNESS_ACCESS !== undefined) return null;
  return { ...claims, recoveryGeneration };
}

async function readConsent(db, claims, env, { forWithdrawal = false, includeSessionExpiry = false } = {}) {
  if (typeof db.withSession !== 'function') throw new Error('missing-primary-session');
  // The identity read must also be session-current after the private gate:
  // revocation can happen between the two Workers' D1 reads.
  const row = await db.withSession('first-primary').prepare(`
    SELECT p.uid AS uid, s.status, s.consent_revision, s.fence_epoch, state.revision AS sync_revision,
      a.privacy_version, a.terms_version, a.accepted_at_ms, a.over_18_confirmed,
      l.privacy_version AS renewed_privacy_version, l.terms_version AS renewed_terms_version,
      l.accepted_at_ms AS renewed_at_ms,
      t.idle_expires_at_ms AS session_expires_at_ms,
      s.erased_before_revision, ${D1_NOW_MS} AS observed_at_ms,
      CASE WHEN s.status = 'withdrawn' AND s.consent_revision % 2 = 0
        THEN ${TERMINAL_HEALTH_ERASURE_PROVEN_SQL} ELSE 0 END AS erasure_proven
    FROM auth_principals p
    JOIN auth_sessions t ON t.uid = p.uid
    LEFT JOIN sync_subjects s ON s.uid = p.uid
    LEFT JOIN sync_state state ON state.uid = s.uid
    LEFT JOIN health_consent_acceptances a ON a.uid = p.uid AND (s.uid IS NULL
      OR a.consent_revision = CASE WHEN s.status = 'withdrawn'
        AND s.erased_before_revision = s.consent_revision THEN s.consent_revision - 1
        ELSE s.consent_revision END)
    LEFT JOIN health_legal_renewals l ON l.uid = a.uid AND l.consent_revision = a.consent_revision
      AND l.privacy_version = ? AND l.terms_version = ?
    WHERE p.uid = ? AND p.status = 'active' AND p.auth_epoch = ?
      AND t.token_hash = ? AND t.auth_epoch = p.auth_epoch
      AND t.revoked_at_ms IS NULL
      AND t.issued_at_ms <= ${D1_NOW_MS} AND t.idle_expires_at_ms > ${D1_NOW_MS}
      AND t.absolute_expires_at_ms > ${D1_NOW_MS}
  `).bind(env.CONSENT_PRIVACY_VERSION ?? null, env.CONSENT_TERMS_VERSION ?? null,
    claims.uid, claims.fenceEpoch, claims.sessionHash).first();
  if (!row || row.uid !== claims.uid || !Number.isSafeInteger(row.observed_at_ms)
    || row.observed_at_ms <= 0) throw new Error('identity-changed');
  if (row.status === null) {
    if (row.privacy_version !== null || row.consent_revision !== null || row.fence_epoch !== null) {
      throw new Error('invalid-consent-state');
    }
    return { uid: row.uid, status: 'unregistered', revision: 0, fenceEpoch: claims.fenceEpoch };
  }
  if (!['active', 'withdrawn', 'deleting', 'deleted'].includes(row.status)
    || !Number.isSafeInteger(row.consent_revision) || row.consent_revision < 1
    || !Number.isSafeInteger(row.fence_epoch) || row.fence_epoch < 1
    || (row.status === 'withdrawn' && (row.consent_revision % 2 === 0
      ? row.erased_before_revision !== row.consent_revision || row.erasure_proven !== 1
      : row.erased_before_revision !== row.consent_revision - 1))
    || (row.fence_epoch > claims.fenceEpoch && !(
      // Terminal erasure advances the subject, not the Auth principal.
      // Permit a rights/status read one epoch ahead only with the immutable
      // SQL completion proof; this never authorizes the active fitness gate.
      row.status === 'withdrawn'
      && row.fence_epoch === claims.fenceEpoch + 1
      && row.erased_before_revision === row.consent_revision
      && row.erasure_proven === 1
    ))
    || (row.status === 'active' && !forWithdrawal && row.fence_epoch !== claims.fenceEpoch)) {
    throw new Error('invalid-consent-state');
  }
  if (row.status === 'active' && (row.consent_revision % 2 !== 1 || row.erased_before_revision !== row.consent_revision - 1
    || !Number.isSafeInteger(row.sync_revision)
    || row.sync_revision < 0 || row.privacy_version === null
    || !VERSION.test(row.privacy_version) || !VERSION.test(row.terms_version)
    || !Number.isSafeInteger(row.accepted_at_ms) || row.accepted_at_ms < 1
    || !Number.isFinite(new Date(row.accepted_at_ms).getTime())
    || row.accepted_at_ms > row.observed_at_ms
    || row.over_18_confirmed !== 1)) {
    // An active account missing an authenticated acceptance is not writable.
    throw new Error('missing-consent-proof');
  }
  if (row.renewed_at_ms !== null && (!Number.isSafeInteger(row.renewed_at_ms)
    || row.renewed_at_ms < row.accepted_at_ms || row.renewed_at_ms > row.observed_at_ms)) {
    throw new Error('invalid-legal-renewal');
  }
  return {
    uid: row.uid, status: row.status, revision: row.consent_revision, fenceEpoch: row.fence_epoch,
    ...(row.status === 'active' ? {
      acceptedAt: new Date(row.accepted_at_ms).toISOString(),
      observedAtMs: row.observed_at_ms,
      privacyVersion: row.privacy_version,
      termsVersion: row.terms_version,
      // The first acceptance above stays the witness of the encrypted archive.
      // A later acceptance of the current texts is a proof of its own.
      ...(row.renewed_at_ms !== null ? { legalRenewal: {
        acceptedAt: new Date(row.renewed_at_ms).toISOString(),
        privacyVersion: row.renewed_privacy_version, termsVersion: row.renewed_terms_version,
      } } : {}),
      ...(includeSessionExpiry ? { sessionExpiresAtMs: row.session_expires_at_ms } : {}),
    } : {}),
  };
}

function independentDb(env) {
  if (!env.RECOVERY_DB || env.RECOVERY_DB === env.DB
    || typeof env.RECOVERY_DB.withSession !== 'function') {
    throw new Error('missing-independent-registry');
  }
  return env.RECOVERY_DB;
}

function sameLegalVersions(result, env) {
  const { privacyVersion, termsVersion } = result.legalRenewal ?? result;
  return privacyVersion === env.CONSENT_PRIVACY_VERSION && termsVersion === env.CONSENT_TERMS_VERSION;
}

function activeSubject(result) {
  return {
    uid: result.uid, status: 'active', consentRevision: result.revision,
    fenceEpoch: result.fenceEpoch, erasedBeforeRevision: result.revision - 1,
  };
}

async function confirmActiveConsent(env, claims, result, includeSessionExpiry = false, expectedRecoveryGeneration = null, verifyRenewalAdmission = null) {
  const recovery = independentDb(env);
  const subject = activeSubject(result);
  // Reconciliation may promote a pending floor, but never under a different
  // Recovery generation from the one first observed by this request.
  const generation = expectedRecoveryGeneration ?? claims.recoveryGeneration ?? await readOpenRecoveryGeneration(recovery);
  try {
    await requireIndependentOwnerFence(recovery, subject, 'fitness', generation);
  } catch (error) {
    // Only a current, verified request with CSRF can reconcile the existing
    // acceptance. Never enroll a missing floor from an application snapshot.
    // An acceptance of earlier texts is reconciled too: it grants nothing by
    // itself, and otherwise neither the status nor a renewal could ever succeed.
    if (!claims.emailVerified || !claims.csrfVerified) throw error;
    if (result.revision === 1) {
      await recordVerifiedInitialConsent(env.DB, recovery, result.uid, { requireOpen: true, expectedRecoveryGeneration: generation });
    } else {
      if (!verifyRenewalAdmission || claims.healthConsentRevision !== result.revision) throw error;
      await verifyRenewalAdmission();
      await recordVerifiedRenewedConsent(env.DB, recovery, result.uid, generation);
    }
  }
  const readback = await readConsent(env.DB, claims, env, { includeSessionExpiry });
  if (readback.status !== 'active' || readback.revision !== result.revision
    || readback.fenceEpoch !== result.fenceEpoch || readback.acceptedAt !== result.acceptedAt
    || readback.privacyVersion !== result.privacyVersion || readback.termsVersion !== result.termsVersion
    || readback.legalRenewal?.acceptedAt !== result.legalRenewal?.acceptedAt) {
    throw new Error('ambiguous-consent');
  }
  await requireIndependentOwnerFence(recovery, subject, 'fitness', generation);
  if (result.revision > 1 && includeSessionExpiry) {
    await requireCurrentIndependentSyncFence(env, claims, generation);
  }
  return readback;
}

async function boundedJson(request, maxBodyBytes) {
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes <= 0) throw new TypeError('invalid-body-budget');
  if (!request.body || request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
    throw new TypeError('invalid-body');
  }
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBodyBytes)) {
    throw new TypeError('invalid-body');
  }
  const chunks = [];
  let lengthRead = 0;
  const reader = request.body.getReader();
  let timeout;
  const deadline = new Promise(resolve => {
    timeout = setTimeout(() => resolve(null), 2000);
  });
  try {
    for (let count = 0; count < 32; count += 1) {
      const next = await Promise.race([reader.read(), deadline]);
      if (next === null) throw new TypeError('body-timeout');
      if (next.done) {
        const bytes = new Uint8Array(lengthRead);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      }
      if (next.value.length === 0) continue;
      lengthRead += next.value.length;
      if (lengthRead > maxBodyBytes) throw new TypeError('invalid-body');
      chunks.push(next.value);
    }
    throw new TypeError('invalid-body');
  } finally {
    clearTimeout(timeout);
    void reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch { /* pending read is fenced by timeout */ }
  }
}

function validWithdrawal(body) {
  return !!body && typeof body === 'object' && !Array.isArray(body)
    && Object.keys(body).sort().join(',') === 'action,confirmsErasure,expectedRevision'
    && body.action === 'withdraw' && Number.isSafeInteger(body.expectedRevision)
    && body.expectedRevision >= 1 && body.expectedRevision < Number.MAX_SAFE_INTEGER
    && body.expectedRevision % 2 === 1
    && body.confirmsErasure === true;
}

async function pendingWithdrawal(db, claims) {
  // A lost write response is not proof of a withdrawal. The primary must
  // attest this owner's still-current session, withdrawn generation AND job.
  const row = await db.withSession('first-primary').prepare(`
    SELECT j.status, j.requested_at_ms
    FROM health_erasure_jobs j
    JOIN sync_subjects s ON s.uid = j.uid
    JOIN auth_principals p ON p.uid = j.uid
    JOIN auth_sessions t ON t.uid = p.uid
    WHERE j.uid = ? AND j.consent_revision = ?
      AND j.fence_epoch <= ? AND j.status IN ('pending', 'processing')
      AND j.requested_at_ms > 0 AND j.requested_at_ms <= ${D1_NOW_MS}
      AND s.status = 'withdrawn'
      AND s.consent_revision = j.consent_revision
      AND s.fence_epoch = j.fence_epoch
      AND p.status = 'active' AND p.auth_epoch = ?
      AND t.token_hash = ? AND t.auth_epoch = p.auth_epoch
      AND t.revoked_at_ms IS NULL
      AND t.issued_at_ms <= ${D1_NOW_MS} AND t.idle_expires_at_ms > ${D1_NOW_MS}
      AND t.absolute_expires_at_ms > ${D1_NOW_MS}
  `).bind(
    claims.uid, claims.healthConsentRevision, claims.fenceEpoch, claims.fenceEpoch, claims.sessionHash,
  ).first();
  return row?.status === 'pending' || row?.status === 'processing' ? row.status : null;
}

async function stageWithdrawal(db, claims, subjectFenceEpoch) {
  const row = await db.withSession('first-primary').prepare(`
    UPDATE sync_subjects AS s SET status = 'withdrawn'
    WHERE s.uid = ? AND s.status = 'active'
      AND s.consent_revision = ? AND s.fence_epoch = ? AND s.erased_before_revision = s.consent_revision - 1
      AND EXISTS (
        SELECT 1 FROM auth_principals p
        JOIN auth_sessions t ON t.uid = p.uid
        JOIN health_consent_acceptances c ON c.uid = p.uid
        WHERE p.uid = s.uid AND p.status = 'active' AND p.auth_epoch = ?
          AND t.token_hash = ? AND t.auth_epoch = p.auth_epoch
          AND t.revoked_at_ms IS NULL
          AND t.issued_at_ms <= ${D1_NOW_MS} AND t.idle_expires_at_ms > ${D1_NOW_MS}
          AND t.absolute_expires_at_ms > ${D1_NOW_MS}
          AND c.consent_revision = s.consent_revision AND c.over_18_confirmed = 1
          AND c.accepted_at_ms > 0 AND c.accepted_at_ms <= ${D1_NOW_MS}
      )
    RETURNING uid
  `).bind(
    claims.uid, claims.healthConsentRevision, subjectFenceEpoch, claims.fenceEpoch, claims.sessionHash,
  ).first();
  if (row?.uid !== claims.uid) throw new Error('unproven-withdrawal-intent');
}

async function queueWithdrawal(db, claims, subjectFenceEpoch) {
  try {
    // The intent already removed the grant. Queue the exact withdrawn
    // revision with the still-current session after the independent deny.
    await db.prepare(`
      INSERT INTO health_erasure_jobs (
        uid, consent_revision, fence_epoch, requested_at_ms, status
      )
      SELECT s.uid, s.consent_revision, s.fence_epoch, ${D1_NOW_MS}, 'pending'
      FROM sync_subjects s
      JOIN auth_principals p ON p.uid = s.uid
      JOIN auth_sessions t ON t.uid = p.uid
      JOIN health_consent_acceptances c ON c.uid = s.uid
      WHERE s.uid = ? AND s.status = 'withdrawn'
        AND s.consent_revision = ? AND s.fence_epoch = ? AND s.erased_before_revision = s.consent_revision - 1
        AND c.consent_revision = s.consent_revision
        AND c.over_18_confirmed = 1
        AND c.accepted_at_ms > 0 AND c.accepted_at_ms <= ${D1_NOW_MS}
        AND p.status = 'active' AND p.auth_epoch = ?
        AND t.token_hash = ? AND t.auth_epoch = p.auth_epoch
        AND t.revoked_at_ms IS NULL
        AND t.issued_at_ms <= ${D1_NOW_MS} AND t.idle_expires_at_ms > ${D1_NOW_MS}
        AND t.absolute_expires_at_ms > ${D1_NOW_MS}
    `).bind(
      claims.uid, claims.healthConsentRevision, subjectFenceEpoch, claims.fenceEpoch, claims.sessionHash,
    ).run();
  } catch {
    // A timeout can occur AFTER the INSERT committed. Only
    // the primary readback below can prove pending versus unknown.
  }
}

function validAcceptance(body, env, route) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).sort().join(',') !== 'acceptance,action,expectedRevision'
    || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision >= Number.MAX_SAFE_INTEGER
    || !(route === '/v1/consent/reaccept'
      ? body.action === 'accept-new' && body.expectedRevision >= 2 && body.expectedRevision % 2 === 0
      : route === '/v1/consent/renew'
        ? body.action === 'accept-legal-update' && body.expectedRevision >= 1 && body.expectedRevision % 2 === 1
        : body.action === 'accept-initial' && body.expectedRevision === 0)
    || !body.acceptance || typeof body.acceptance !== 'object'
    || Array.isArray(body.acceptance)
    || Object.keys(body.acceptance).sort().join(',')
      !== 'acceptedHealthData,acceptedTerms,confirmsOver18,privacyVersion,termsVersion'
    || body.acceptance.confirmsOver18 !== true
    || body.acceptance.acceptedTerms !== true
    || body.acceptance.acceptedHealthData !== true
    || body.acceptance.privacyVersion !== env.CONSENT_PRIVACY_VERSION
    || body.acceptance.termsVersion !== env.CONSENT_TERMS_VERSION) {
    return false;
  }
  return true;
}

async function acceptInitial(db, claims, env, generation) {
  // The first INSERT is conditional on the still-active hashed session and
  // principal epoch, so a revocation between AuthGate and SQL cannot grant
  // first consent. Later statements fail if this INSERT inserted zero rows:
  // D1.batch rolls back all statements rather than accepting a phantom ACK.
  try {
    await db.batch([
      db.prepare(`
        INSERT INTO sync_subjects (uid,status,consent_revision,fence_epoch)
        SELECT p.uid,'active',1,p.auth_epoch
        FROM auth_principals p JOIN auth_sessions t ON t.uid = p.uid
        WHERE p.uid = ? AND p.status = 'active'
          AND p.verified_at_ms > 0 AND p.verified_at_ms <= ${D1_NOW_MS}
          AND p.auth_epoch = ? AND t.auth_epoch = p.auth_epoch
          AND t.token_hash = ? AND t.revoked_at_ms IS NULL
          AND t.issued_at_ms <= ${D1_NOW_MS} AND t.idle_expires_at_ms > ${D1_NOW_MS}
          AND t.absolute_expires_at_ms > ${D1_NOW_MS}
      `).bind(claims.uid, claims.fenceEpoch, claims.sessionHash),
      db.prepare('INSERT INTO sync_state (uid,revision) VALUES (?,0)').bind(claims.uid),
      db.prepare(`
        INSERT INTO health_consent_acceptances
          (uid,consent_revision,privacy_version,terms_version,accepted_at_ms,over_18_confirmed)
        VALUES (?,1,?,?,${D1_NOW_MS},1)
      `).bind(claims.uid, env.CONSENT_PRIVACY_VERSION, env.CONSENT_TERMS_VERSION),
    ]);
  } catch {
    // A transaction with a lost write response may already be committed.
    // Reconcile only the immutable proof for this still-current session.
  }
  const result = await readConsent(db, claims, env);
  if (result.status !== 'active' || result.revision !== 1
    || result.fenceEpoch !== claims.fenceEpoch
    || !sameLegalVersions(result, env)) {
    throw new Error('ambiguous-consent');
  }
  return await confirmActiveConsent(env, claims, result, false, generation);
}

/** New legal texts under an active consent. Nothing is erased and nothing is
 * rewritten: the generation, session, archive and keys stay the same. */
async function renewLegal(db, claims, env, current, generation) {
  try {
    await db.prepare(`
      INSERT INTO health_legal_renewals
        (uid,consent_revision,privacy_version,terms_version,accepted_at_ms,over_18_confirmed)
      SELECT s.uid,s.consent_revision,?,?,${D1_NOW_MS},1
      FROM sync_subjects s JOIN auth_principals p ON p.uid = s.uid
      JOIN auth_sessions t ON t.uid = p.uid
      WHERE s.uid = ? AND s.status = 'active' AND s.consent_revision = ? AND s.fence_epoch = p.auth_epoch
        AND p.status = 'active' AND p.auth_epoch = ?
        AND t.token_hash = ? AND t.auth_epoch = p.auth_epoch AND t.revoked_at_ms IS NULL
        AND t.issued_at_ms <= ${D1_NOW_MS} AND t.idle_expires_at_ms > ${D1_NOW_MS}
        AND t.absolute_expires_at_ms > ${D1_NOW_MS}
    `).bind(env.CONSENT_PRIVACY_VERSION, env.CONSENT_TERMS_VERSION,
      claims.uid, current.revision, claims.fenceEpoch, claims.sessionHash).run();
  } catch {
    // The row may be committed even without an answer. Only the readback counts.
  }
  const result = await readConsent(db, claims, env);
  if (result.status !== 'active' || result.revision !== current.revision
    || result.fenceEpoch !== claims.fenceEpoch || !sameLegalVersions(result, env)) {
    throw new Error('ambiguous-legal-renewal');
  }
  return await confirmActiveConsent(env, claims, result, false, generation);
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const statusRoute = url.pathname === '/v1/consent/status';
      const acceptRoute = url.pathname === '/v1/consent/initial';
      const reacceptRoute = url.pathname === '/v1/consent/reaccept';
      const renewRoute = url.pathname === '/v1/consent/renew';
      const withdrawRoute = url.pathname === '/v1/consent/withdraw';
      if (request.method !== 'POST' || (!statusRoute && !acceptRoute && !reacceptRoute && !renewRoute && !withdrawRoute) || url.search !== '') {
        return json({ error: 'not-found' }, 404);
      }
      if (typeof env.API_ORIGIN !== 'string' || !/^https:\/\/[^/]+$/.test(env.API_ORIGIN)
        || url.origin !== env.API_ORIGIN || request.headers.get('origin') !== env.API_ORIGIN
        || (request.headers.has('sec-fetch-site')
          && request.headers.get('sec-fetch-site') !== 'same-origin')) {
        return json({ error: 'origin-rejected' }, 403);
      }
      if (!env.DB || typeof env.DB.prepare !== 'function' || !env.AUTH_GATE
        || (!withdrawRoute && (typeof env.CONSENT_PRIVACY_VERSION !== 'string'
          || typeof env.CONSENT_TERMS_VERSION !== 'string'
          || !VERSION.test(env.CONSENT_PRIVACY_VERSION)
          || !VERSION.test(env.CONSENT_TERMS_VERSION)))) {
        return json({ error: 'unavailable' }, 503);
      }
      // Reject malformed instructions before consuming a trusted rate-limit
      // slot or querying D1. This validation cannot establish identity.
      // A gateway-forwarded zero-byte browser POST can expose an empty stream.
      // Content-Length: 0 is never sufficient: drain actual bytes before Auth.
      if (statusRoute && !await strictlyEmptyPost(request)) {
        return json({ error: 'invalid-body' }, 400);
      }
      let body;
      const acceptsLegal = acceptRoute || reacceptRoute || renewRoute;
      if (acceptsLegal || withdrawRoute) {
        try { body = await boundedJson(request, candidateApiRoutePolicy(url.pathname)?.maxBodyBytes); }
        catch { return json({ error: 'invalid-body' }, 400); }
        if (acceptsLegal && !validAcceptance(body, env, url.pathname)) {
          return json({ error: 'invalid-acceptance' }, 400);
        }
        if (withdrawRoute && !validWithdrawal(body)) {
          return json({ error: 'invalid-withdrawal' }, 400);
        }
      }
      const claims = await trustedClaims(request, env, url.pathname);
      if (!claims) return json({ error: 'unavailable' }, 503);
      if (claims.errorStatus) return json({ error: 'unauthorized' }, claims.errorStatus);
      if (statusRoute) {
        const result = await readConsent(env.DB, claims, env);
        if (result.revision !== claims.healthConsentRevision) throw new Error('identity-changed');
        if (result.status === 'withdrawn' && result.revision % 2 === 1) {
          // A lost withdrawal response can be reconciled read-only only if
          // both stores still prove denial and the original job. A blocked
          // floor is sufficient for a queued job, not for rights export.
          const recovery = independentDb(env);
          const subject = { uid: result.uid, status: 'withdrawn', consentRevision: result.revision,
            fenceEpoch: result.fenceEpoch, erasedBeforeRevision: result.revision - 1 };
          const generation = await requireIndependentOwnerFence(recovery, subject, 'erasure', claims.recoveryGeneration);
          if (!await pendingWithdrawal(env.DB, claims)) throw new Error('unproven-withdrawal');
          await requireIndependentOwnerFence(recovery, subject, 'erasure', generation);
        }
        if (result.status === 'withdrawn' && result.revision % 2 === 0) {
          const recovery = independentDb(env);
          const subject = { uid: result.uid, status: result.status, consentRevision: result.revision,
            fenceEpoch: result.fenceEpoch, erasedBeforeRevision: result.revision };
          const generation = await requireIndependentOwnerFence(recovery, subject, 'terminal', claims.recoveryGeneration);
          const current = await readConsent(env.DB, claims, env);
          if (current.status !== result.status || current.revision !== result.revision
            || current.fenceEpoch !== result.fenceEpoch) throw new Error('unproven-terminal-status');
          await requireIndependentOwnerFence(recovery, subject, 'terminal', generation);
        }
        if (result.status !== 'active') {
          if (result.status !== 'withdrawn' && claims.recoveryGeneration !== null) {
            await requireIndependentAccountAccess(independentDb(env), claims.uid, claims.recoveryGeneration);
          }
          return json(result);
        }
        const includeSessionExpiry = claims.emailVerified && claims.csrfVerified
          && claims.healthConsentRevision === result.revision && sameLegalVersions(result, env);
        const generation = claims.recoveryGeneration ?? await readOpenRecoveryGeneration(independentDb(env));
        const { sessionExpiresAtMs, ...active } = await confirmActiveConsent(
          env, claims, result, includeSessionExpiry, generation,
          () => requireCandidatePilotOperation(request, env, '/v1/consent/reaccept'),
        );
        // D1 constrains idle expiry to be at or before absolute expiry.
        // This deadline comes from the same primary read as the consent proof.
        const headers = Number.isSafeInteger(sessionExpiresAtMs) && sessionExpiresAtMs > active.observedAtMs
          ? { 'X-Logbook-Session-Expires-At-Ms': String(sessionExpiresAtMs),
              'X-Logbook-Recovery-Generation': String(generation) } : {};
        return json(active, 200, headers);
      }
      if (!withdrawRoute && !claims.emailVerified) return json({ error: 'unauthorized' }, 403);
      if (!claims.csrfVerified) return json({ error: 'csrf-required' }, 403);
      if (withdrawRoute) {
        if (claims.healthConsentRevision !== body.expectedRevision) {
          return json({ error: 'consent-conflict' }, 409);
        }
        const recovery = independentDb(env);
        const generation = await readOpenRecoveryGeneration(recovery, claims.recoveryGeneration);
        const state = await readConsent(env.DB, claims, env, { forWithdrawal: true });
        if (state.revision !== body.expectedRevision || !['active','withdrawn'].includes(state.status)) {
          return json({ error: 'consent-conflict' }, 409);
        }
        if (state.status === 'active') {
          // Persist the local block before crossing into Recovery. This stage
          // does not queue erasure or acknowledge an accepted request.
          await stageWithdrawal(env.DB, claims, state.fenceEpoch);
        }
        if (!await pendingWithdrawal(env.DB, claims)) {
          if (state.revision === 1) await armIndependentHealthWithdrawal(recovery, activeSubject(state), generation);
          else await armRenewedHealthWithdrawal(env.DB, recovery, activeSubject(state), claims, generation);
          await readOpenRecoveryGeneration(recovery, generation);
          await queueWithdrawal(env.DB, claims, state.fenceEpoch);
        }
        if (!await pendingWithdrawal(env.DB, claims)) throw new Error('unproven-withdrawal');
        const subject = await recordVerifiedHealthWithdrawal(env.DB, recovery, claims.uid, generation);
        const deletionStatus = await pendingWithdrawal(env.DB, claims);
        if (!deletionStatus) throw new Error('unproven-withdrawal');
        await requireIndependentOwnerFence(recovery, subject, 'erasure', generation);
        return json({ status: 'withdrawn', revision: state.revision,
          fenceEpoch: claims.fenceEpoch, deletionStatus });
      }
      await requireCandidatePilotOperation(request, env, url.pathname);
      const current = await readConsent(env.DB, claims, env);
      if (renewRoute) {
        if (current.status !== 'active' || current.revision !== body.expectedRevision
          || claims.healthConsentRevision !== current.revision) return json({ error: 'consent-conflict' }, 409);
        const recovery = independentDb(env);
        const generation = await readOpenRecoveryGeneration(recovery, claims.recoveryGeneration);
        // An armed withdrawal or erasure wins over a new acceptance.
        await requireIndependentOwnerFence(recovery, activeSubject(current), 'fitness', generation);
        await requireCandidatePilotOperation(request, env, url.pathname);
        return json(sameLegalVersions(current, env) ? current : await renewLegal(env.DB, claims, env, current, generation));
      }
      if (reacceptRoute) {
        if (current.status !== 'withdrawn' || current.revision !== body.expectedRevision
          || claims.healthConsentRevision !== current.revision) return json({ error: 'consent-conflict' }, 409);
        const recovery = independentDb(env);
        const generation = await readOpenRecoveryGeneration(recovery, claims.recoveryGeneration);
        await requireCandidatePilotOperation(request, env, url.pathname);
        // The atomic commit invalidates this session. Its result is only a
        // reauthentication instruction, not a fitness grant or key release.
        return json(await commitKindeHealthReacceptance(env, claims, body, generation));
      }
      if (current.status !== 'unregistered') return json({ error: 'consent-conflict' }, 409);
      const recovery = independentDb(env);
      const generation = await readOpenRecoveryGeneration(recovery, claims.recoveryGeneration);
      await enrollIndependentOwner(recovery, claims.uid, claims.fenceEpoch, { requireOpen: true, expectedRecoveryGeneration: generation });
      await requireCandidatePilotOperation(request, env, url.pathname);
      await readOpenRecoveryGeneration(recovery, generation);
      const result = await acceptInitial(env.DB, claims, env, generation);
      // An admission revoked meanwhile may leave an already persisted consent.
      // Do not send a fictitious success; subsequent retry must read the real D1 outcome.
      await requireCandidatePilotOperation(request, env, url.pathname);
      await requireIndependentOwnerFence(recovery, activeSubject(result), 'fitness', generation);
      return json(result);
    } catch (error) {
      if (error instanceof PilotAdmissionRateLimitedError) return json({ error: 'rate-limited' }, 429);
      return json({ error: 'unavailable-or-conflict' }, 503);
    }
  },
};
