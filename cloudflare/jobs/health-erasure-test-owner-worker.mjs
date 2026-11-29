import { runTestOwnerHealthErasureTick } from './health-erasure-worker.mjs';

const TEST_OWNER_UID = /^k_[A-Za-z0-9_-]{43}$/;

// This entry point has no account-deletion or inactivity lane. The actual
// erasure authority remains the two independent D1 primaries and their fences.
export default {
  async scheduled(_event, env) {
    if (env?.CF06_TEST_ENABLED !== 'enabled' || env.CF06_TEST_MODE !== 'health-only') {
      return { outcome: 'paused' };
    }
    const uid = env.CF06_TEST_OWNER_UID;
    const pin = env.CF06_RECOVERY_GENERATION;
    const expiry = env.CF06_TEST_EXPIRES_AT;
    if (typeof uid !== 'string' || !TEST_OWNER_UID.test(uid)
      || typeof pin !== 'string' || !/^[1-9][0-9]{0,15}$/.test(pin)
      || !Number.isSafeInteger(Number(pin)) || String(Number(pin)) !== pin
      || typeof expiry !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(expiry)) {
      return { outcome: 'paused' };
    }
    const until = Date.parse(expiry);
    const remaining = until - Date.now();
    if (!Number.isFinite(remaining) || new Date(until).toISOString().replace('.000Z', 'Z') !== expiry
      || remaining <= 0 || remaining > 7 * 24 * 60 * 60 * 1000) return { outcome: 'paused' };
    return runTestOwnerHealthErasureTick(env.DB, env.RECOVERY_DB, Number(pin), uid);
  },
};
