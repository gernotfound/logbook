import { readOpenRecoveryGeneration } from '../recovery/independent-owner-fence.mjs';
import { acceptKindeAccountErasure, recordKindeAccountErasureIntent } from './kinde-account-erasure-requests.mjs';

/**
 * Candidate boundary after the owner explicitly confirmed account deletion and
 * completed the dedicated, one-use Kinde reauthentication. The independent
 * registry is checked before consuming OAuth state and again before recording
 * the irreversible intent. A failure after that INSERT leaves a durable intent
 * for the account runner; it must never be reported as completed erasure.
 *
 * This is deliberately not an HTTP route: the caller must separately enforce
 * the confirmed UI action, same-origin CSRF-protected start, provider callback,
 * production enrollment and recovery-generation authorization.
 *
 * @param {{withSession: (policy: 'first-primary') => any}} db
 * @param {{withSession: (policy: 'first-primary') => any}} recoveryDb
 * @param {(db: any, request: Request, generation: number) => Promise<{
 *   uid: string, authEpoch: number, authenticatedAtMs: number, sessionHash: string, receiptHash: string
 * } | null>} completeReauthentication
 * @param {Request} request
 * @param {number} expectedRecoveryGeneration Trusted deployment pin, not read from restorable D1.
 */
export async function confirmKindeManualErasure(db, recoveryDb, completeReauthentication, request, expectedRecoveryGeneration) {
  if (!db || !recoveryDb || db === recoveryDb || typeof completeReauthentication !== 'function'
    || !Number.isSafeInteger(expectedRecoveryGeneration) || expectedRecoveryGeneration < 1) {
    throw new Error('kinde-manual-erasure-unavailable');
  }
  const generation = await readOpenRecoveryGeneration(recoveryDb, expectedRecoveryGeneration);
  const proof = await completeReauthentication(db, request, generation);
  if (!proof) return { outcome: 'reauthentication-rejected' };
  await readOpenRecoveryGeneration(recoveryDb, generation);

  // The OAuth attempt already bound the hash of a 256-bit browser capability
  // to the one-use state. Never generate a receipt after disabling the owner:
  // the callback response itself might be lost.
  const intent = await recordKindeAccountErasureIntent(db, proof);
  if (!intent) return { outcome: 'not-recorded' };

  // An uncertain denial/acceptance is not a success. The immutable intent is
  // sufficient for the candidate scheduler to reconcile this exact decision.
  // Once recorded it cannot be withdrawn, so a failure here is never reported
  // to the owner as a request that did not start.
  let accepted = false;
  try { accepted = await acceptKindeAccountErasure(db, recoveryDb, intent, generation); }
  catch { /* The scheduler accepts the recorded intent later. */ }
  return { outcome: accepted ? 'accepted' : 'pending' };
}
