import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Reviewed SQL writer sources. This conservative change detector requires
// explicit review of D1 mutations; it is not an exhaustive security proof.
// Generated SQL, triggers and runtime authorization remain separate checks.
const REVIEWED = Object.freeze({
  'api/cloud-key-store.mjs': ['cloud_account_keys'],
  'api/consent-reacceptance.mjs': ['health_consent_acceptances'],
  'api/consent-worker.mjs': [
    'health_consent_acceptances', 'health_erasure_jobs', 'health_legal_renewals', 'sync_state', 'sync_subjects',
  ],
  'api/logout-worker.mjs': ['auth_sessions'],
  'api/online-session-store.mjs': ['online_sync_receipts', 'sync_documents', 'sync_state', 'online_bulk_documents'],
  'api/online-conversion-store.mjs': ['online_conversion_receipts'],
  'auth/invite-codes.mjs': ['invite_codes'],
  'auth/kinde-deletion-attempts.mjs': ['kinde_deletion_oauth_attempts'],
  'auth/kinde-deletion-webhook.mjs': ['kinde_account_erasure_provider_events'],
  'auth/kinde-foreground-activity.mjs': ['kinde_account_activity'],
  'auth/kinde-oauth-flow.mjs': ['auth_oauth_attempts', 'auth_oauth_browser_starts', 'auth_oauth_publications', 'auth_oauth_session_claims'],
  'auth/kinde-principal-provisioner.mjs': ['auth_principals', 'kinde_guest_registration_bindings'],
  'auth/session-issuer.mjs': ['auth_sessions'],
  'jobs/health-erasure-worker.mjs': [
    'erasure_dispatch_control', 'health_erasure_finalizations', 'health_erasure_jobs',
  ],
  'jobs/invite-codes-operator.mjs': ['invite_codes'],
  'jobs/kinde-account-erasure-app-step.mjs': ['$' + '{name}'],
  'jobs/kinde-account-erasure-provider-step.mjs': [
    'kinde_account_erasure_completions', 'kinde_account_erasure_provider_progress',
  ],
  'jobs/kinde-account-erasure-requests.mjs': [
    'kinde_account_erasure_intents', 'kinde_account_erasure_requests',
  ],
  'jobs/kinde-account-erasure-scheduler.mjs': [
    'kinde_account_erasure_retries', 'kinde_account_erasure_scheduler',
  ],
  'jobs/kinde-erasure-target-store.mjs': ['kinde_erasure_targets'],
  'jobs/kinde-inactivity-dry-run.mjs': ['kinde_inactivity_scan_checkpoint'],
  'jobs/kinde-inactivity-enqueue-scheduler.mjs': ['kinde_inactivity_enqueue_checkpoint'],
  'jobs/kinde-inactivity-enqueue.mjs': ['kinde_account_erasure_intents'],
  'jobs/kinde-operator-erasure-orders.mjs': ['kinde_account_erasure_intents', 'kinde_operator_erasure_orders'],
  'recovery/account-erasure-denials.mjs': [
    'recovery_account_erasure_denials', 'recovery_owner_fences',
  ],
  'recovery/independent-owner-fence.mjs': ['recovery_owner_fences'],
  'recovery/renewed-consent-fence.mjs': ['recovery_consent_reacceptances'],
  'recovery/terminal-erasure-cutoff.mjs': ['recovery_erasure_cutoffs'],
});
// Baseline of D1 execution points in every Worker module, including
// currently read-only callers. Tracking calls independently of SQL keywords
// catches a new or split-string write even when no literal INSERT is visible.
// This is a conservative change detector, not a proof of SQL semantics.
const REVIEWED_D1_CALLS = Object.freeze({
  'api/cloud-key-store.mjs': [2, 0, 0, 2],
  'api/consent-reacceptance.mjs': [3, 0, 0, 3],
  'api/consent-worker.mjs': [8, 0, 1, 3],
  'api/d1-document-store.mjs': [3, 0, 1, 2],
  'api/logout-worker.mjs': [2, 0, 0, 1],
  'api/online-session-store.mjs': [11, 0, 3, 4],
  'api/online-conversion-store.mjs': [3, 0, 0, 2],
  'auth/invite-codes.mjs': [4, 0, 0, 2],
  'auth/kinde-deletion-attempts.mjs': [3, 0, 0, 2],
  'auth/kinde-deletion-status.mjs': [2, 0, 0, 2],
  'auth/kinde-deletion-webhook.mjs': [4, 0, 0, 1],
  'auth/kinde-foreground-activity.mjs': [2, 0, 0, 2],
  // Extra prepare/withSession is a read-only replacement attestation on 401.
  'auth/kinde-http-worker.mjs': [2, 0, 0, 2],
  'auth/kinde-manual-deletion-http.mjs': [1, 0, 0, 1],
  'auth/kinde-oauth-flow.mjs': [9, 0, 0, 6],
  'auth/kinde-principal-provisioner.mjs': [5, 0, 2, 1],
  'auth/session-gate.mjs': [1, 0, 0, 1],
  'auth/session-issuer.mjs': [1, 0, 0, 0],
  'jobs/health-erasure-worker.mjs': [9, 0, 1, 3],
  'jobs/invite-codes-operator.mjs': [5, 0, 0, 1],
  'jobs/kinde-account-erasure-app-step.mjs': [3, 0, 0, 2],
  'jobs/kinde-account-erasure-provider-step.mjs': [9, 0, 0, 3],
  'jobs/kinde-account-erasure-requests.mjs': [3, 0, 0, 3],
  'jobs/kinde-account-erasure-runner.mjs': [1, 0, 0, 1],
  'jobs/kinde-account-erasure-scheduler.mjs': [5, 0, 0, 4],
  'jobs/kinde-erasure-intent.mjs': [1, 0, 0, 1],
  'jobs/kinde-erasure-target-store.mjs': [3, 0, 0, 3],
  'jobs/kinde-inactivity-candidates.mjs': [2, 0, 0, 2],
  'jobs/kinde-inactivity-dry-run.mjs': [3, 0, 0, 3],
  'jobs/kinde-inactivity-enqueue-scan.mjs': [1, 0, 0, 1],
  'jobs/kinde-inactivity-enqueue-scheduler.mjs': [3, 0, 0, 3],
  'jobs/kinde-inactivity-enqueue.mjs': [2, 0, 0, 2],
  'jobs/kinde-operator-erasure-orders.mjs': [11, 0, 0, 1],
  'jobs/kinde-operator-erasure.mjs': [0, 2, 0, 0],
  'recovery/account-erasure-denials.mjs': [5, 0, 0, 5],
  'recovery/independent-owner-fence.mjs': [7, 0, 0, 1],
  'recovery/runtime-sync-fence.mjs': [1, 0, 0, 1],
  'recovery/renewed-consent-fence.mjs': [3, 0, 0, 3],
  'recovery/terminal-erasure-cutoff.mjs': [4, 0, 0, 4],
});

// Git blob IDs pin the full reviewed source, not only SQL verbs/call counts.
// A changed module needs an explicit D1 writer review before updating its ID.
// These IDs are change detectors, not proof of runtime authorization.
// Each Git object ID is stored as five 32-bit words, not as a credential-like hex token.
const REVIEWED_D1_MODULE_BLOBS = Object.freeze({
  'api/cloud-key-store.mjs': [540707909, 22872476, 3103270943, 2334788623, 934456759],
  'api/consent-reacceptance.mjs': [4017402454, 3939593316, 1585070614, 3037288913, 3972952628],
  'api/consent-worker.mjs': [224280890, 1269701265, 2368910785, 4022655126, 839118042],
  'api/d1-document-store.mjs': [2187375936, 681055070, 1482030413, 685575571, 3808472507],
  'api/logout-worker.mjs': [2644622262, 1539395304, 3177572882, 3610191862, 3753433357],
  'api/online-session-store.mjs': [1522416797, 649650813, 3339907453, 1827685163, 1063701699],
  'api/online-conversion-store.mjs': [3116040004, 3210658529, 3783417656, 2584799898, 2406065605],
  'auth/invite-codes.mjs': [2451050660, 674094440, 2275179848, 3158764, 1409406847],
  'auth/kinde-deletion-attempts.mjs': [3032207612, 3134535475, 152552805, 3907871211, 2918721715],
  'auth/kinde-deletion-status.mjs': [623602699, 1714769966, 378482814, 2403139895, 3155606595],
  'auth/kinde-deletion-webhook.mjs': [378653933, 1769907631, 2758964264, 3509745858, 723664427],
  'auth/kinde-foreground-activity.mjs': [1074459013, 78816982, 1552587946, 75055883, 671934170],
  'auth/kinde-http-worker.mjs': [3227663235, 2156444344, 3199134932, 349605057, 1372122380],
  'auth/kinde-manual-deletion-http.mjs': [1223058451, 559549556, 4260930143, 2286911796, 3900451541],
  'auth/kinde-oauth-flow.mjs': [3302018974, 1185085426, 3499640564, 1843123062, 3731155449],
  'auth/kinde-principal-provisioner.mjs': [1629562771, 4103668493, 1533239871, 525606720, 2699238818],
  'auth/session-gate.mjs': [2023255008, 2698554506, 1573726681, 1675006822, 2942424372],
  'auth/session-issuer.mjs': [2093458276, 3876154855, 2339938293, 4143927697, 624196898],
  'jobs/health-erasure-worker.mjs': [4285168309, 3626177255, 3631928527, 3068158011, 3892442294],
  'jobs/invite-codes-operator.mjs': [2371920260, 1370418957, 3554149858, 729006040, 1094243567],
  'jobs/kinde-account-erasure-app-step.mjs': [3388430656, 445025324, 3816183232, 3249516244, 3445162990],
  'jobs/kinde-account-erasure-provider-step.mjs': [2477147422, 1299936621, 2827566502, 854950792, 2940375792],
  'jobs/kinde-account-erasure-requests.mjs': [296786100, 2642038109, 3399065171, 3427044788, 3249376949],
  'jobs/kinde-account-erasure-runner.mjs': [3340959686, 1031007081, 1918354670, 488291634, 3500406267],
  'jobs/kinde-account-erasure-scheduler.mjs': [903673428, 1507484384, 1816154750, 2789925607, 97423602],
  'jobs/kinde-erasure-intent.mjs': [3059716313, 2471700428, 1835328672, 1266789412, 1762625361],
  'jobs/kinde-erasure-target-store.mjs': [292532824, 3609537653, 1559949042, 2233563896, 3721248344],
  'jobs/kinde-inactivity-candidates.mjs': [3057173711, 2929053700, 2991432702, 2899291003, 3668874996],
  'jobs/kinde-inactivity-dry-run.mjs': [199431726, 1772845127, 2579473435, 4212554831, 237129114],
  'jobs/kinde-inactivity-enqueue-scan.mjs': [3924423244, 2401101580, 3312377987, 2593474770, 3234516550],
  'jobs/kinde-inactivity-enqueue-scheduler.mjs': [1392704894, 871659345, 2910529408, 1377794849, 2117176023],
  'jobs/kinde-inactivity-enqueue.mjs': [2735536022, 41267665, 3181749699, 1867924080, 3355575694],
  'jobs/kinde-operator-erasure-orders.mjs': [2574503731, 2389031483, 3582965697, 3179531973, 4153198864],
  'jobs/kinde-operator-erasure.mjs': [2401827478, 3497619295, 589814469, 476311545, 2126179973],
  'recovery/account-erasure-denials.mjs': [213070538, 3065352492, 2038325846, 1897922024, 1001211872],
  'recovery/independent-owner-fence.mjs': [4202721809, 3292987733, 1383741190, 1682734241, 308021875],
  'recovery/runtime-sync-fence.mjs': [830375472, 1664365672, 2702169958, 2110084567, 4142342175],
  'recovery/renewed-consent-fence.mjs': [921507095, 3595750332, 2498142089, 1868522992, 1519862069],
  'recovery/terminal-erasure-cutoff.mjs': [896059329, 2293893703, 30828955, 3685355061, 3097573905],
});

const DYNAMIC = Object.freeze({
  'jobs/health-erasure-worker.mjs': [
    "'DELETE FROM ' + table.name", 'HEALTH_DATA_CLEANUP_TABLES',
  ],
  'jobs/kinde-account-erasure-app-step.mjs': [
    'DELETE FROM ' + '$' + '{name}', 'ACCOUNT_AUTH_CLEANUP_TABLES',
  ],
});
const MUTATION = /\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+([a-zA-Z_]\w*|\$\{[^}]+\})/gi;
// These are prose or "ON CONFLICT DO UPDATE SET", not names of reviewed tables.
const NON_TARGET_UPDATES = new Set(['set', 'is', 'response', 'or', 'both']);

export function staticWriterTargets(source) {
  assert.equal(typeof source, 'string', 'writer source must be readable');
  const found = new Set();
  for (const match of source.matchAll(MUTATION)) {
    const target = match[1];
    if (/^UPDATE\b/i.test(match[0]) && NON_TARGET_UPDATES.has(target.toLowerCase())) continue;
    found.add(target.startsWith('$' + '{') ? target : target.toLowerCase());
  }
  return [...found].sort();
}

const D1_METHODS = Object.freeze(['prepare', 'exec', 'batch', 'withSession']);
export function staticD1CallCounts(source) {
  assert.equal(typeof source, 'string', 'D1 source must be readable');
  return D1_METHODS.map(method => {
    const direct = new RegExp('\\.' + method + '\\s*\\(', 'g');
    const computed = new RegExp("\\[\\s*(['\\\"])" + method + '\\1\\s*\\]\\s*\\(', 'g');
    return [...source.matchAll(direct), ...source.matchAll(computed)].length;
  });
}

export function inspectReviewedWriterSources(sources) {
  assert.ok(sources && typeof sources === 'object' && !Array.isArray(sources),
    'complete candidate source inventory required');
  const findings = [];
  for (const [file, source] of Object.entries(sources)) {
    if (!/^(?:api|auth|jobs|recovery)\/[^/]+\.(?:mjs|js|ts|mts)$/.test(file)
      && !/^(?:sql|http)\/[^/]+\.(?:mjs|js|ts|mts)$/.test(file)
      && !/^[^/]+\.(?:mjs|js|ts|mts)$/.test(file)) {
      findings.push('unexpected-worker-source-scope');
      continue;
    }
    const calls = staticD1CallCounts(source);
    if (!Object.hasOwn(REVIEWED_D1_CALLS, file) && calls.some(count => count > 0)) {
      findings.push('unreviewed-d1-callsite:' + file);
    } else if (Object.hasOwn(REVIEWED_D1_CALLS, file)
      && JSON.stringify(calls) !== JSON.stringify(REVIEWED_D1_CALLS[file])) {
      findings.push('d1-callsite-count-changed:' + file);
    }
    const targets = staticWriterTargets(source);
    if (targets.length && !Object.hasOwn(REVIEWED, file)) {
      findings.push('unreviewed-writer:' + file);
    }
    if (Object.hasOwn(REVIEWED, file)
      && JSON.stringify(targets) !== JSON.stringify([...REVIEWED[file]].sort())) {
      findings.push('writer-targets-changed:' + file);
    }
    for (const required of DYNAMIC[file] ?? []) {
      if (!source.includes(required)) findings.push('dynamic-writer-contract-changed:' + file);
    }
  }
  for (const file of Object.keys(REVIEWED)) {
    if (!Object.hasOwn(sources, file)) findings.push('reviewed-writer-missing:' + file);
  }
  for (const file of Object.keys(REVIEWED_D1_CALLS)) {
    if (!Object.hasOwn(sources, file)) findings.push('reviewed-d1-caller-missing:' + file);
  }
  return findings.sort();
}

function collectSources(directory, root, result = {}) {
  for (const dirent of readdirSync(directory, { withFileTypes: true })) {
    const absolute = join(directory, dirent.name);
    if (dirent.isDirectory()) collectSources(absolute, root, result);
    else if (dirent.isFile() && /\.(?:mjs|js|ts|mts)$/.test(dirent.name)) {
      result[relative(root, absolute).replaceAll('\\', '/')] = readFileSync(absolute, 'utf8');
    }
  }
  return result;
}

// Git object encoding is deterministic for the UTF-8 repository sources.
// Comparing complete module blobs closes the same-count SQL rewrite gap;
// it intentionally also forces review after unrelated edits in D1 modules.
function gitBlobWords(source) {
  const bytes = Buffer.from(source, 'utf8');
  const digest = createHash('sha1')
    .update('blob ' + bytes.length + String.fromCharCode(0)).update(bytes).digest();
  return Array.from({ length: 5 }, (_, index) => digest.readUInt32BE(index * 4));
}

export function inspectReviewedD1SourceChanges(sources) {
  assert.ok(sources && typeof sources === 'object' && !Array.isArray(sources));
  assert.deepEqual(Object.keys(REVIEWED_D1_MODULE_BLOBS).sort(), Object.keys(REVIEWED_D1_CALLS).sort(),
    'every reviewed D1 callsite module must have a reviewed source blob');
  const findings = [];
  for (const [file, blobId] of Object.entries(REVIEWED_D1_MODULE_BLOBS)) {
    if (!Object.hasOwn(sources, file)) continue;
    assert.equal(typeof sources[file], 'string', 'reviewed D1 source must be readable');
    if (gitBlobWords(sources[file]).some((word, index) => word !== blobId[index])) {
      findings.push('reviewed-d1-source-changed:' + file);
    }
  }
  return findings.sort();
}

export function verifyCurrentRecoveryWriterSurface() {
  const root = fileURLToPath(new URL('../cloudflare/', import.meta.url));
  const sources = collectSources(root, root);
  const findings = [...inspectReviewedWriterSources(sources), ...inspectReviewedD1SourceChanges(sources)];
  assert.deepEqual(findings, [], 'Cloudflare D1 SQL writer surface changed: review required');
  return {
    outcome: 'static-writer-surface-matches-reviewed-candidate-only',
    modules: Object.keys(sources).length,
    writerModules: Object.keys(REVIEWED).length,
    operationalReadiness: 'not-attested',
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(JSON.stringify(verifyCurrentRecoveryWriterSurface()));
  } catch {
    console.error('Cloudflare D1 SQL writer inventory mismatch: STOP; review D1 changes');
    process.exitCode = 1;
  }
}
