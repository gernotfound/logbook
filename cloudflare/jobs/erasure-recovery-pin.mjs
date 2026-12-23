/**
 * The recovery generation authorized by trusted deployment configuration.
 * Null pauses every erasure path: an unpinned run must never adopt the
 * generation currently stored in a restorable or reopened registry.
 * @param {any} env
 * @returns {number | null}
 */
export function pinnedRecoveryGeneration(env) {
  const pin = env?.CF06_RECOVERY_GENERATION;
  if (typeof pin !== 'string' || pin.length > 16) return null;
  const generation = Number(pin);
  return Number.isSafeInteger(generation) && generation >= 1 && String(generation) === pin ? generation : null;
}
