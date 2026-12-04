import { inspectRestoredOwnerCoverage } from './restore-preflight.mjs';
import { digestForIntent } from './account-erasure-denials.mjs';
import { QUALIFIED_INTENT_COLUMNS, intentFromRow } from '../jobs/kinde-erasure-intent.mjs';

// Operator-only diagnostic. Never mount this as an HTTP authorization endpoint.
// Bound the full-table reads so a large or ambiguous source fails closed instead
// of exhausting D1 Free quotas or reporting an incomplete scan as successful.
const MAX_OWNERS = 512;
// One metadata read per database. Counts saturate at the first unsupported
// row so a large installation cannot trigger an unbounded table scan here.
const COUNTS = Object.freeze({
  restored: `SELECT
    (SELECT COUNT(*) FROM (SELECT 1 FROM sync_subjects LIMIT ${MAX_OWNERS + 1})) AS owners,
    (SELECT COUNT(*) FROM (SELECT 1 FROM kinde_account_erasure_intents LIMIT ${MAX_OWNERS + 1})) AS accounts,
    (SELECT COUNT(*) FROM (SELECT 1 FROM auth_principals LIMIT ${MAX_OWNERS + 1})) AS principals,
    (SELECT COUNT(*) FROM (SELECT 1 FROM auth_sessions LIMIT ${MAX_OWNERS + 1})) AS sessions,
    (SELECT COUNT(*) FROM (SELECT 1 FROM sync_state LIMIT ${MAX_OWNERS + 1})) AS states,
    (SELECT COUNT(*) FROM (SELECT 1 FROM sync_receipts LIMIT ${MAX_OWNERS + 1})) AS receipts,
    (SELECT COUNT(*) FROM (SELECT 1 FROM sync_documents LIMIT ${MAX_OWNERS + 1})) AS documents`,
  independent: `SELECT singleton, mode, generation,
    EXISTS (SELECT 1 FROM recovery_erasure_cutoffs WHERE finalized = 0) AS pending_cutoff,
    (SELECT COUNT(*) FROM (SELECT 1 FROM recovery_owner_fences LIMIT ${MAX_OWNERS + 1})) AS owners,
    (SELECT COUNT(*) FROM (SELECT 1 FROM recovery_account_erasure_denials LIMIT ${MAX_OWNERS + 1})) AS accounts
    FROM recovery_control WHERE singleton = 1`,
});
const RESTORED_SQL = `SELECT uid, status, consent_revision, fence_epoch,
  erased_before_revision FROM sync_subjects ORDER BY uid LIMIT ?`;
const INDEPENDENT_SQL = `SELECT uid, status, consent_revision, fence_epoch,
  erased_before_revision, change_seq FROM recovery_owner_fences
  ORDER BY uid LIMIT ?`;
// The account census is independent of consent: a denied identity may never
// have created a sync_subjects row. Read only proof metadata, not credentials.
const ACCOUNT_SQL = `SELECT ${QUALIFIED_INTENT_COLUMNS}, p.status AS principal_status,
  p.auth_epoch AS principal_epoch, r.uid AS request_uid, r.prior_auth_epoch,
  r.receipt_hash AS request_hash, r.reauthenticated_at_ms AS request_auth_ms,
  r.requested_at_ms, c.uid AS completion_uid, c.completed_at_ms,
  EXISTS (SELECT 1 FROM kinde_erasure_targets t WHERE t.uid = i.uid) AS target_present
  FROM kinde_account_erasure_intents i
  LEFT JOIN auth_principals p ON p.uid = i.uid
  LEFT JOIN kinde_account_erasure_requests r ON r.uid = i.uid
  LEFT JOIN kinde_account_erasure_completions c ON c.uid = i.uid
  ORDER BY i.uid LIMIT ?`;
const DENIAL_SQL = `SELECT d.uid, d.intent_digest FROM recovery_account_erasure_denials d
  ORDER BY d.uid LIMIT ?`;
// Identity-only principals are real accounts even before first health consent.
const PRINCIPAL_SQL = `SELECT uid, status, auth_epoch FROM auth_principals
  ORDER BY uid LIMIT ?`;
// Bounded, read-only witnesses of application writes during a diagnostic scan.
// No business plaintext or ADK is read; this is NOT post-bookmark history.
const APPLICATION_WITNESS_SQL = Object.freeze({
  sessions: `SELECT token_hash, uid, auth_epoch, csrf_hash, issued_at_ms,
    idle_expires_at_ms, absolute_expires_at_ms, revoked_at_ms
    FROM auth_sessions ORDER BY token_hash LIMIT ?`,
  states: 'SELECT uid, revision FROM sync_state ORDER BY uid LIMIT ?',
  receipts: `SELECT uid, batch_id, request_hash, committed_revision, last_seq
    FROM sync_receipts ORDER BY uid, batch_id LIMIT ?`,
  documents: `SELECT uid, path, revision, length(envelope_json) AS envelope_length
    FROM sync_documents ORDER BY uid, path LIMIT ?`,
});

class CensusFailure extends Error {
  constructor(reason) { super(reason); this.reason = reason; }
}
const blocked = reason => ({ outcome: 'blocked', reason });
function requireEvidence(value, reason) {
  if (!value) throw new CensusFailure(reason);
}

function firstPrimary(db) {
  requireEvidence(db && typeof db.withSession === 'function', 'scan-unavailable');
  const conn = db.withSession('first-primary');
  requireEvidence(conn && typeof conn.prepare === 'function', 'scan-unavailable');
  return conn;
}
function count(value) {
  requireEvidence(Number.isSafeInteger(value) && value >= 0, 'scan-invalid-count');
  requireEvidence(value <= MAX_OWNERS, 'coverage-limit-exceeded');
  return value;
}
async function registryMetadata(independent) {
  const registry = await independent.prepare(COUNTS.independent).first();
  requireEvidence(registry && registry.singleton === 1 && registry.mode === 'sealed'
    && Number.isSafeInteger(registry.generation) && registry.generation >= 1,
  'independent-authority-not-sealed');
  requireEvidence(registry.pending_cutoff === 0, 'terminal-erasure-cutoff-pending');
  return registry;
}
function metadata(app, registry) {
  const restoredCount = count(app?.owners);
  const independentCount = count(registry?.owners);
  requireEvidence(restoredCount > 0 && independentCount > 0,
    'independent-coverage-empty');
  requireEvidence(restoredCount === independentCount, 'owner-coverage-mismatch');
  return { generation: registry.generation, restoredCount, independentCount,
    intentCount: count(app?.accounts), denialCount: count(registry?.accounts),
    principalCount: count(app?.principals),
    sessionCount: count(app?.sessions), stateCount: count(app?.states),
    receiptCount: count(app?.receipts), documentCount: count(app?.documents) };
}
function normalizedRows(rows, independent) {
  requireEvidence(Array.isArray(rows), 'scan-unavailable');
  let previous = '';
  return rows.map(row => {
    requireEvidence(row && typeof row.uid === 'string'
      && row.uid.length > 0 && row.uid.length <= 128
      && row.uid.trim() === row.uid && !row.uid.includes('/')
      && row.uid > previous, 'scan-owner-order-or-format-invalid');
    previous = row.uid;
    if (independent) {
      requireEvidence(Number.isSafeInteger(row.change_seq) && row.change_seq >= 1,
        'independent-row-sequence-invalid');
    }
    return {
      uid: row.uid, status: row.status,
      consentRevision: row.consent_revision, fenceEpoch: row.fence_epoch,
      erasedBeforeRevision: row.erased_before_revision,
      ...(independent ? { changeSeq: row.change_seq } : {}),
    };
  });
}
async function readBoundedRows(conn, sql) {
  const response = await conn.prepare(sql).bind(MAX_OWNERS + 1).all();
  requireEvidence(response?.success === true && Array.isArray(response.results),
    'scan-unavailable');
  requireEvidence(response.results.length <= MAX_OWNERS, 'coverage-limit-exceeded');
  return response.results;
}
async function readRows(conn, sql, independent) {
  return normalizedRows(await readBoundedRows(conn, sql), independent);
}
async function readAccountSnapshot(restored, independent) {
  return {
    intents: await readBoundedRows(restored, ACCOUNT_SQL),
    denials: await readBoundedRows(independent, DENIAL_SQL),
    principals: await readBoundedRows(restored, PRINCIPAL_SQL),
  };
}

async function readApplicationWriteWitness(restored, counts) {
  const snapshot = {};
  const expected = {
    sessions: counts.sessionCount, states: counts.stateCount,
    receipts: counts.receiptCount, documents: counts.documentCount,
  };
  for (const [kind, sql] of Object.entries(APPLICATION_WITNESS_SQL)) {
    const rows = await readBoundedRows(restored, sql);
    requireEvidence(rows.length === expected[kind], 'application-write-count-changed-during-scan');
    snapshot[kind] = rows;
  }
  return snapshot;
}

async function inspectAccountCoverage({ intents, denials, principals }, subjects) {
  // A local decision awaiting independent denial or acceptance is not safe
  // to discard on restore. Reconcile it separately; never synthesize proof.
  requireEvidence(intents.every(row => row && row.request_uid !== null), 'account-erasure-intent-pending');
  requireEvidence(intents.length === denials.length, 'account-erasure-coverage-mismatch');
  let previous = '';
  for (let index = 0; index < intents.length; index += 1) {
    const row = intents[index];
    const deny = denials[index];
    requireEvidence(typeof row.uid === 'string' && /^k_[A-Za-z0-9_-]{43}$/.test(row.uid)
      && row.uid > previous && deny?.uid === row.uid, 'account-erasure-coverage-mismatch');
    previous = row.uid;
    const intent = intentFromRow(row);
    requireEvidence(intent, 'account-erasure-intent-invalid');
    const digest = await digestForIntent(intent);
    requireEvidence(deny.intent_digest === digest, 'account-erasure-denial-mismatch');
    requireEvidence(row.request_uid === row.uid
      && row.request_hash === row.receipt_hash && row.request_auth_ms === row.reauthenticated_at_ms
      && row.requested_at_ms === row.confirmed_at_ms
      && Number.isSafeInteger(row.prior_auth_epoch) && row.prior_auth_epoch >= row.auth_epoch
      && Number.isSafeInteger(row.principal_epoch) && row.principal_epoch === row.prior_auth_epoch + 1,
      'account-erasure-request-inconsistent');
    if (row.completion_uid === null) {
      requireEvidence(row.principal_status === 'disabled' && row.target_present === 1
        && row.completed_at_ms === null, 'account-erasure-request-inconsistent');
    } else {
      requireEvidence(row.completion_uid === row.uid && row.principal_status === 'deleted'
        && row.target_present === 0 && Number.isSafeInteger(row.completed_at_ms)
        && row.completed_at_ms >= row.confirmed_at_ms, 'account-erasure-completion-inconsistent');
    }
  }
  // An account created before health consent has no sync_subjects row.
  // Only a validated, independently denied erasure intent can cover it.
  const subjectsByUid = new Set(subjects.map(row => row.uid));
  const acceptedIntents = new Set(intents.map(row => row.uid));
  const principalUids = new Set();
  let previousPrincipal = '';
  for (const principal of principals) {
    requireEvidence(principal && typeof principal.uid === 'string'
      && principal.uid.length > 0 && principal.uid.length <= 128
      && principal.uid.trim() === principal.uid && !principal.uid.includes('/')
      && principal.uid > previousPrincipal
      && ['active', 'disabled', 'deleted'].includes(principal.status)
      && Number.isSafeInteger(principal.auth_epoch) && principal.auth_epoch >= 1,
    'identity-principal-snapshot-invalid');
    previousPrincipal = principal.uid;
    principalUids.add(principal.uid);
    requireEvidence(subjectsByUid.has(principal.uid) || acceptedIntents.has(principal.uid),
      'identity-only-principal-uncovered');
  }
  requireEvidence(subjects.every(row => principalUids.has(row.uid)),
    'identity-subject-principal-mismatch');
}

/**
 * Inspect ALL rows in the two independently supplied D1 bindings, not
 * caller-assembled owner lists. A sealed external registry and two equal
 * snapshots reduce accidental omissions, but they DO NOT prove a distributed
 * snapshot, trusted IAM, the original DB identity or historical completeness.
 * In particular, a write/restore between checks can still evade this read.
 * The only non-blocked result is "consistent-for-diagnostics-only".
 * Write witnesses detect observable races DURING the scan, not earlier events
 * erased by rollback; even matching witnesses are no proof of restore safety.
 */
export async function inspectRestoredD1Census(restoredDb, independentDb) {
  try {
    requireEvidence(restoredDb && independentDb && restoredDb !== independentDb,
      'independent-database-required');
    const restored = firstPrimary(restoredDb);
    const independent = firstPrimary(independentDb);
    // Bracket all application reads with independent statements that each
    // observe the seal, pending cutoffs and bounded counts in one SQL snapshot.
    const openingRegistry = await registryMetadata(independent);
    const before = metadata(await restored.prepare(COUNTS.restored).first(), openingRegistry);
    const firstRestored = await readRows(restored, RESTORED_SQL, false);
    const firstIndependent = await readRows(independent, INDEPENDENT_SQL, true);
    const firstAccounts = await readAccountSnapshot(restored, independent);
    const firstWrites = await readApplicationWriteWitness(restored, before);
    requireEvidence(firstRestored.length === before.restoredCount
      && firstIndependent.length === before.independentCount, 'owner-coverage-mismatch');

    requireEvidence(firstAccounts.intents.length === before.intentCount
      && firstAccounts.denials.length === before.denialCount, 'account-erasure-coverage-mismatch');
    requireEvidence(firstAccounts.principals.length === before.principalCount,
      'identity-principal-coverage-mismatch');

    // A second full read detects ordinary concurrent insert/update/delete,
    // while the final control generation check detects seal/unseal changes.
    // It is not an atomic barrier across databases or even across D1 queries.
    const secondRestored = await readRows(restored, RESTORED_SQL, false);
    const secondIndependent = await readRows(independent, INDEPENDENT_SQL, true);
    const secondAccounts = await readAccountSnapshot(restored, independent);
    const secondWrites = await readApplicationWriteWitness(restored, before);
    // Hash validation is asynchronous: the final seal/generation witness must
    // follow it, or a registry change during digesting can escape the check.
    await inspectAccountCoverage(secondAccounts, secondRestored);
    const closingApp = await restored.prepare(COUNTS.restored).first();
    const after = metadata(closingApp, await registryMetadata(independent));
    requireEvidence(secondAccounts.intents.length === after.intentCount
      && secondAccounts.denials.length === after.denialCount, 'account-erasure-coverage-mismatch');
    requireEvidence(secondAccounts.principals.length === after.principalCount,
      'identity-principal-coverage-mismatch');
    requireEvidence(before.generation === after.generation
      && before.restoredCount === after.restoredCount
      && before.independentCount === after.independentCount
      && before.principalCount === after.principalCount
      && before.sessionCount === after.sessionCount
      && before.stateCount === after.stateCount
      && before.receiptCount === after.receiptCount
      && before.documentCount === after.documentCount
      && JSON.stringify(firstWrites) === JSON.stringify(secondWrites)
      && JSON.stringify(firstRestored) === JSON.stringify(secondRestored)
      && JSON.stringify(firstIndependent) === JSON.stringify(secondIndependent)
      && JSON.stringify(firstAccounts) === JSON.stringify(secondAccounts),
    'coverage-changed-during-scan');

    return inspectRestoredOwnerCoverage(secondRestored, secondIndependent);
  } catch (error) {
    return blocked(error instanceof CensusFailure ? error.reason : 'scan-unavailable');
  }
}
