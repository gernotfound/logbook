import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TARGETS, verifyPinnedMigrationSource } from './verify-cloudflare-freshstart-d1.mjs';

const API = 'https://api.cloudflare.com/client/v4';
export const MIGRATION = '0021_kinde_provider_event_proof.sql';
const MIGRATION_HASH = '1eda5fea6567450742a7fbf7eda6b2caf6fea0f1d345bdc70c02729566b2e8d6';
const EVENT_TABLE = 'kinde_account_erasure_provider_events';
const EVENT_TRIGGERS = [
  'kinde_account_erasure_provider_event_insert_fence',
  'kinde_account_erasure_provider_event_no_update',
  'kinde_account_erasure_provider_event_no_delete',
];

export function verifyCf06MigrationSource({
  config = JSON.parse(readFileSync(new URL('../cloudflare/api/wrangler.isolated.jsonc', import.meta.url))),
  names = readdirSync(TARGETS.app.dir).filter(name => name.endsWith('.sql')).sort(),
  sql = readFileSync(new URL(MIGRATION, TARGETS.app.dir)),
} = {}) {
  assert.deepEqual(config.d1_databases?.map(entry => [entry.binding, entry.database_name,
    entry.database_id, entry.migrations_dir]), [
    ['DB', TARGETS.app.name, TARGETS.app.id, './migrations'],
    ['RECOVERY_DB', TARGETS.recovery.name, TARGETS.recovery.id, '../recovery/migrations'],
  ], 'Production D1 pair or migration directory changed');
  assert.notEqual(TARGETS.app.id, TARGETS.recovery.id);
  const baseline = verifyPinnedMigrationSource(TARGETS.app);
  assert.deepEqual(names, [...baseline, MIGRATION], '0021 must be the only migration after baseline');
  assert.equal(createHash('sha256').update(sql).digest('hex'), MIGRATION_HASH,
    '0021 SQL differs from reviewed source');
  return [...baseline, MIGRATION];
}

function rows(body) {
  assert.equal(body?.success, true, 'D1 query API rejected the request');
  assert.ok(Array.isArray(body.result) && body.result.length === 1
    && body.result[0]?.success === true && Array.isArray(body.result[0]?.results),
  'Malformed D1 query result');
  return body.result[0].results;
}

function verifyDatabase(metadata, bookmark, target) {
  assert.equal(metadata?.uuid, target.id, 'D1 UUID mismatch');
  assert.equal(metadata?.name, target.name, 'D1 name mismatch');
  assert.equal(metadata?.jurisdiction, 'eu', 'D1 jurisdiction changed');
  assert.equal(metadata?.read_replication?.mode, 'disabled', 'Unexpected D1 replicas');
  assert.ok(typeof bookmark === 'string' && bookmark.length > 0, 'PITR bookmark unavailable');
}

export function verifyCf06Snapshot({ phase, app, recovery }, { historicalNames = null } = {}) {
  assert.ok(phase === 'before' || phase === 'after', 'Unknown migration phase');
  // Historical 0021 regression fixtures may supply only its exact pinned
  // prefix. The Production CLI never supplies this override.
  const names = verifyCf06MigrationSource(historicalNames === null ? {} : { names: historicalNames });
  verifyDatabase(app.metadata, app.bookmark, TARGETS.app);
  verifyDatabase(recovery.metadata, recovery.bookmark, TARGETS.recovery);

  assert.deepEqual(app.ledger, names.slice(0, phase === 'before' ? 20 : 21)
    .map((name, index) => ({ id: index + 1, name })), 'Unexpected app migration ledger');
  assert.deepEqual(recovery.ledger, verifyPinnedMigrationSource(TARGETS.recovery)
    .map((name, index) => ({ id: index + 1, name })), 'Unexpected recovery migration ledger');

  assert.ok(Array.isArray(app.objects) && Array.isArray(recovery.objects), 'Missing schema inventory');
  const expectedTables = ['_cf_KV', ...TARGETS.app.tables,
    ...(phase === 'after' ? [EVENT_TABLE] : [])].sort();
  assert.deepEqual(app.objects.filter(row => row.type === 'table').map(row => row.name).sort(),
    expectedTables, 'App schema tables differ from reviewed baseline');
  assert.deepEqual(recovery.objects.filter(row => row.type === 'table').map(row => row.name).sort(),
    ['_cf_KV', ...TARGETS.recovery.tables].sort(), 'Recovery schema changed');

  for (const name of TARGETS.app.guards) {
    assert.ok(app.objects.some(row => row.type === 'trigger' && row.name === name),
      'Missing app integrity trigger: ' + name);
  }
  for (const name of TARGETS.recovery.guards) {
    assert.ok(recovery.objects.some(row => row.type === 'trigger' && row.name === name),
      'Missing Recovery integrity trigger: ' + name);
  }
  for (const name of EVENT_TRIGGERS) {
    assert.equal(app.objects.some(row => row.type === 'trigger' && row.name === name),
      phase === 'after', 'Unexpected CF-06 proof trigger: ' + name);
  }
  const eventTable = app.objects.find(row => row.type === 'table' && row.name === EVENT_TABLE);
  const completion = app.objects.find(row => row.type === 'trigger'
    && row.name === 'kinde_account_erasure_completion_fence');
  assert.ok(completion?.sql?.includes(EVENT_TABLE) === (phase === 'after'),
    'Completion fence does not match migration phase');
  if (phase === 'after') {
    assert.match(eventTable.sql ?? '', /\bSTRICT\b/, 'Proof table must be STRICT');
    assert.ok(app.objects.filter(row => EVENT_TRIGGERS.includes(row.name))
      .every(row => typeof row.sql === 'string' && row.sql.includes('RAISE(ABORT')),
    'CF-06 proof triggers are not the expected guards');
  }

  assert.deepEqual(recovery.control, [{ mode: 'sealed', generation: 1 }],
    'Recovery must remain sealed at generation 1 during this schema-only change');
  assert.equal(recovery.denials?.[0]?.count, 0, 'Unexpected Recovery deletion deny');
  assert.equal(app.counts?.length, 1, 'Missing application aggregate counts');
  for (const field of ['requests', 'intents', 'provider_progress', 'completions', 'targets']) {
    assert.equal(app.counts[0][field], 0, 'Active or historical account erasure present: ' + field);
  }
  assert.ok(Number.isSafeInteger(app.counts[0].principals) && app.counts[0].principals >= 0,
    'Invalid account count');
  return { phase, appMigrations: app.ledger.length, recoveryMigrations: recovery.ledger.length,
    recovery: 'sealed', providerWrites: 0 };
}

const OBJECTS_SQL = `SELECT name, type, sql FROM sqlite_master
  WHERE name NOT GLOB 'sqlite_*' ORDER BY name`;
const COUNTS_SQL = `SELECT
  (SELECT COUNT(*) FROM auth_principals) AS principals,
  (SELECT COUNT(*) FROM kinde_account_erasure_requests) AS requests,
  (SELECT COUNT(*) FROM kinde_account_erasure_intents) AS intents,
  (SELECT COUNT(*) FROM kinde_account_erasure_provider_progress) AS provider_progress,
  (SELECT COUNT(*) FROM kinde_account_erasure_completions) AS completions,
  (SELECT COUNT(*) FROM kinde_erasure_targets) AS targets`;

/** Read-only inventory shared by independently pinned schema transitions. */
export async function readCf06Inventory({ account, token, request = fetch }) {
  assert.match(account ?? '', /^[0-9a-f]{32}$/, 'Invalid Cloudflare account');
  assert.ok(typeof token === 'string' && token.length > 0, 'Missing separate D1 migration token');

  async function read(target, endpoint, sql) {
    const response = await request(`${API}/accounts/${account}/d1/database/${target.id}${endpoint}`, {
      method: sql ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`,
        ...(sql ? { 'Content-Type': 'application/json' } : {}) },
      ...(sql ? { body: JSON.stringify({ sql }) } : {}),
      redirect: 'error', signal: AbortSignal.timeout(12000),
    });
    assert.ok(response.ok, 'Cloudflare D1 readback HTTP ' + response.status);
    const data = await response.json();
    assert.equal(data?.success, true, 'Cloudflare D1 readback failed');
    return sql ? rows(data) : data.result;
  }
  async function inventory(target) {
    const metadata = await read(target, '');
    const bookmark = (await read(target, '/time_travel/bookmark'))?.bookmark;
    const objects = await read(target, '/query', OBJECTS_SQL);
    const ledger = await read(target, '/query', 'SELECT id, name FROM d1_migrations ORDER BY id');
    return { metadata, bookmark, objects, ledger };
  }
  const app = await inventory(TARGETS.app);
  app.counts = await read(TARGETS.app, '/query', COUNTS_SQL);
  const recovery = await inventory(TARGETS.recovery);
  recovery.control = await read(TARGETS.recovery, '/query',
    'SELECT mode, generation FROM recovery_control WHERE singleton = 1');
  recovery.denials = await read(TARGETS.recovery, '/query',
    'SELECT COUNT(*) AS count FROM recovery_account_erasure_denials');
  return { app, recovery };
}

export async function readCf06Snapshot({ phase, account, token, request = fetch, historicalNames = null }) {
  assert.ok(phase === 'before' || phase === 'after');
  // The historical 0021 operator workflow remains intentionally pinned;
  // pending 0022 must be rejected before any remote read or write.
  verifyCf06MigrationSource(historicalNames === null ? {} : { names: historicalNames });
  return { phase, ...await readCf06Inventory({ account, token, request }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const phase = process.argv[2];
    if (phase === 'source') {
      verifyCf06MigrationSource();
      console.log('Reviewed CF-06 D1 migration source and Production target verified');
    } else {
      const snapshot = await readCf06Snapshot({ phase,
        account: process.env.CLOUDFLARE_ACCOUNT_ID,
        token: process.env.CLOUDFLARE_API_TOKEN });
      console.log(JSON.stringify(verifyCf06Snapshot(snapshot)));
    }
  } catch (error) {
    console.error('CF-06 D1 migration gate stopped: ' + error.message);
    process.exitCode = 1;
  }
}
