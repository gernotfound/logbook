// Hypothetical CF-00 budget, not real provider metering.
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export const FREE_LIMITS_2026_12_01 = Object.freeze({
  workerRequestsPerDay: 100_000, d1RowsReadPerDay: 5_000_000,
  d1RowsWrittenPerDay: 100_000, d1BytesPerDatabase: 500_000_000,
  kindeMonthlyActiveUsers: 10_500, kindeM2mTokensIncluded: 2_000,
});

const PROFILES = Object.freeze({
  light: Object.freeze({ requestPerUserDay: 12, readPerUserDay: 120, writtenPerUserDay: 18, storedKiBPerUser: 128, annualGrowthKiBPerUser: 48 }),
  typical: Object.freeze({ requestPerUserDay: 30, readPerUserDay: 600, writtenPerUserDay: 55, storedKiBPerUser: 256, annualGrowthKiBPerUser: 128 }),
  heavy: Object.freeze({ requestPerUserDay: 70, readPerUserDay: 3500, writtenPerUserDay: 125, storedKiBPerUser: 512, annualGrowthKiBPerUser: 256 }),
});


/**
 * Sensitivity only: authentication mail and erasure jobs have different billing units.
 * Password-based returning logins do not imply an email per login; M2M token
 * generation occurs after a validated erasure lease, not for each user login.
 */
export function estimateMonthlyAccountFlows(users, {
  signupPercent = 100, resetPercent = 10, erasurePercent = 1,
  providerAttemptsPerErasure = 1, passwordlessEmailLoginsPerUser = 0,
} = {}) {
  if (!Number.isSafeInteger(users) || users < 0) throw new RangeError('invalid user count');
  for (const percent of [signupPercent, resetPercent, erasurePercent]) {
    if (!Number.isSafeInteger(percent) || percent < 0 || percent > 100) {
      throw new RangeError('invalid monthly percentage');
    }
  }
  if (!Number.isSafeInteger(providerAttemptsPerErasure) || providerAttemptsPerErasure < 1
    || providerAttemptsPerErasure > 100
    || !Number.isSafeInteger(passwordlessEmailLoginsPerUser)
    || passwordlessEmailLoginsPerUser < 0 || passwordlessEmailLoginsPerUser > 31) {
    throw new RangeError('invalid monthly frequency');
  }
  const percentOf = percent => Number((BigInt(users) * BigInt(percent) + 99n) / 100n);
  const signups = percentOf(signupPercent), resets = percentOf(resetPercent);
  const erasures = percentOf(erasurePercent);
  const authEmails = signups + resets + users * passwordlessEmailLoginsPerUser;
  const m2mTokens = erasures * providerAttemptsPerErasure;
  if (!Number.isSafeInteger(authEmails) || !Number.isSafeInteger(m2mTokens)) {
    throw new RangeError('monthly estimate too large');
  }
  return {
    users, signups, resets, erasures, authEmails, m2mTokens,
    m2mTokenLimit: FREE_LIMITS_2026_12_01.kindeM2mTokensIncluded,
    m2mWithinFree: m2mTokens <= FREE_LIMITS_2026_12_01.kindeM2mTokensIncluded,
  };
}

/**
 * Hypothetical complete pagination of monthly encrypted documents. The
 * 8-document page size comes from the production D1 readDocumentPage
 * boundary; statement count excludes authorization and D1 provider metering.
 * This is a pressure scenario, not telemetry or an entitlement estimate.
 */
export function estimateFullScanSensitivity(users, {
  years = 1, activeDevicesPerUser = 1, dailyScanPercent = 20,
} = {}) {
  if (!Number.isSafeInteger(users) || users < 0
    || !Number.isSafeInteger(years) || years < 1 || years > 30
    || !Number.isSafeInteger(activeDevicesPerUser) || activeDevicesPerUser < 1
    || activeDevicesPerUser > 5
    || !Number.isSafeInteger(dailyScanPercent) || dailyScanPercent < 0
    || dailyScanPercent > 100) throw new RangeError('invalid full scan scenario');
  // One root plus two month shards (training and nutrition) per month:
  // 25 documents at year 1, 121 at year 5. Real sparsity can be lower.
  const documentsPerOwner = 1 + years * 24;
  const pagesPerFullScan = Math.ceil(documentsPerOwner / 8);
  const ownersScanningPerDay = Number(
    (BigInt(users) * BigInt(dailyScanPercent) + 99n) / 100n
  );
  const pageRequestsPerDay = ownersScanningPerDay * activeDevicesPerUser * pagesPerFullScan;
  const pageSqlStatementsPerDay = pageRequestsPerDay * 2;
  if (!Number.isSafeInteger(pageSqlStatementsPerDay)) {
    throw new RangeError('full scan estimate exceeds exact precision');
  }
  return {
    users, years, activeDevicesPerUser, dailyScanPercent,
    documentsPerOwner, pagesPerFullScan, ownersScanningPerDay,
    pageRequestsPerDay, pageSqlStatementsPerDay,
    // The full clock query uses json_each per document. It has no 8-doc page cap.
    clockDocumentsParsedPerInvocation: documentsPerOwner,
  };
}

// The 20% reserve and the SQLite/index multiplier are assumptions, not measured allocations.
export function calculateCapacity(users, profile = 'typical', {
  reserve = 0.2, storageMultiplier = 1.35, years = 1, sharedAccountDailyUsage = {},
} = {}) {
  if (!Number.isSafeInteger(users) || users < 0) throw new RangeError('invalid user count');
  if (!Object.hasOwn(PROFILES, profile)) throw new RangeError('unknown profile');
  if (!Number.isFinite(reserve) || reserve < 0 || reserve >= 1) throw new RangeError('invalid reserve');
  if (!Number.isFinite(storageMultiplier) || storageMultiplier < 1) throw new RangeError('invalid storage multiplier');
  if (!Number.isSafeInteger(years) || years < 1 || years > 30) throw new RangeError('invalid retention years');
  // Workers and D1 daily quotas are shared with other apps in the Cloudflare
  // account. Database size and Kinde MAU are scoped differently.
  const sharedKeys = new Set(['workerRequestsPerDay', 'd1RowsReadPerDay', 'd1RowsWrittenPerDay']);
  if (!sharedAccountDailyUsage || typeof sharedAccountDailyUsage !== 'object'
    || Array.isArray(sharedAccountDailyUsage)
    || Object.entries(sharedAccountDailyUsage).some(([key, value]) =>
      !sharedKeys.has(key) || !Number.isSafeInteger(value) || value < 0)) {
    throw new RangeError('invalid shared account usage');
  }
  const p = PROFILES[profile];
  const baseKiB = users * (p.storedKiBPerUser + (years - 1) * p.annualGrowthKiBPerUser);
  const baseBytes = baseKiB * 1024;
  // Fractional binary floating-point can round an exact whole byte upward
  // (e.g. 530841600.00000006). Quantize the planning factor to 6 decimals
  // and compute ceiling in integer arithmetic rather than fabricating a byte.
  const multiplierMillionths = Math.round(storageMultiplier * 1_000_000);
  if (!Number.isSafeInteger(baseBytes) || !Number.isSafeInteger(multiplierMillionths)) {
    throw new RangeError('storage model exceeds exact integer precision');
  }
  const expandedBytes = (BigInt(baseBytes) * BigInt(multiplierMillionths) + 999_999n) / 1_000_000n;
  if (expandedBytes > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('storage model too large');
  const metrics = {
    workerRequestsPerDay: users * p.requestPerUserDay,
    d1RowsReadPerDay: users * p.readPerUserDay,
    d1RowsWrittenPerDay: users * p.writtenPerUserDay,
    d1BytesPerDatabase: Number(expandedBytes),
    kindeMonthlyActiveUsers: users,
  };
  const quotas = Object.fromEntries(Object.entries(metrics).map(([k, used]) => {
    const limit = FREE_LIMITS_2026_12_01[k];
    const budget = k === 'kindeMonthlyActiveUsers' || k === 'd1BytesPerDatabase' ? limit : Math.floor(limit * (1 - reserve));
    const sharedAccountUsed = Object.hasOwn(sharedAccountDailyUsage, k) ? sharedAccountDailyUsage[k] : 0;
    const totalAccountUsed = used + sharedAccountUsed;
    if (!Number.isSafeInteger(used) || !Number.isSafeInteger(totalAccountUsed)) {
      throw new RangeError('daily usage exceeds exact integer precision');
    }
    return [k, { used, sharedAccountUsed, totalAccountUsed, limit, planningBudget: budget,
      remainingLimit: limit - totalAccountUsed, remainingBudget: budget - totalAccountUsed,
      state: totalAccountUsed > limit ? 'EXCEEDS_FREE'
        : totalAccountUsed > budget ? 'BUFFER_EXCEEDED' : 'WITHIN_PLANNING_BUDGET' }];
  }));
  return {
    users, profile, years, reserve, storageMultiplier, quotas,
    // 40% of daily dynamic calls in two evening hours; 10x burst is hypothetical.
    eveningMeanRequestsPerSecond: metrics.workerRequestsPerDay * 0.4 / 7200,
    tenfoldBurstRequestsPerSecond: metrics.workerRequestsPerDay * 4 / 7200,
    illustrativeFirstMonthAuthEmails: estimateMonthlyAccountFlows(users).authEmails,
    illustrativeMonthAccountDeletions: estimateMonthlyAccountFlows(users).erasures,
  };
}

export function formatCapacityTable() {
  const heads = ['DAU', 'profile', 'Worker/day', 'D1 read/day', 'D1 write/day', 'app D1 MB', 'burst req/s', 'status'];
  const rows = [heads.join(' | '), heads.map(() => '---').join(' | ')];
  for (const users of [100, 500, 1000]) for (const profile of Object.keys(PROFILES)) {
    const s = calculateCapacity(users, profile), q = s.quotas;
    const state = Object.entries(q).filter(([, v]) => v.state !== 'WITHIN_PLANNING_BUDGET')
      .map(([k, v]) => k + ':' + v.state).join('; ') || 'within planning budgets';
    rows.push([users, profile, q.workerRequestsPerDay.used, q.d1RowsReadPerDay.used,
      q.d1RowsWrittenPerDay.used, (q.d1BytesPerDatabase.used / 1e6).toFixed(1),
      s.tenfoldBurstRequestsPerSecond.toFixed(2), state].join(' | '));
  }
  return rows.join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(formatCapacityTable());
