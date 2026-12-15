// Candidate-only encrypted replica API. There is intentionally no public fixture,
// secret-header login, test backdoor or fallback identity when AUTH_GATE is absent.
import { z } from 'zod';
import { CANDIDATE_PILOT_ATTESTATION_PATH, PUBLIC_FITNESS_ATTESTATION_PATH, candidateApiRoutePolicy } from '../api-route-policy.mjs';
import { attestCandidatePilot, candidateAdmissionMode, PilotAdmissionRateLimitedError, requireCandidatePilotOperation } from './pilot-admission.mjs';
import { BODY_LIMIT_BYTES, BadInput, id, claimInput, retireInput, readInput, pageInput, commitInput, commitStatusInput, authClaims, activityAuthClaims, uniquePaths, validateSealedBatch } from './replica-contracts.mjs';
import {
  requireCurrentIndependentSyncFence, RuntimeSyncAccessRevokedError,
} from '../recovery/runtime-sync-fence.mjs';
import consentWorker from './consent-worker.mjs';
import logoutWorker from './logout-worker.mjs';
import cloudKeyWorker from './cloud-key-worker.mjs';
import { OnlineCommitConflict, commitOnlineSessionBatch, inspectOnlineSessionBatch, readOnlineSessionPage, writeOnlineBulk } from './online-session-store.mjs';
import { parseOnlineBatch, parseOnlinePage, parseOnlineReceiptQuery, parseOnlineProtocolQuery, parseOnlineConversionStage, parseOnlineConversionFinish, parseOnlineBulk } from './online-session-contract.mjs';
import { readOnlineProtocolState, stageOnlineConversionDocument, finishOnlineConversion } from './online-conversion-store.mjs';
import { commitEncryptedBatch, readAccessState, readCloudKeyPrecondition, readCommitOutcome, readDocumentPage, readReceiptState, readReplicaControl, readRightsAccessState, readRightsDocumentPage, readSnapshot } from './d1-document-store.mjs';
import { requireIndependentOwnerFence, readOpenRecoveryGeneration } from '../recovery/independent-owner-fence.mjs';
import { requireIndependentAccountAccess } from '../recovery/account-erasure-denials.mjs';
import { recordKindeForegroundActivity } from '../auth/kinde-foreground-activity.mjs';
import { fetchPrivateAuthGate } from '../auth/private-auth-gate-response.mjs';
import {
  mutationResponse, prepareReplicaClaim, prepareReplicaRetirement, readPublicCheckpointClock,
  readReplicaMutationReceipt, readReplicaMutationOutcome, fenceUncommittedReplicaMutation, writeReplicaMutation,
} from './replica-maintenance.mjs';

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

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}
async function payloadHash(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value)));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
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

async function handler(request, env) {
  const url = new URL(request.url);
  const route = url.pathname;
  const maxBodyBytes = BODY_LIMIT_BYTES.get(route);
  if (maxBodyBytes === undefined || !candidateApiRoutePolicy(route) || url.search !== '') {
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
  const guardedReply = async (body, status = 200) => {
    await recheckPilot();
    await requireCurrentIndependentSyncFence(env, claims, recoveryGeneration);
    return reply(body, status, route === '/v1/sync/control' || route === '/v1/sync/scan'
      ? { 'X-Logbook-Recovery-Generation': String(recoveryGeneration) } : {});
  };
  if (route === '/v1/sync/receipt') {
    const body = await jsonBounded(request, maxBodyBytes);
    const batchId = z.strictObject({ batchId: id }).safeParse(body);
    if (!batchId.success) throw new BadInput('invalid-input', 400);
    const state = await readReceiptState(env.DB, uid, consentRevision, fenceEpoch, batchId.data.batchId, claims.sessionHash);
    if (!state) throw new BadInput('access-revoked', 403);
    const { receipt } = state;
    return guardedReply({ receipt: receipt ? { requestHash: receipt.request_hash, revision: receipt.committed_revision,
      lastSeq: receipt.last_seq, consentRevision: receipt.consent_revision,
      replica: { slot: receipt.slot, replicaId: receipt.replica_id, generation: receipt.generation } } : null });
  }
  const raw = await jsonBounded(request, maxBodyBytes);
  if (route === '/v1/sync/online/bulk') {
    let input;
    try { input=parseOnlineBulk(raw); } catch { throw new BadInput('invalid-input',400); }
    if (input.expectedRecoveryGeneration!==recoveryGeneration) throw new BadInput('revision-changed',409);
    return guardedReply(await writeOnlineBulk(env,claims,input,recoveryGeneration,recheckMutation));
  }
  if (route === '/v1/sync/online/status' || route === '/v1/sync/online/convert/stage'
    || route === '/v1/sync/online/convert/finish') {
    let input;
    try {
      input = route === '/v1/sync/online/status' ? parseOnlineProtocolQuery(raw)
        : route === '/v1/sync/online/convert/stage' ? parseOnlineConversionStage(raw) : parseOnlineConversionFinish(raw);
    } catch { throw new BadInput('invalid-input', 400); }
    if (input.expectedRecoveryGeneration !== recoveryGeneration) throw new BadInput('revision-changed', 409);
    const result = route === '/v1/sync/online/status' ? await readOnlineProtocolState(env, claims, input)
      : route === '/v1/sync/online/convert/stage' ? await stageOnlineConversionDocument(env, claims, input, recheckMutation)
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
  if (route === '/v1/sync/commit/status') {
    // A conflict/timeout is ambiguous. The original CAS is impossible only
    // when one PRIMARY SQL snapshot sees an advanced revision and no receipt.
    const parsed = commitStatusInput.safeParse(raw);
    if (!parsed.success) throw new BadInput('invalid-input', 400);
    const input = parsed.data;
    if (input.consentRevision !== consentRevision
      || input.expectedFenceEpoch !== fenceEpoch) throw new BadInput('access-revoked', 403);
    const row = await readCommitOutcome(env.DB, uid, consentRevision, fenceEpoch,
      input.batchId, claims.sessionHash);
    if (!row || !Number.isSafeInteger(row.current_revision) || row.current_revision < 0) {
      throw new BadInput('access-revoked', 403);
    }
    if (row.existing_hash !== null) {
      if (row.existing_hash !== input.requestHash
        || row.existing_expected_revision !== input.expectedRevision
        || row.existing_consent_revision !== consentRevision
        || row.existing_fence_epoch !== fenceEpoch) {
        throw new BadInput('batch-id-conflict', 409);
      }
      // Historical commit status is NOT an ACK: the client still needs the
      // exact ciphertext-bound receipt before touching its local journal.
      return guardedReply({ outcome: 'committed', currentRevision: row.current_revision });
    }
    return guardedReply({
      outcome: row.current_revision > input.expectedRevision ? 'not-committed' : 'inconclusive',
      currentRevision: row.current_revision,
    });
  }
  if (route === '/v1/sync/control') {
    if (!z.strictObject({}).safeParse(raw).success) throw new BadInput('invalid-input', 400);
    const control = await readReplicaControl(env.DB, uid, consentRevision, fenceEpoch, claims.sessionHash);
    if (!control) throw new BadInput('access-revoked', 403);
    // Account A and B may share epoch and revision during an A→B→A race.
    // Bind the control snapshot to its server-verified session owner.
    return guardedReply({ uid, ...control });
  }
  if (route === '/v1/sync/replica/status' || route === '/v1/sync/replica/cancel') {
    // The two strict schemas are disjoint: a status lookup proves absence
    // for the exact original mutation body, never just a shared mutationId.
    const claim = claimInput.safeParse(raw);
    const retirement = claim.success ? null : retireInput.safeParse(raw);
    if (!claim.success && !retirement?.success) throw new BadInput('invalid-input', 400);
    const input = claim.success ? claim.data : retirement.data;
    if (input.consentRevision !== consentRevision
      || input.expectedFenceEpoch !== fenceEpoch) throw new BadInput('access-revoked', 403);
    // Only the primary can establish non-commit under a concurrent lost ACK.
    // This single SELECT prevents a receipt/revision time-of-check race.
    let row = await readReplicaMutationOutcome(env.DB, uid, consentRevision, fenceEpoch, input.mutationId, claims.sessionHash);
    if (!row) throw new BadInput('access-revoked', 403);
    if (route === '/v1/sync/replica/cancel' && row.existing_hash === null
      && row.current_revision === input.expectedRevision) {
      // A cancellation is a control revision fence, not a receipt or a data
      // mutation. The CAS and absent receipt are rechecked in the SQL write.
      await recheckMutation();
      await fenceUncommittedReplicaMutation(env.DB, uid, consentRevision, fenceEpoch, input, claims.sessionHash);
      row = await readReplicaMutationOutcome(env.DB, uid, consentRevision, fenceEpoch, input.mutationId, claims.sessionHash);
      if (!row) throw new BadInput('access-revoked', 403);
    }
    if (!Number.isSafeInteger(row.current_revision) || row.current_revision < 0) {
      throw new BadInput('cloud-unavailable', 503);
    }
    if (row.existing_hash !== null) {
      if (row.existing_hash !== await payloadHash(input)
        || row.existing_consent_revision !== consentRevision
        || row.existing_fence_epoch !== fenceEpoch
        || row.existing_expected_revision !== input.expectedRevision) {
        throw new BadInput('mutation-id-conflict', 409);
      }
      return guardedReply({ outcome: 'committed', currentRevision: row.current_revision });
    }
    return guardedReply({
      outcome: row.current_revision > input.expectedRevision ? 'not-committed' : 'inconclusive',
      currentRevision: row.current_revision,
    });
  }
  if (route === '/v1/sync/replica/claim' || route === '/v1/sync/replica/retire') {
    const isClaim = route === '/v1/sync/replica/claim';
    const claim = isClaim ? claimInput.safeParse(raw) : null;
    const retirement = isClaim ? null : retireInput.safeParse(raw);
    const input = claim?.success ? claim.data : retirement?.success ? retirement.data : null;
    if (!input) throw new BadInput('invalid-input', 400);
    if (input.consentRevision !== consentRevision) throw new BadInput('access-revoked', 403);
    if (input.expectedFenceEpoch !== fenceEpoch) throw new BadInput('replica-fenced-or-conflict', 409);
    const hash = await payloadHash(input);
    const existing = await readReplicaMutationReceipt(env.DB, uid, consentRevision, fenceEpoch, input.mutationId, claims.sessionHash);
    if (existing) {
      if (existing.request_hash !== hash) throw new BadInput('mutation-id-conflict', 409);
      return guardedReply(mutationResponse(input.mutationId, existing, true));
    }
    const control = await readReplicaControl(env.DB, uid, consentRevision, fenceEpoch, claims.sessionHash);
    if (!control) throw new BadInput('access-revoked', 403);
    if (control.revision !== input.expectedRevision) throw new BadInput('replica-fenced-or-conflict', 409);
    let selected;
    if (claim?.success) {
      // Public Protocol 3 clocks in AEAD-associated metadata provide a bounded
      // server-side cross-check; the client must separately AEAD-open a full
      // account scan before checkpoint adoption.
      const cloudClock = await readPublicCheckpointClock(env.DB, uid, fenceEpoch, claims.sessionHash);
      if (canonical(cloudClock) !== canonical(claim.data.checkpointClock)) {
        throw new BadInput('checkpoint-changed', 409);
      }
      selected = prepareReplicaClaim(control, cloudClock,
        claim.data.candidateReplicaId, claim.data.currentReplica);
    } else if (retirement?.success) {
      selected = prepareReplicaRetirement(control, retirement.data.replica, retirement.data.confirmation);
    } else {
      throw new BadInput('invalid-input', 400);
    }
    if (selected === 'capacity') throw new BadInput('replica-capacity', 409);
    if (!selected) throw new BadInput('replica-fenced-or-conflict', 409);
    const mutation = {
      ...selected, mutationId: input.mutationId, hash,
      expectedRevision: input.expectedRevision, fenceEpoch, consentRevision,
      sessionHash: claims.sessionHash,
    };
    let stored;
    try {
      await recheckMutation();
      stored = await writeReplicaMutation(env.DB, uid, mutation);
    } catch (error) {
      if (error instanceof PilotAdmissionRateLimitedError) throw error;
      const saved = await readReplicaMutationReceipt(env.DB, uid, consentRevision, fenceEpoch, input.mutationId, claims.sessionHash);
      if (saved) {
        if (saved.request_hash !== hash) throw new BadInput('mutation-id-conflict', 409);
        return guardedReply(mutationResponse(input.mutationId, saved, true));
      }
      const missingKey = isClaim && String(error?.message).includes('replica-cloud-key-required');
      const state = missingKey
        ? await readCloudKeyPrecondition(env.DB, uid, fenceEpoch, claims.sessionHash)
        : await readAccessState(env.DB, uid, fenceEpoch, claims.sessionHash);
      if (state?.status !== 'active' || state.consent_revision !== consentRevision
        || state.fence_epoch !== fenceEpoch) throw new BadInput('access-revoked', 403);
      if (state.revision !== input.expectedRevision
        || /replica-control-fenced|replica-id-reuse|UNIQUE constraint|replica-regression/i.test(String(error?.message))) {
        throw new BadInput('replica-fenced-or-conflict', 409);
      }
      if (isClaim && String(error?.message).includes('replica-capacity')) {
        throw new BadInput('replica-capacity', 409);
      }
      if (missingKey && state.revision === 0 && state.stored_keys === 0 && state.issued_keys === 0
        && state.documents === 0 && state.replicas === 0
        && state.receipts === 0 && state.mutations === 0 && state.erasures === 0) {
        throw new BadInput('cloud-key-required', 428);
      }
      throw error;
    }
    return guardedReply(mutationResponse(input.mutationId, stored, false));
  }
  if (route === '/v1/sync/scan') {
    const parsed = pageInput.safeParse(raw);
    if (!parsed.success) throw new BadInput('invalid-input', 400);
    const page = await readDocumentPage(env.DB, uid, consentRevision, fenceEpoch, parsed.data.after, parsed.data.expectedRevision, claims.sessionHash);
    if (page.kind === 'access-revoked') throw new BadInput('access-revoked', 403);
    if (page.kind === 'snapshot-changed') throw new BadInput('snapshot-changed', 409);
    const { kind: _kind, ...data } = page;
    return guardedReply(data);
  }
  if (route === '/v1/sync/read') {
    const parsed = readInput.safeParse(raw);
    if (!parsed.success || !uniquePaths(parsed.data.paths)) throw new BadInput('invalid-input', 400);
    const snapshot = await readSnapshot(env.DB, uid, consentRevision, fenceEpoch, parsed.data.paths, claims.sessionHash);
    if (!snapshot) throw new BadInput('access-revoked', 403);
    return guardedReply(snapshot);
  }
  const parsed = commitInput.safeParse(raw);
  if (!parsed.success) throw new BadInput('invalid-input', 400);
  const input = parsed.data;
  if (input.consentRevision !== consentRevision) throw new BadInput('access-revoked', 403);
  if (input.expectedFenceEpoch !== fenceEpoch) throw new BadInput('replica-fenced-or-conflict', 409);
  validateSealedBatch(input);
  const hash = await payloadHash(input);
  const initial = await readReceiptState(env.DB, uid, consentRevision, fenceEpoch, input.batchId, claims.sessionHash);
  if (!initial) throw new BadInput('access-revoked', 403);
  const existing = initial.receipt;
  if (existing) {
    if (existing.request_hash !== hash) throw new BadInput('batch-id-conflict', 409);
    return guardedReply({ batchId: input.batchId, revision: existing.committed_revision, lastSeq: existing.last_seq, replayed: true });
  }
  let committed;
  try {
    await recheckMutation();
    committed = await commitEncryptedBatch(env.DB, uid, fenceEpoch, input, hash, claims.sessionHash);
  } catch (error) {
    if (error instanceof PilotAdmissionRateLimitedError) throw error;
    // Lost response is not evidence of no commit. Check the persisted receipt.
    const state = await readReceiptState(env.DB, uid, consentRevision, fenceEpoch, input.batchId, claims.sessionHash);
    if (!state) throw new BadInput('access-revoked', 403);
    const { receipt } = state;
    if (receipt) {
      if (receipt.request_hash !== hash) throw new BadInput('batch-id-conflict', 409);
      return guardedReply({ batchId: input.batchId, revision: receipt.committed_revision, lastSeq: receipt.last_seq, replayed: true });
    }
    if (state.revision !== input.expectedRevision || /sync-fenced|UNIQUE constraint/i.test(String(error?.message))) {
      throw new BadInput('replica-fenced-or-conflict', 409);
    }
    throw error;
  }
  return guardedReply({ ...committed, replayed: false });
}

export default {
  async fetch(request, env) {
    const route = new URL(request.url).pathname;
    if (route === CANDIDATE_PILOT_ATTESTATION_PATH || route === PUBLIC_FITNESS_ATTESTATION_PATH) {
      return attestCandidatePilot(request, env);
    }
    if (route === '/v1/consent/status' || route === '/v1/consent/initial' || route === '/v1/consent/reaccept' || route === '/v1/consent/withdraw') {
      return consentWorker.fetch(request, env);
    }
    if (route === '/v1/auth/logout') return logoutWorker.fetch(request, env);
    if (route === '/v1/cloud-key/sync' || route === '/v1/cloud-key/recovery-inspect'
      || route === '/v1/cloud-key/rights-export') {
      return cloudKeyWorker.fetch(request, env);
    }
    try { return await handler(request, env); }
    catch (error) {
      if (error instanceof BadInput) return reply({ error: error.message }, error.status);
      if (error instanceof PilotAdmissionRateLimitedError) return reply({ error: 'rate-limited' }, 429);
      if (error instanceof RuntimeSyncAccessRevokedError) return reply({ error: 'access-revoked' }, 403);
      if (error instanceof OnlineCommitConflict) {
        if (error.code === 'access-revoked' || error.code === 'session-replaced') return reply({ error: 'access-revoked' }, 403);
        if (['revision-changed', 'batch-id-conflict', 'recovery-generation-changed'].includes(error.code)) return reply({ error: 'revision-changed' }, 409);
        return reply({ error: 'cloud-unavailable' }, 503);
      }
      // No exception message, health plaintext, SQL statement or identity in API response.
      return reply({ error: 'cloud-unavailable' }, 503);
    }
  },
};
