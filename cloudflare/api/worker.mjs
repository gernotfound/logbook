// Private document API. The trusted AuthGate is required for every document request.
import { z } from 'zod';
import { RETIRED_ACCOUNT_SYNC_ROUTES } from '../public-d1-route-list.mjs';
import { CANDIDATE_PILOT_ATTESTATION_PATH, PUBLIC_FITNESS_ATTESTATION_PATH, candidateApiRoutePolicy } from '../api-route-policy.mjs';
import { attestCandidatePilot, candidateAdmissionMode, PilotAdmissionRateLimitedError, requireCandidatePilotOperation } from './pilot-admission.mjs';
import { BODY_LIMIT_BYTES, BadInput, pageInput, authClaims, activityAuthClaims } from './replica-contracts.mjs';
import {
  requireCurrentIndependentSyncFence, RuntimeSyncAccessRevokedError,
} from '../recovery/runtime-sync-fence.mjs';
import consentWorker from './consent-worker.mjs';
import logoutWorker from './logout-worker.mjs';
import cloudKeyWorker from './cloud-key-worker.mjs';
import { OnlineCommitConflict, commitOnlineSessionBatch, inspectOnlineSessionBatch, readOnlineSessionPage, writeOnlineBulk } from './online-session-store.mjs';
import { parseOnlineBatch, parseOnlinePage, parseOnlineReceiptQuery, parseOnlineProtocolQuery, parseOnlineConversionFinish, parseOnlineBulk } from './online-session-contract.mjs';
import { readOnlineProtocolState, finishOnlineConversion } from './online-conversion-store.mjs';
import { readRightsAccessState, readRightsDocumentPage } from './d1-document-store.mjs';
import { requireIndependentOwnerFence, readOpenRecoveryGeneration } from '../recovery/independent-owner-fence.mjs';
import { requireIndependentAccountAccess } from '../recovery/account-erasure-denials.mjs';
import { recordKindeForegroundActivity } from '../auth/kinde-foreground-activity.mjs';
import { fetchPrivateAuthGate } from '../auth/private-auth-gate-response.mjs';

const BODY_READ_IDLE_TIMEOUT_MS = 2_000; // Matches the existing bounded body-reader budget.
// This matches the browser cloud API request budget; Cloudflare has no hard
// duration limit for an HTTP Worker while its client remains connected.
const BODY_READ_TIMEOUT_MS = 15_000;
const MIN_BODY_CHUNKS = 256;

function reply(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status, headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
      ...headers,
    },
  });
}

function checkJsonRequestHeaders(request, maxBytes) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
    throw new BadInput('unsupported-media-type', 415);
  }
  const declared = request.headers.get('content-length');
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
    throw new BadInput('payload-too-large', 413);
  }
}

async function jsonBounded(request, maxBytes) {
  checkJsonRequestHeaders(request, maxBytes);
  if (!request.body) throw new BadInput('invalid-json', 400);
  const reader = request.body.getReader();
  const parts = [];
  let totalTimer;
  let complete = false;
  let size = 0;
  // Allow fragmented large uploads, but bound even streams that yield an
  // endless sequence of empty chunks without giving wall timers a turn.
  const maxChunks = Math.max(MIN_BODY_CHUNKS, Math.ceil(maxBytes / 512) + 32);
  const timedOut = Symbol('request-body-timeout');
  const totalDeadline = new Promise(resolve => {
    totalTimer = setTimeout(() => resolve(timedOut), BODY_READ_TIMEOUT_MS);
  });
  try {
    for (let count = 0; count <= maxChunks; count += 1) {
      let idleTimer;
      const idleDeadline = new Promise(resolve => {
        idleTimer = setTimeout(() => resolve(timedOut), BODY_READ_IDLE_TIMEOUT_MS);
      });
      let next;
      try {
        next = await Promise.race([reader.read(), totalDeadline, idleDeadline]);
      } finally {
        clearTimeout(idleTimer);
      }
      if (next === timedOut) throw new BadInput('request-body-timeout', 408);
      if (next.done) {
        complete = true;
        break;
      }
      // EOF after the last permitted data chunk is not an extra chunk.
      if (count === maxChunks) throw new BadInput('payload-too-large', 413);
      size += next.value.byteLength;
      if (size > maxBytes) throw new BadInput('payload-too-large', 413);
      parts.push(next.value);
    }
    if (!complete) throw new BadInput('payload-too-large', 413);
  } finally {
    clearTimeout(totalTimer);
    if (!complete) void reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch { /* A timed-out read may still be pending. */ }
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new BadInput('invalid-json', 400); }
}

async function authorize(request, env, route) {
  const policy = candidateApiRoutePolicy(route);
  if (!policy) throw new BadInput('unauthorized', 403);
  if (!env.AUTH_GATE || typeof env.AUTH_GATE.fetch !== 'function') {
    throw new BadInput('auth-unavailable', 503);
  }
  // Fold the first private admission into session authorization. A v2
  // request must be refused by older AuthGate versions, not silently use v1.
  const admissionMode = candidateAdmissionMode(request, env, route);
  const initialPilotRequired = admissionMode !== null;
  const headers = new Headers({
    'x-original-method': request.method,
    'x-original-route': route,
    'origin': request.headers.get('origin') ?? '',
    'cookie': request.headers.get('cookie') ?? '',
    'x-csrf-token': request.headers.get('x-csrf-token') ?? '',
  });
  if (admissionMode !== null) headers.set('x-logbook-private-initial-pilot', admissionMode);
  let response;
  try {
    response = await fetchPrivateAuthGate(env.AUTH_GATE, new Request('https://auth-gate.internal/__internal/authorize', { method: 'POST', headers, signal: request.signal }));
  } catch { throw new BadInput('auth-unavailable', 503); }
  if (response.status === 429) throw new BadInput('rate-limited', 429);
  if (response.status === 401 || response.status === 403) throw new BadInput('unauthorized', response.status);
  if (response.status < 200 || response.status >= 300) throw new BadInput('auth-unavailable', 503);
  let claims;
  try {
    let body = response.claims;
    if (initialPilotRequired) {
      if (body?.pilotAdmissionConfirmed !== true) throw new Error('pilot-attestation-missing');
      const { pilotAdmissionConfirmed: _confirmed, ...rest } = body;
      body = rest;
    }
    claims = (route === '/v1/account/activity' ? activityAuthClaims : authClaims).parse(body);
  }
  catch { throw new BadInput('auth-unavailable', 503); }
  // A compromised or stale internal response cannot override the route's
  // scope. The underlying SQL/session/consent fences remain independent.
  if (policy.emailVerifiedRequired && !claims.emailVerified) throw new BadInput('unauthorized', 403);
  if (policy.csrfRequired && !claims.csrfVerified) throw new BadInput('csrf-required', 403);
  const recoveryGeneration = response.recoveryGeneration ?? null;
  // A v2 or foreground-enabled API cannot consume a stale unpinned grant
  // during a mixed Worker rollout. Inert synthetic boundaries still read
  // their own registry; a configured public admission never does that.
  if (recoveryGeneration === null
    && (env.CF07_PUBLIC_FITNESS_ACCESS !== undefined || route === '/v1/account/activity')) {
    throw new BadInput('auth-unavailable', 503);
  }
  return { claims, initialPilotAttested: initialPilotRequired, recoveryGeneration };
}

async function handler(request, env, handleRetiredSync) {
  const url = new URL(request.url);
  const route = url.pathname;
  const retired = RETIRED_ACCOUNT_SYNC_ROUTES.includes(route);
  const maxBodyBytes = BODY_LIMIT_BYTES.get(route);
  if ((retired && !handleRetiredSync) || maxBodyBytes === undefined || !candidateApiRoutePolicy(route) || url.search !== '') {
    return reply({ error: 'not-found' }, 404);
  }
  if (request.method !== 'POST') {
    return reply({ error: 'method-not-allowed' }, 405);
  }
  // Same-origin requests only; do not enable wildcard CORS or permissive previews.
  if (!env.API_ORIGIN || !/^https:\/\//.test(env.API_ORIGIN)
    || url.origin !== env.API_ORIGIN
    || request.headers.get('origin') !== env.API_ORIGIN
    || (request.headers.has('sec-fetch-site') && request.headers.get('sec-fetch-site') !== 'same-origin')) {
    return reply({ error: 'origin-rejected' }, 403);
  }
  if (route === '/v1/account/activity') {
    // No marker is created merely by deploying this private API or by
    // servicing login, refresh, sync or other background traffic.
    if (env.CF06_FOREGROUND_ACTIVITY_ENABLED !== 'enabled') return reply({ error: 'activity-unavailable' }, 503);
    if (!env.DB || !env.RECOVERY_DB || env.DB === env.RECOVERY_DB) return reply({ error: 'activity-unavailable' }, 503);
    checkJsonRequestHeaders(request, maxBodyBytes);
    const { claims, recoveryGeneration } = await authorize(request, env, route);
    if (!z.strictObject({}).safeParse(await jsonBounded(request, maxBodyBytes)).success) {
      throw new BadInput('invalid-input', 400);
    }
    const generation = await requireIndependentAccountAccess(env.RECOVERY_DB, claims.uid, recoveryGeneration);
    const result = await recordKindeForegroundActivity(env.DB, claims);
    if (result.outcome === 'unauthorized') throw new BadInput('unauthorized', 403);
    if (result.outcome !== 'recorded' && result.outcome !== 'observed') throw new BadInput('activity-unavailable', 503);
    await requireIndependentAccountAccess(env.RECOVERY_DB, claims.uid, generation);
    return reply({ outcome: result.outcome });
  }
  if (!env.DB || typeof env.DB.prepare !== 'function' || typeof env.DB.batch !== 'function') {
    return reply({ error: 'storage-unavailable' }, 503);
  }
  // Reject cheaply checkable malformed/declared-oversized bodies before
  // spending private AuthGate rate-limit, crypto or D1 read budget.
  // Streaming size checks still run after Auth on untrusted/chunked bodies.
  checkJsonRequestHeaders(request, maxBodyBytes);
  const { claims, initialPilotAttested, recoveryGeneration: authorizedGeneration } = await authorize(request, env, route);
  const uid = claims.uid;
  const consentRevision = claims.healthConsentRevision;
  const fenceEpoch = claims.fenceEpoch;
  const recheckPilot = () => requireCandidatePilotOperation(request, env, route);
  // This private API is not operational without an independent D1. The
  // AuthGate's main-D1 proof is necessary but cannot survive its own restore.
  let recoveryGeneration = null;
  if (route !== '/v1/rights/scan') {
    // Only the first pilot check is folded into authorization.
    // Pre-CAS and pre-ACK rechecks below remain independently mandatory.
    if (!initialPilotAttested) await recheckPilot();
    recoveryGeneration = await requireCurrentIndependentSyncFence(env, claims, authorizedGeneration);
  }
  // Reopening Recovery cannot renew an in-flight operation's first proof.
  // This is a pre-write check, not a cross-D1 lock.
  const recheckMutation = async () => {
    await recheckPilot();
    await readOpenRecoveryGeneration(env.RECOVERY_DB, recoveryGeneration);
  };
  const guardedReply = async (body, status = 200, headers = {}) => {
    await recheckPilot();
    await requireCurrentIndependentSyncFence(env, claims, recoveryGeneration);
    return reply(body, status, headers);
  };
  const raw = await jsonBounded(request, maxBodyBytes);
  if (retired) {
    return handleRetiredSync({ route, env, claims, raw, recoveryGeneration, recheckMutation, guardedReply });
  }
  if (route === '/v1/sync/online/bulk') {
    let input;
    try { input=parseOnlineBulk(raw); } catch { throw new BadInput('invalid-input',400); }
    if (input.expectedRecoveryGeneration!==recoveryGeneration) throw new BadInput('revision-changed',409);
    return guardedReply(await writeOnlineBulk(env,claims,input,recoveryGeneration,recheckMutation));
  }
  if (route === '/v1/sync/online/status' || route === '/v1/sync/online/convert/finish') {
    let input;
    try {
      input = route === '/v1/sync/online/status' ? parseOnlineProtocolQuery(raw)
        : parseOnlineConversionFinish(raw);
    } catch { throw new BadInput('invalid-input', 400); }
    if (input.expectedRecoveryGeneration !== recoveryGeneration) throw new BadInput('revision-changed', 409);
    const result = route === '/v1/sync/online/status' ? await readOnlineProtocolState(env, claims, input)
      : await finishOnlineConversion(env, claims, input, recheckMutation);
    return guardedReply(result);
  }
  if (route === '/v1/sync/online/page' || route === '/v1/sync/online/receipt' || route === '/v1/sync/online/commit') {
    // All three operations pass the existing bounded body, authenticated
    // session, CSRF, admission and independent Recovery boundary. The
    // generation first attested by AuthGate cannot be renewed in-flight.
    let input;
    try {
      input = route === '/v1/sync/online/page' ? parseOnlinePage(raw)
        : route === '/v1/sync/online/receipt' ? parseOnlineReceiptQuery(raw) : parseOnlineBatch(raw);
    } catch { throw new BadInput('invalid-input', 400); }
    let result;
    if (route === '/v1/sync/online/page') {
      if (input.expectedRecoveryGeneration !== recoveryGeneration) throw new BadInput('revision-changed', 409);
      result = await readOnlineSessionPage(env, claims, input);
    } else if (route === '/v1/sync/online/receipt') {
      result = await inspectOnlineSessionBatch(env, claims, input, recoveryGeneration);
    } else {
      result = await commitOnlineSessionBatch(env, claims, input, recoveryGeneration, recheckMutation);
    }
    return guardedReply(result);
  }
  if (route === '/v1/rights/scan') {
    // A withdrawn account has NO fitness scope: only a still-pending erasure
    // job and the independent, open rights registry may release ciphertext.
    const parsed = pageInput.safeParse(raw);
    if (!parsed.success || !env.RECOVERY_DB || env.RECOVERY_DB === env.DB) {
      throw new BadInput('rights-unavailable', parsed.success ? 503 : 400);
    }
    const rightsGeneration = await readOpenRecoveryGeneration(env.RECOVERY_DB, authorizedGeneration);
    const page = await readRightsDocumentPage(env.DB, uid, consentRevision, fenceEpoch,
      parsed.data.after, parsed.data.expectedRevision, claims.sessionHash);
    if (page.kind === 'access-revoked') throw new BadInput('access-revoked', 403);
    if (page.kind === 'snapshot-changed') throw new BadInput('snapshot-changed', 409);
    const prove = async subject => requireIndependentOwnerFence(env.RECOVERY_DB, {
      uid: subject.uid, status: subject.status,
      consentRevision: subject.consent_revision,
      fenceEpoch: subject.fence_epoch,
      erasedBeforeRevision: subject.erased_before_revision,
    }, 'rights', rightsGeneration);
    await prove(page.subject);
    // A finalizer or logout can win after the SQL page was collected. The
    // same original session, still-pending job and external cutoff must
    // remain readable just before replying; no stale page is success.
    const current = await readRightsAccessState(env.DB, uid, consentRevision,
      fenceEpoch, claims.sessionHash);
    if (!current || current.revision !== page.revision
      || current.write_protocol !== page.writeProtocol || ![3, 4].includes(page.writeProtocol)
      || current.fence_epoch !== page.fenceEpoch
      || current.consent_revision !== page.consentRevision) {
      throw new BadInput('access-revoked', 403);
    }
    await prove(current);
    const { kind: _kind, subject: _subject, ...data } = page;
    return reply({ ...data, recoveryGeneration: rightsGeneration });
  }
  return reply({ error: 'not-found' }, 404);
}

/** @param {(scope: object) => Promise<Response>} [handleRetiredSync] */
export function createDocumentApi(handleRetiredSync) {
  return {
    async fetch(request, env) {
      const route = new URL(request.url).pathname;
      if (route === CANDIDATE_PILOT_ATTESTATION_PATH || route === PUBLIC_FITNESS_ATTESTATION_PATH) {
        const target = request.headers.get('x-original-route');
      if (!handleRetiredSync && RETIRED_ACCOUNT_SYNC_ROUTES.includes(target)) {
        return reply({ error: 'not-found' }, 404);
      }
      return attestCandidatePilot(request, env);
      }
      if (route === '/v1/consent/status' || route === '/v1/consent/initial' || route === '/v1/consent/reaccept'
        || route === '/v1/consent/renew' || route === '/v1/consent/withdraw') {
        return consentWorker.fetch(request, env);
      }
      if (route === '/v1/auth/logout') return logoutWorker.fetch(request, env);
      if (route === '/v1/cloud-key/sync' || route === '/v1/cloud-key/recovery-inspect'
        || route === '/v1/cloud-key/rights-export') {
        return cloudKeyWorker.fetch(request, env);
      }
      try { return await handler(request, env, handleRetiredSync); }
      catch (error) {
        if (error instanceof BadInput) return reply({ error: error.message }, error.status);
        if (error instanceof PilotAdmissionRateLimitedError) return reply({ error: 'rate-limited' }, 429);
        if (error instanceof RuntimeSyncAccessRevokedError) return reply({ error: 'access-revoked' }, 403);
        if (error instanceof OnlineCommitConflict) {
          if (error.code === 'access-revoked' || error.code === 'session-replaced') return reply({ error: 'access-revoked' }, 403);
          if (['revision-changed', 'batch-id-conflict', 'recovery-generation-changed'].includes(error.code)) return reply({ error: 'revision-changed' }, 409);
          if (error.code === 'account-capacity') return reply({ error: 'account-capacity' }, 413);
          return reply({ error: 'cloud-unavailable' }, 503);
        }
        // No exception message, health plaintext, SQL statement or identity in API response.
        return reply({ error: 'cloud-unavailable' }, 503);
      }
    },
  };
}

export default createDocumentApi();
