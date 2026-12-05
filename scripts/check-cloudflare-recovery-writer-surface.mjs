import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Reviewed SQL writer sources. This is a conservative change detector, NOT an
// exhaustive proof of quiescence. DB triggers, generated SQL, operator writes
// and provider in-flight operations still require independent evidence.
const REVIEWED = Object.freeze({
  'api/cloud-key-store.mjs': ['cloud_account_keys'],
  'api/consent-worker.mjs': [
    'health_consent_acceptances', 'health_erasure_jobs', 'sync_state', 'sync_subjects',
  ],
  'api/d1-document-store.mjs': ['sync_documents', 'sync_receipts', 'sync_replicas', 'sync_state'],
  'api/logout-worker.mjs': ['auth_sessions'],
  'api/replica-maintenance.mjs': ['sync_replica_mutations', 'sync_replicas', 'sync_state'],
  'auth/kinde-deletion-attempts.mjs': ['kinde_deletion_oauth_attempts'],
  'auth/kinde-deletion-webhook.mjs': ['kinde_account_erasure_provider_events'],
  'auth/kinde-foreground-activity.mjs': ['kinde_account_activity'],
  'auth/kinde-oauth-flow.mjs': ['auth_oauth_attempts'],
  'auth/kinde-principal-provisioner.mjs': ['auth_principals', 'kinde_guest_registration_bindings'],
  'auth/session-issuer.mjs': ['auth_sessions'],
  'jobs/health-erasure-worker.mjs': [
    'erasure_dispatch_control', 'health_erasure_finalizations', 'health_erasure_jobs',
  ],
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
  'recovery/account-erasure-denials.mjs': [
    'recovery_account_erasure_denials', 'recovery_owner_fences',
  ],
  'recovery/independent-owner-fence.mjs': ['recovery_owner_fences'],
  'recovery/terminal-erasure-cutoff.mjs': ['recovery_erasure_cutoffs'],
});
// Baseline of D1 execution points in every candidate module, including
// currently read-only callers. Tracking calls independently of SQL keywords
// catches a new or split-string write even when no literal INSERT is visible.
// This is a conservative change detector, not a proof of SQL semantics.
const REVIEWED_D1_CALLS = Object.freeze({
  'api/cloud-key-store.mjs': [2, 0, 0, 2],
  'api/consent-worker.mjs': [6, 0, 1, 2],
  'api/d1-document-store.mjs': [17, 0, 5, 9],
  'api/logout-worker.mjs': [2, 0, 0, 1],
  'api/replica-maintenance.mjs': [9, 0, 2, 3],
  'auth/kinde-deletion-attempts.mjs': [3, 0, 0, 2],
  'auth/kinde-deletion-status.mjs': [1, 0, 0, 1],
  'auth/kinde-deletion-webhook.mjs': [4, 0, 0, 1],
  'auth/kinde-foreground-activity.mjs': [2, 0, 0, 2],
  'auth/kinde-http-worker.mjs': [1, 0, 0, 1],
  'auth/kinde-manual-deletion-http.mjs': [1, 0, 0, 1],
  'auth/kinde-oauth-flow.mjs': [3, 0, 0, 2],
  'auth/kinde-principal-provisioner.mjs': [5, 0, 1, 1],
  'auth/session-gate.mjs': [1, 0, 0, 1],
  'auth/session-issuer.mjs': [1, 0, 0, 0],
  'jobs/health-erasure-worker.mjs': [9, 0, 1, 3],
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
  'recovery/account-erasure-denials.mjs': [5, 0, 0, 5],
  'recovery/independent-owner-fence.mjs': [7, 0, 0, 1],
  'recovery/restore-census.mjs': [4, 0, 0, 1],
  'recovery/runtime-sync-fence.mjs': [1, 0, 0, 1],
  'recovery/terminal-erasure-cutoff.mjs': [4, 0, 0, 4],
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
  return D1_METHODS.map(method =>
    [...source.matchAll(new RegExp('\\\\.' + method + '\\\\s*\\\\(', 'g'))].length);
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

export function verifyCurrentRecoveryWriterSurface() {
  const root = fileURLToPath(new URL('../cloudflare/', import.meta.url));
  const sources = collectSources(root, root);
  const probe = JSON.parse(readFileSync(join(root, 'cf00/wrangler.local.jsonc'), 'utf8'));
  assert.equal(probe.name, 'thelogbook-cf00-local-only');
  assert.equal(probe.d1_databases?.length, 1);
  assert.equal(probe.d1_databases[0].database_id, '00000000-0000-4000-8000-000000000001');
  const findings = inspectReviewedWriterSources(sources);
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
    console.error('Cloudflare D1 SQL writer inventory mismatch: STOP; review before restore');
    process.exitCode = 1;
  }
}
