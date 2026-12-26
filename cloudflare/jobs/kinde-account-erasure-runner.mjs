import { acceptKindeAccountErasure } from './kinde-account-erasure-requests.mjs';
import { runKindeAccountErasureAppStep } from './kinde-account-erasure-app-step.mjs';
import { runKindeAccountErasureProviderStep } from './kinde-account-erasure-provider-step.mjs';

import { QUALIFIED_INTENT_COLUMNS, intentFromRow } from './kinde-erasure-intent.mjs';
import { D1_NOW_MS } from '../sql/d1-time.mjs';

const UID = /^k_[A-Za-z0-9_-]{43}$/;
// Bounds the rows read per tick while a long history of terminal owners is
// crossed in a few ticks instead of one tick each.
const SCAN_WINDOW = 50;

/**
 * Candidate-only dispatcher: at most one owner step per tick, chosen in a
 * bounded keyset window that skips terminal and deferred rows. The separate
 * durable sweep checkpoint advances on blocked or invalid rows, so that no
 * single owner stops the others, and starts a new sweep at null. The cursor
 * is not an authorization, lease, or proof of completion.
 *
 * @param {Parameters<typeof acceptKindeAccountErasure>[0]} db
 * @param {Parameters<typeof acceptKindeAccountErasure>[1]} recoveryDb
 * @param {string | null} [after]
 * @param {Parameters<typeof runKindeAccountErasureProviderStep>[3] | null} [provider]
 * @param {number | null} [expectedRecoveryGeneration]
 */
export async function runOneKindeAccountErasureStep(db, recoveryDb, after = null, provider = null, expectedRecoveryGeneration = null) {
  if (!db || !recoveryDb || db === recoveryDb) throw new Error('kinde-erasure-runner-unavailable');
  if (after !== null && (typeof after !== 'string' || !UID.test(after))) {
    throw new TypeError('invalid-kinde-erasure-runner-cursor');
  }
  const page = await db.withSession('first-primary').prepare(`
    SELECT ${QUALIFIED_INTENT_COLUMNS},
      CASE WHEN r.uid IS NULL THEN 0 ELSE 1 END AS accepted,
      CASE WHEN c.uid IS NULL THEN 0 ELSE 1 END AS recorded,
      CASE WHEN retry.retry_after_ms > ${D1_NOW_MS} THEN 1 ELSE 0 END AS deferred
    FROM (
      SELECT * FROM kinde_account_erasure_intents WHERE uid > ? ORDER BY uid LIMIT ${SCAN_WINDOW}
    ) i
    LEFT JOIN kinde_account_erasure_requests r ON r.uid = i.uid
    LEFT JOIN kinde_account_erasure_completions c ON c.uid = i.uid
    LEFT JOIN kinde_account_erasure_retries retry ON retry.uid = i.uid
    ORDER BY i.uid
  `).bind(after ?? '').all();
  if (page?.success !== true || !Array.isArray(page.results)) throw new Error('kinde-erasure-runner-unavailable');
  if (page.results.length === 0) return { nextCursor: null, result: { outcome: 'idle' } };
  // A recorded terminal row is skipped, not exposed as a fresh receipt.
  const row = page.results.find(({ recorded, deferred }) => recorded !== 1 && deferred !== 1)
    ?? page.results.at(-1);
  const nextCursor = row.uid;
  // Without a valid key the durable cursor could not move past this row.
  if (typeof nextCursor !== 'string' || !UID.test(nextCursor) || nextCursor <= (after ?? '')) {
    throw new Error('kinde-erasure-runner-unavailable');
  }
  if (row.recorded === 1) return { nextCursor, result: { outcome: 'already-recorded' } };
  if (row.deferred === 1) return { nextCursor, result: { outcome: 'deferred' } };
  const intent = intentFromRow(row);
  // An unreadable decision authorizes nothing, but must not stop other owners.
  if (!intent) return { nextCursor, result: { outcome: 'invalid-intent' } };
  try {
    if (row.accepted === 0) {
      const accepted = await acceptKindeAccountErasure(db, recoveryDb, intent, expectedRecoveryGeneration);
      return { nextCursor, result: { outcome: accepted ? 'accepted' : 'contended' } };
    }
    const result = provider === null
      ? await runKindeAccountErasureAppStep(db, recoveryDb, intent, expectedRecoveryGeneration)
      : await runKindeAccountErasureProviderStep(db, recoveryDb, intent, provider, expectedRecoveryGeneration);
    return { nextCursor, result };
  } catch {
    // A blocked owner must not starve the rest of the sweep. Its durable
    // intent remains for the next sweep; no failure becomes a receipt.
    return { nextCursor, result: { outcome: 'blocked' } };
  }
}
