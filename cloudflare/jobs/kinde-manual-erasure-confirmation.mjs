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
 * @param {(db: any, request: Request) => Promise<{
 *   uid: string, authEpoch: number, authenticatedAtMs: number, sessionHash: string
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
  const proof = await completeReauthentication(db, request);
  if (!proof) return { outcome: 'reauthentication-rejected' };
  await readOpenRecoveryGeneration(recoveryDb, generation);

  const receipt = crypto.getRandomValues(new Uint8Array(32));
  const receiptHash = Array.from(receipt, byte => byte.toString(16).padStart(2, '0')).join('');
  receipt.fill(0);
  const intent = await recordKindeAccountErasureIntent(db, { ...proof, receiptHash });
  if (!intent) return { outcome: 'not-recorded' };

  // An uncertain denial/acceptance is not a success. The immutable intent is
  // sufficient for the candidate scheduler to reconcile this exact decision.
  const accepted = await acceptKindeAccountErasure(db, recoveryDb, intent, generation);
  return { outcome: accepted ? 'accepted' : 'pending' };
}
