import { D1_NOW_MS } from '../sql/d1-time.mjs';
import { earliestKindeInactivityErasureAt } from './kinde-inactivity-time.mjs';
import { INTENT_COLUMNS, inactivityReceiptHash, intentFromRow, readErasureIntent } from './kinde-erasure-intent.mjs';
import { readOpenRecoveryGeneration } from '../recovery/independent-owner-fence.mjs';

const UID = /^k_[A-Za-z0-9_-]{43}$/;

/**
 * Trusted scanner only. SQL rechecks the observation and freezes access in
 * the same transaction as recording the decision. The independent deny is
 * still required for acceptance and cleanup. Pause never undoes a commit.
 * The expected recovery generation must come from trusted configuration,
 * not from the restorable D1 or an automatically refreshed registry read.
 * @param {{withSession: (policy: 'first-primary') => any}} db
 * @param {Parameters<typeof readOpenRecoveryGeneration>[0]} recoveryDb
 * @param {Awaited<ReturnType<typeof import('./kinde-inactivity-candidates.mjs').readKindeInactivityCandidates>>['candidates'][number]} candidate
 * @param {number} expectedRecoveryGeneration
 * @param {{epoch: number, token: string} | null} [traversalLease] candidate scheduler witness
 */
export async function recordKindeInactivityErasureIntent(db, recoveryDb, candidate, expectedRecoveryGeneration, traversalLease = null) {
  if (!db || !recoveryDb || db === recoveryDb
    || !Number.isSafeInteger(expectedRecoveryGeneration) || expectedRecoveryGeneration < 1
    || (traversalLease !== null && (!Number.isSafeInteger(traversalLease.epoch) || traversalLease.epoch < 1
      || typeof traversalLease.token !== 'string' || !/^[0-9a-f]{64}$/.test(traversalLease.token)))
    || !candidate || typeof candidate.uid !== 'string' || !UID.test(candidate.uid)
    || !Number.isSafeInteger(candidate.authEpoch) || candidate.authEpoch < 1 || candidate.authEpoch >= Number.MAX_SAFE_INTEGER
    || !Number.isSafeInteger(candidate.generation) || candidate.generation < 1
    || !Number.isSafeInteger(candidate.eligibleAtMs)
    || earliestKindeInactivityErasureAt(candidate.lastRecordedAtMs) !== candidate.eligibleAtMs) {
    throw new TypeError('invalid-kinde-inactivity-decision');
  }
  const { uid, authEpoch, generation, lastRecordedAtMs, eligibleAtMs } = candidate;
  const receiptHash = await inactivityReceiptHash(uid, authEpoch, candidate, expectedRecoveryGeneration);
  try { await readOpenRecoveryGeneration(recoveryDb, expectedRecoveryGeneration); }
  catch { throw new Error('kinde-inactivity-decision-unavailable'); }
  let confirmedNoChange = false;
  try {
    const result = await db.withSession('first-primary').prepare(`
      INSERT INTO kinde_account_erasure_intents (${INTENT_COLUMNS})
      SELECT p.uid, p.auth_epoch, ?, NULL, ${D1_NOW_MS}, c.generation,
        COALESCE(a.last_recorded_at_ms, p.verified_at_ms), ?, NULL
      FROM auth_principals p LEFT JOIN kinde_account_activity a ON a.uid = p.uid
      JOIN kinde_erasure_targets target ON target.uid = p.uid
      CROSS JOIN kinde_inactivity_control c
      WHERE p.uid = ? AND p.auth_epoch = ? AND p.status = 'active'
        AND c.singleton = 1 AND c.mode = 'enabled' AND c.generation = ?
        AND typeof(COALESCE(a.last_recorded_at_ms, p.verified_at_ms)) = 'integer'
        AND COALESCE(a.last_recorded_at_ms, p.verified_at_ms) = ? AND ? <= ${D1_NOW_MS}
        AND (? IS NULL OR EXISTS (SELECT 1 FROM kinde_inactivity_enqueue_checkpoint q
          WHERE q.singleton = 1 AND q.lease_epoch = ? AND q.lease_token = ?
            AND q.policy_generation = c.generation AND q.recovery_generation = ?
            AND q.lease_until_ms > ${D1_NOW_MS}))
        AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_intents i WHERE i.uid = p.uid)
        AND NOT EXISTS (SELECT 1 FROM auth_sessions t WHERE t.uid = p.uid AND t.auth_epoch = p.auth_epoch
          AND t.revoked_at_ms IS NULL AND t.issued_at_ms <= ${D1_NOW_MS}
          AND t.idle_expires_at_ms > ${D1_NOW_MS} AND t.absolute_expires_at_ms > ${D1_NOW_MS})
    `).bind(receiptHash, eligibleAtMs, uid, authEpoch, generation, lastRecordedAtMs, eligibleAtMs,
      traversalLease?.epoch ?? null, traversalLease?.epoch ?? null, traversalLease?.token ?? null,
      expectedRecoveryGeneration).run();
    confirmedNoChange = result?.success === true && result.meta?.changes === 0;
  } catch { /* Only an exact primary read can recover an ambiguous insert. */ }
  try {
    const row = await readErasureIntent(db, uid, authEpoch, receiptHash);
    const intent = intentFromRow(row);
    if (intent?.uid === uid && intent.authEpoch === authEpoch && intent.receiptHash === receiptHash
      && intent.inactivity?.generation === generation && intent.inactivity.lastRecordedAtMs === lastRecordedAtMs
      && intent.inactivity.eligibleAtMs === eligibleAtMs) {
      const principal = await db.withSession('first-primary').prepare(`
        SELECT status FROM auth_principals WHERE uid = ? AND auth_epoch >= ?
      `).bind(uid, authEpoch).first();
      if (principal?.status === 'disabled' || principal?.status === 'deleted') {
        await readOpenRecoveryGeneration(recoveryDb, expectedRecoveryGeneration);
        return intent;
      }
      throw new Error('unproven-freeze');
    }
    if (confirmedNoChange && row === null) {
      await readOpenRecoveryGeneration(recoveryDb, expectedRecoveryGeneration);
      return null;
    }
  } catch {
    // Without current primary evidence, no decision receipt is returned.
  }
  throw new Error('kinde-inactivity-decision-unavailable');
}
