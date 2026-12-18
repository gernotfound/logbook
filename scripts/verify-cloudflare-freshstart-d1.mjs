import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const CONFIG = new URL('../cloudflare/api/wrangler.freshstart.jsonc', import.meta.url);
const BASE = 'https://api.cloudflare.com/client/v4';
export const TARGETS = Object.freeze({
  app: {
    name: 'thelogbook-prod-app-eu-fresh-20261129',
    id: '347ead53-e44d-4507-8c8f-94d1d3bf1fd5',
    dir: new URL('../cloudflare/api/migrations/', import.meta.url),
    // Reviewed again on 19/12/2026: the consent migration comment no longer
    // names a previous provider. The SQL statements are unchanged.
    hash: '6432015a04194f4cde19a930480465ef9956a8501a6db0522deafc81043ab0d3',
    singleton: ['kinde_inactivity_control',
      'kinde_account_erasure_scheduler', 'erasure_dispatch_control',
      'kinde_inactivity_scan_checkpoint', 'kinde_inactivity_enqueue_checkpoint'],
    guards: ['auth_principal_fence', 'cloud_key_no_update',
      'cloud_key_issuance_immutable_delete', 'health_erasure_finalize_atomically',
      'health_erasure_proof_immutable_delete', 'kinde_account_erasure_complete',
      'sync_replica_mutation_fence', 'sync_replica_active_capacity_insert'],
    tables: `auth_oauth_attempts auth_principals auth_sessions cloud_account_keys
      cloud_key_issuance d1_migrations erasure_dispatch_control
      health_consent_acceptances health_erasure_finalizations health_erasure_jobs
      kinde_account_activity kinde_account_erasure_completions
      kinde_account_erasure_intents kinde_account_erasure_provider_progress
      kinde_account_erasure_requests kinde_account_erasure_retries
      kinde_account_erasure_scheduler kinde_deletion_oauth_attempts
      kinde_erasure_targets kinde_inactivity_control kinde_inactivity_enqueue_checkpoint
      kinde_inactivity_scan_checkpoint sync_documents sync_receipts
      sync_replica_mutations sync_replicas sync_state sync_subjects`.trim().split(/\s+/),
  },
  recovery: {
    name: 'thelogbook-prod-recovery-eu-fresh-20261129',
    id: 'b06447f8-47f2-476e-9772-332af43f1c29',
    dir: new URL('../cloudflare/recovery/migrations/', import.meta.url),
    hash: 'cbd1ae7546a327ee4501116c74e100a9151d447cc6bc9b1f539cf20e6133cef1',
    singleton: ['recovery_control'],
    guards: ['recovery_control_no_delete', 'recovery_control_monotone',
      'recovery_owner_no_delete', 'recovery_owner_monotone',
      'recovery_erasure_cutoff_no_delete', 'recovery_account_erasure_deny_no_delete'],
    tables: `d1_migrations recovery_account_erasure_denials recovery_control
      recovery_erasure_cutoffs recovery_owner_fences`.trim().split(/\s+/),
  },
});

export function verifyFreshstartConfig(config) {
  assert.equal(config.name, 'thelogbook-d1-freshstart-bootstrap');
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.routes, undefined);
  assert.equal(config.route, undefined);
  assert.equal(config.services, undefined);
  assert.equal(config.vars, undefined);
  assert.deepEqual(config.d1_databases?.map(({ binding, database_name, database_id, migrations_dir }) =>
    [binding, database_name, database_id, migrations_dir]), [
    ['DB', TARGETS.app.name, TARGETS.app.id, './migrations'],
    ['RECOVERY_DB', TARGETS.recovery.name, TARGETS.recovery.id, '../recovery/migrations'],
  ]);
  assert.notEqual(TARGETS.app.id, TARGETS.recovery.id);
}

export function verifyPinnedMigrationSource(target, list = readdirSync(target.dir)) {
  const names = list.filter(name => name.endsWith('.sql')).sort();
  // This verifier attests the immutable 29/11 fresh-start baseline (20+5),
  // not migrations proposed after bootstrap. Never let later SQL change its
  // historical hash or silently expand the set it claims was installed.
  const baselineCount = target === TARGETS.app ? 20 : 5;
  const baseline = names.slice(0, baselineCount);
  const hash = createHash('sha256');
  for (const name of baseline) {
    assert.match(name, /^\d{4}_[a-z0-9_]+\.sql$/);
    hash.update(name + '\n' + readFileSync(new URL(name, target.dir), 'utf8') + '\n');
  }
  assert.equal(hash.digest('hex'), target.hash, 'unreviewed D1 migration source');
  assert.equal(baseline.length, baselineCount);
  assert.ok(names.slice(baselineCount).every(name => /^\d{4}_[a-z0-9_]+\.sql$/.test(name)
    && name > baseline[baseline.length - 1]), 'unexpected historical migration ordering');
  return baseline;
}

function rows(body) {
  assert.equal(body?.success, true, 'Cloudflare request rejected');
  assert.ok(Array.isArray(body.result) && body.result.length === 1
    && body.result[0]?.success === true && Array.isArray(body.result[0]?.results),
  'unexpected D1 SQL response');
  return body.result[0].results;
}

export function verifyFreshstartInventory({ target, phase, metadata, bookmark,
  objects, ledger, counts, control }, migrations) {
  assert.ok(phase === 'before' || phase === 'after');
  assert.equal(metadata?.uuid, target.id, 'D1 UUID mismatch');
  assert.equal(metadata?.name, target.name, 'D1 name mismatch');
  assert.equal(metadata?.jurisdiction, 'eu', 'D1 not in EU jurisdiction');
  assert.equal(metadata?.read_replication?.mode, 'disabled', 'unexpected D1 replicas');
  assert.ok(typeof bookmark === 'string' && bookmark.length > 0, 'missing PITR bookmark');
  assert.ok(Array.isArray(objects));
  const tables = objects.filter(row => row.type === 'table').map(row => row.name).sort();
  const empty = tables.length === 1 && tables[0] === '_cf_KV';
  if (phase === 'before' && empty) return { state: 'empty', tables: 0 };
  assert.deepEqual(tables, ['_cf_KV', ...target.tables].sort(), 'unknown or incomplete D1 schema');
  for (const name of target.guards) {
    assert.ok(objects.some(row => row.name === name && row.type === 'trigger'),
      'missing critical D1 trigger: ' + name);
  }
  assert.deepEqual(ledger, migrations.map((name, i) => ({ id: i + 1, name })),
    'unexpected or incomplete D1 migration ledger');
  assert.ok(counts && typeof counts === 'object');
  for (const name of target.tables) {
    if (name === 'd1_migrations') continue;
    assert.equal(counts[name], target.singleton.includes(name) ? 1 : 0,
      'fresh D1 contains data or is missing a singleton: ' + name);
  }
  if (target === TARGETS.recovery) {
    assert.deepEqual(control, [{ mode: 'sealed', generation: 1 }],
      'recovery must remain sealed after bootstrap');
  }
  return { state: 'migrated-empty', tables: target.tables.length };
}

async function verifyFreshstartD1({ phase, kind, account, token, request = fetch }) {
  assert.ok(phase === 'before' || phase === 'after');
  assert.ok(kind === 'app' || kind === 'recovery');
  assert.match(account ?? '', /^[a-f0-9]{32}$/);
  assert.ok(typeof token === 'string' && token.length > 0);
  verifyFreshstartConfig(JSON.parse(readFileSync(CONFIG, 'utf8')));
  const target = TARGETS[kind];
  const migrations = verifyPinnedMigrationSource(target);
  const root = `${BASE}/accounts/${account}/d1/database/${target.id}`;
  async function call(path, sql) {
    const response = await request(root + path, {
      method: sql ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token,
        ...(sql ? { 'Content-Type': 'application/json' } : {}) },
      ...(sql ? { body: JSON.stringify({ sql }) } : {}),
      redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    assert.equal(response.ok, true, 'Cloudflare D1 preflight HTTP failure');
    const body = await response.json();
    assert.equal(body?.success, true, 'Cloudflare D1 preflight API failure');
    return body;
  }
  const metadata = (await call('')).result;
  const bookmark = (await call('/time_travel/bookmark')).result?.bookmark;
  const objects = rows(await call('/query', `SELECT name, type FROM sqlite_master
    WHERE name NOT LIKE 'sqlite_%' ORDER BY name`));
  const tables = objects.filter(row => row.type === 'table').map(row => row.name);
  const empty = tables.length === 1 && tables[0] === '_cf_KV';
  let ledger;
  let counts;
  let control;
  if (!empty) {
    ledger = rows(await call('/query', 'SELECT id, name FROM d1_migrations ORDER BY id'));
    const sql = target.tables.filter(name => name !== 'd1_migrations')
      .map(name => `(SELECT COUNT(*) FROM "${name}") AS "${name}"`).join(', ');
    counts = rows(await call('/query', `SELECT ${sql}`))[0];
    if (kind === 'recovery') {
      control = rows(await call('/query',
        'SELECT mode, generation FROM recovery_control WHERE singleton = 1'));
    }
  }
  return { kind, phase, ...verifyFreshstartInventory({ target, phase, metadata,
    bookmark, objects, ledger, counts, control }, migrations) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  verifyFreshstartD1({ phase: process.argv[2], kind: process.argv[3],
    account: process.env.CLOUDFLARE_ACCOUNT_ID, token: process.env.CLOUDFLARE_API_TOKEN,
  }).then(result => console.log(JSON.stringify(result)), () => {
    console.error('Fresh-start D1 verification failed; no provider write authorized');
    process.exitCode = 1;
  });
}
