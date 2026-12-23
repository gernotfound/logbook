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
    'health_consent_acceptances', 'health_erasure_jobs', 'sync_state', 'sync_subjects',
  ],
  'api/d1-document-store.mjs': ['sync_documents', 'sync_receipts', 'sync_replicas', 'sync_state'],
  'api/logout-worker.mjs': ['auth_sessions'],
  'api/online-session-store.mjs': ['online_sync_receipts', 'sync_documents', 'sync_state', 'online_bulk_documents'],
  'api/online-conversion-store.mjs': ['online_conversion_receipts'],
  'api/replica-maintenance.mjs': ['sync_replica_mutations', 'sync_replicas', 'sync_state'],
  'auth/invite-codes.mjs': ['invite_codes'],
  'auth/kinde-deletion-attempts.mjs': ['kinde_deletion_oauth_attempts'],
  'auth/kinde-deletion-webhook.mjs': ['kinde_account_erasure_provider_events'],
  'auth/kinde-foreground-activity.mjs': ['kinde_account_activity'],
  'auth/kinde-oauth-flow.mjs': ['auth_oauth_attempts'],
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
// Baseline of D1 execution points in every candidate module, including
// currently read-only callers. Tracking calls independently of SQL keywords
// catches a new or split-string write even when no literal INSERT is visible.
// This is a conservative change detector, not a proof of SQL semantics.
const REVIEWED_D1_CALLS = Object.freeze({
  'api/cloud-key-store.mjs': [2, 0, 0, 2],
  'api/consent-reacceptance.mjs': [3, 0, 0, 3],
  'api/consent-worker.mjs': [7, 0, 1, 3],
  'api/d1-document-store.mjs': [17, 0, 5, 9],
  'api/logout-worker.mjs': [2, 0, 0, 1],
  'api/online-session-store.mjs': [10, 0, 3, 3],
  'api/online-conversion-store.mjs': [3, 0, 0, 2],
  'api/replica-maintenance.mjs': [9, 0, 2, 3],
  'auth/invite-codes.mjs': [4, 0, 0, 2],
  'auth/kinde-deletion-attempts.mjs': [3, 0, 0, 2],
  'auth/kinde-deletion-status.mjs': [1, 0, 0, 1],
  'auth/kinde-deletion-webhook.mjs': [4, 0, 0, 1],
  'auth/kinde-foreground-activity.mjs': [2, 0, 0, 2],
  'auth/kinde-http-worker.mjs': [1, 0, 0, 1],
  'auth/kinde-manual-deletion-http.mjs': [1, 0, 0, 1],
  'auth/kinde-oauth-flow.mjs': [3, 0, 0, 2],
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
  'api/cloud-key-store.mjs': [2182002996, 48946739, 2758124624, 3788858442, 3382292728],
  'api/consent-reacceptance.mjs': [739399109, 2629074739, 3719289507, 3276545602, 2125467168],
  'api/consent-worker.mjs': [1010394592, 1785423653, 990979875, 2673170579, 588954903],
  'api/d1-document-store.mjs': [806478906, 1692535886, 1343069424, 4039802752, 1809055438],
  'api/logout-worker.mjs': [2644622262, 1539395304, 3177572882, 3610191862, 3753433357],
  'api/online-session-store.mjs': [2590087236, 643518266, 1368162003, 3326743798, 4200655153],
  'api/online-conversion-store.mjs': [2155523601, 3545626473, 2500410416, 1663871740, 46578537],
  'api/replica-maintenance.mjs': [3384944635, 2828375879, 3607720369, 708023121, 717793404],
  'auth/invite-codes.mjs': [3013213145, 1812907767, 520913003, 2554903422, 709551054],
  'auth/kinde-deletion-attempts.mjs': [3032207612, 3134535475, 152552805, 3907871211, 2918721715],
  'auth/kinde-deletion-status.mjs': [580029849, 1923168384, 3712605040, 1485134076, 446452176],
  'auth/kinde-deletion-webhook.mjs': [378653933, 1769907631, 2758964264, 3509745858, 723664427],
  'auth/kinde-foreground-activity.mjs': [1074459013, 78816982, 1552587946, 75055883, 671934170],
  'auth/kinde-http-worker.mjs': [2171001637, 805206615, 1058708174, 1794740824, 1694091032],
  'auth/kinde-manual-deletion-http.mjs': [3603719502, 2920723532, 4241785067, 4269797168, 2927508637],
  'auth/kinde-oauth-flow.mjs': [2400994750, 125597958, 2420031832, 1510314706, 2016340942],
  'auth/kinde-principal-provisioner.mjs': [1735093228, 1311126176, 4247565635, 3332524507, 1709969528],
  'auth/session-gate.mjs': [1426224501, 1220062525, 3578740796, 1044232798, 1015673611],
  'auth/session-issuer.mjs': [2093458276, 3876154855, 2339938293, 4143927697, 624196898],
  'jobs/health-erasure-worker.mjs': [2187876042, 2521567539, 4042684681, 1641721557, 378394439],
  'jobs/invite-codes-operator.mjs': [1272374982, 4058272593, 4270193640, 1166983621, 809564128],
  'jobs/kinde-account-erasure-app-step.mjs': [3388430656, 445025324, 3816183232, 3249516244, 3445162990],
  'jobs/kinde-account-erasure-provider-step.mjs': [940700881, 1065066438, 2675320934, 3427622551, 2258603795],
  'jobs/kinde-account-erasure-requests.mjs': [296786100, 2642038109, 3399065171, 3427044788, 3249376949],
  'jobs/kinde-account-erasure-runner.mjs': [786684739, 977698097, 3446516908, 1632697548, 3597497616],
  'jobs/kinde-account-erasure-scheduler.mjs': [2873363412, 3826798814, 1158932357, 1861792104, 790163408],
  'jobs/kinde-erasure-intent.mjs': [3059716313, 2471700428, 1835328672, 1266789412, 1762625361],
  'jobs/kinde-erasure-target-store.mjs': [3877318495, 3448054068, 2116887748, 572331959, 4048546374],
  'jobs/kinde-inactivity-candidates.mjs': [4083842832, 1379006634, 1156331679, 2619391879, 1469547391],
  'jobs/kinde-inactivity-dry-run.mjs': [2943008140, 3744456225, 4165284018, 343491968, 3126195196],
  'jobs/kinde-inactivity-enqueue-scan.mjs': [3247222246, 3287450029, 3107617708, 1158493552, 571507583],
  'jobs/kinde-inactivity-enqueue-scheduler.mjs': [3608495967, 3668388300, 3748840061, 1066959328, 2921767624],
  'jobs/kinde-inactivity-enqueue.mjs': [2735536022, 41267665, 3181749699, 1867924080, 3355575694],
  'jobs/kinde-operator-erasure-orders.mjs': [2574503731, 2389031483, 3582965697, 3179531973, 4153198864],
  'jobs/kinde-operator-erasure.mjs': [2125411414, 4173352321, 3814129825, 44746038, 4005053533],
  'recovery/account-erasure-denials.mjs': [2609723004, 2885720246, 1392722934, 616328994, 1214280729],
  'recovery/independent-owner-fence.mjs': [4202721809, 3292987733, 1383741190, 1682734241, 308021875],
  'recovery/runtime-sync-fence.mjs': [2454728386, 4207884582, 1493160001, 187819510, 3665895991],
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
      && !/^(?:cf00|sql|http)\/[^/]+\.(?:mjs|js|ts|mts)$/.test(file)
      && !/^[^/]+\.(?:mjs|js|ts|mts)$/.test(file)) {
      findings.push('unexpected-worker-source-scope');
      continue;
    }
    // CF-00's contract is a local-only synthetic benchmark, not an
    // application writer; its Wrangler target is pinned separately below.
    if (file.startsWith('cf00/')) continue;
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
  const probe = JSON.parse(readFileSync(join(root, 'cf00/wrangler.local.jsonc'), 'utf8'));
  assert.equal(probe.name, 'thelogbook-cf00-local-only');
  assert.equal(probe.d1_databases?.length, 1);
  assert.equal(probe.d1_databases[0].database_id, '00000000-0000-4000-8000-000000000001');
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
