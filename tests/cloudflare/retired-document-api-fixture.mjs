// Historic SQL and client journeys use this isolated adapter. The deployed Worker does not import it.
import { z } from 'zod';
import { RETIRED_ACCOUNT_SYNC_ROUTES } from '../../cloudflare/public-d1-route-list.mjs';
import onlineApi, { createDocumentApi } from '../../cloudflare/api/worker.mjs';
import { PilotAdmissionRateLimitedError } from '../../cloudflare/api/pilot-admission.mjs';
import { BadInput, pageInput } from '../../cloudflare/api/replica-contracts.mjs';
import {
  id, claimInput, retireInput, readInput, commitInput, commitStatusInput, uniquePaths, validateSealedBatch,
} from './retired-replica-contracts.mjs';
import {
  commitEncryptedBatch, readAccessState, readCloudKeyPrecondition, readCommitOutcome,
  readDocumentPage, readReceiptState, readReplicaControl, readSnapshot,
} from './retired-document-store.mjs';
import {
  mutationResponse, prepareReplicaClaim, prepareReplicaRetirement, readPublicCheckpointClock,
  readReplicaMutationReceipt, readReplicaMutationOutcome, fenceUncommittedReplicaMutation, writeReplicaMutation,
} from './retired-replica-maintenance.mjs';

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

async function handleRetiredSync({ route, env, claims, raw, recoveryGeneration, recheckMutation, guardedReply: reply }) {
  const { uid, healthConsentRevision: consentRevision, fenceEpoch } = claims;
  const headers = route === '/v1/sync/control' || route === '/v1/sync/scan'
    ? { 'X-Logbook-Recovery-Generation': String(recoveryGeneration) } : {};
  const guardedReply = (body, status = 200) => reply(body, status, headers);
  if (route === '/v1/sync/receipt') {
    const batchId = z.strictObject({ batchId: id }).safeParse(raw);
    if (!batchId.success) throw new BadInput('invalid-input', 400);
    const state = await readReceiptState(env.DB, uid, consentRevision, fenceEpoch, batchId.data.batchId, claims.sessionHash);
    if (!state) throw new BadInput('access-revoked', 403);
    const { receipt } = state;
    return guardedReply({ receipt: receipt ? { requestHash: receipt.request_hash, revision: receipt.committed_revision,
      lastSeq: receipt.last_seq, consentRevision: receipt.consent_revision,
      replica: { slot: receipt.slot, replicaId: receipt.replica_id, generation: receipt.generation } } : null });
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

const retiredApi = createDocumentApi(handleRetiredSync);

export default {
  fetch(request, env) {
    const target = request.headers.get('x-original-route');
    const retired = RETIRED_ACCOUNT_SYNC_ROUTES.includes(new URL(request.url).pathname)
      || RETIRED_ACCOUNT_SYNC_ROUTES.includes(target);
    return (retired ? retiredApi : onlineApi).fetch(request, env);
  },
};
