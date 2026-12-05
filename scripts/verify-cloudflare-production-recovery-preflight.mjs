import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { D1_SCHEMA_OBJECTS_SQL, loadExpectedD1Schema } from './cloudflare-d1-baseline-schema.mjs';

// Pre-enforcement, read-only inventory. This never approves unseal, key recovery,
// rollback, or fitness; a D1 bookmark cannot attest an independent custodian.
const ROOT = new URL('../cloudflare/', import.meta.url);
// Pin the only Production D1 destinations: manifest file contents must never select an outbound host or database.
const APP_DATABASE_ID = '347ead53-e44d-4507-8c8f-94d1d3bf1fd5';
const RECOVERY_DATABASE_ID = 'b06447f8-47f2-476e-9772-332af43f1c29';
// An aggregate read-only witness detects observable application writes during
// the two-DB inspection, without reading owner IDs or encrypted document bytes.
const APP_STATS_SQL = 'SELECT (SELECT COUNT(*) FROM cloud_account_keys) AS wrappedKeys, '
  + '(SELECT COUNT(*) FROM cloud_key_issuance) AS issuances, '
  + '(SELECT COUNT(*) FROM auth_principals) AS principals, '
  + '(SELECT COUNT(*) FROM sync_documents) AS syncDocuments, '
  + '(SELECT COUNT(*) FROM sync_receipts) AS syncReceipts, '
  + '(SELECT COALESCE(SUM(revision),0) FROM sync_state) AS syncStateRevisions';
function manifest() {
  const config = JSON.parse(readFileSync(new URL('api/wrangler.isolated.jsonc', ROOT), 'utf8'));
  assert.equal(config.name, 'thelogbook-api-isolated');
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.routes, undefined);
  assert.equal(config.d1_databases?.length, 2);
  const [app, recovery] = config.d1_databases;
  assert.equal(app?.binding, 'DB');
  assert.equal(recovery?.binding, 'RECOVERY_DB');
  assert.notEqual(app.database_id, recovery.database_id);
  assert.equal(app.database_id, APP_DATABASE_ID, 'unapproved application D1 destination');
  assert.equal(recovery.database_id, RECOVERY_DATABASE_ID, 'unapproved Recovery D1 destination');
  assert.equal(recovery.migrations_dir, '../recovery/migrations');
  for (const item of [app, recovery]) {
    assert.match(item.database_id ?? '', /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
    assert.ok(typeof item.database_name === 'string' && item.database_name.includes('-prod-'));
  }
  return { app, recovery, appBaseline: loadExpectedD1Schema('api/migrations/'),
    recoveryBaseline: loadExpectedD1Schema('recovery/migrations/') };
}

function requireDb(metadata, expected) {
  assert.equal(metadata?.uuid, expected.database_id, 'unexpected D1 UUID');
  assert.equal(metadata?.name, expected.database_name, 'unexpected D1 name');
  assert.equal(metadata?.jurisdiction, 'eu', 'D1 jurisdiction must be EU');
  assert.equal(metadata?.read_replication?.mode, 'disabled', 'unapproved D1 replication');
}

function requireLedger(rows, expected) {
  assert.ok(Array.isArray(rows) && rows.length === expected.length, 'incomplete D1 migration ledger');
  rows.forEach((row, i) => {
    assert.equal(row?.id, i + 1, 'non-contiguous D1 migration');
    assert.equal(row?.name, expected[i], 'unexpected D1 migration');
  });
}

function requireControl(rows) {
  assert.ok(Array.isArray(rows) && rows.length === 1, 'missing Recovery control');
  const control = rows[0];
  assert.equal(control.singleton, 1, 'invalid Recovery singleton');
  assert.equal(control.mode, 'sealed', 'Recovery must remain sealed at preflight');
  assert.equal(control.generation, 1, 'Recovery generation changed; independent pin review required');
  for (const key of ['owners', 'cutoffs', 'denials', 'pendingCutoffs']) {
    assert.equal(control[key], 0, 'nonempty Recovery ' + key + '; requires explicit reconciliation');
  }
  return control;
}

function requireSchema(rows, expected, label) {
  assert.ok(Array.isArray(rows), label + ' schema unavailable');
  // sqlite_schema returns the stored DDL. Keep the whole definition so a
  // trigger with the expected name and text but a different WHEN fails.
  assert.deepEqual(rows.map(row => ({ ...row })), expected.map(row => ({ ...row })),
    label + ' schema differs from current migrations');
}

function requireStats(rows) {
  assert.ok(Array.isArray(rows) && rows.length === 1, 'application inventory unavailable');
  const result = {};
  for (const key of ['wrappedKeys', 'issuances', 'principals',
    'syncDocuments', 'syncReceipts', 'syncStateRevisions']) {
    const value = rows[0]?.[key];
    assert.ok(Number.isSafeInteger(value) && value >= 0, 'invalid D1 inventory: ' + key);
    result[key] = value;
  }
  return result;
}

export function verifySealedProductionRecoveryInventory(input, expected = manifest()) {
  requireDb(input?.appMetadata, expected.app);
  requireDb(input?.recoveryMetadata, expected.recovery);
  assert.ok(typeof input.appBookmark === 'string' && input.appBookmark.length > 0,
    'application D1 bookmark unavailable');
  assert.ok(typeof input.recoveryBookmark === 'string' && input.recoveryBookmark.length > 0,
    'Recovery D1 bookmark unavailable');
  requireLedger(input.appLedger, expected.appBaseline.migrations);
  requireLedger(input.recoveryLedger, expected.recoveryBaseline.migrations);
  requireControl(input.controlBefore);
  requireSchema(input.appSchema, expected.appBaseline.schema, 'Application D1');
  requireSchema(input.recoverySchema, expected.recoveryBaseline.schema, 'Recovery D1');
  const stats = requireStats(input.appStats);
  const laterStats = requireStats(input.appStatsAfter);
  assert.deepEqual(laterStats, stats,
    'Application D1 counts/revisions changed during bounded readback');
  requireControl(input.controlAfter);
  // SQLite rows may have null prototypes; compare exact observed field values.
  assert.deepEqual(input.controlAfter.map(row => ({ ...row })),
    input.controlBefore.map(row => ({ ...row })),
    'Recovery changed during bounded readback');
  return {
    result: 'consistent-sealed-inventory-only',
    generation: 1,
    migrations: { app: expected.appBaseline.migrations.length, recovery: expected.recoveryBaseline.migrations.length },
    counts: stats,
    operationalReadiness: 'not-attested',
    limitations: ['KEK-independent-custody', 'KEK-cold-restore',
      'Recovery-independent-backup', 'external-generation-pin', 'runtime-rollout'],
  };
}

export async function inspectSealedProductionRecovery({ account, token, request = fetch }) {
  assert.match(account ?? '', /^[a-f0-9]{32}$/, 'invalid Cloudflare account');
  assert.ok(typeof token === 'string' && token.length > 0, 'missing read-only Cloudflare token');
  const expected = manifest();
  const base = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/d1/database/';
  async function read(id, suffix = '', sql) {
    assert.ok(!sql || (/^SELECT\b/.test(sql) && !/;|--|\/\*/.test(sql)),
      'preflight can submit only one read-only SELECT');
    const response = await request(base + id + suffix, {
      method: sql ? 'POST' : 'GET',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + token,
        ...(sql ? { 'Content-Type': 'application/json' } : {}) },
      ...(sql ? { body: JSON.stringify({ sql }) } : {}),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw Error('Recovery inventory HTTP ' + response.status);
    const data = await response.json();
    assert.equal(data?.success, true, 'Cloudflare inventory rejected');
    if (!sql) return data.result;
    assert.ok(Array.isArray(data.result) && data.result.length === 1
      && data.result[0]?.success === true && Array.isArray(data.result[0]?.results),
    'unexpected D1 query envelope');
    return data.result[0].results;
  }
  const a = APP_DATABASE_ID;
  const r = RECOVERY_DATABASE_ID;
  const controlSql = "SELECT singleton,mode,generation, "
    + "(SELECT COUNT(*) FROM recovery_owner_fences) AS owners, "
    + "(SELECT COUNT(*) FROM recovery_erasure_cutoffs) AS cutoffs, "
    + "(SELECT COUNT(*) FROM recovery_account_erasure_denials) AS denials, "
    + "(SELECT COUNT(*) FROM recovery_erasure_cutoffs WHERE finalized=0) AS pendingCutoffs "
    + "FROM recovery_control WHERE singleton=1";
  const evidence = {
    recoveryMetadata: await read(r),
    recoveryBookmark: (await read(r, '/time_travel/bookmark'))?.bookmark,
    controlBefore: await read(r, '/query', controlSql),
    appMetadata: await read(a),
    appBookmark: (await read(a, '/time_travel/bookmark'))?.bookmark,
    appLedger: await read(a, '/query', 'SELECT id,name FROM d1_migrations ORDER BY id'),
    recoveryLedger: await read(r, '/query', 'SELECT id,name FROM d1_migrations ORDER BY id'),
    appSchema: await read(a, '/query', D1_SCHEMA_OBJECTS_SQL),
    recoverySchema: await read(r, '/query', D1_SCHEMA_OBJECTS_SQL),
    appStats: await read(a, '/query', APP_STATS_SQL),
    // A second application witness is required inside the two Recovery
    // controls: the first count alone can miss writes racing the schema scan.
    appStatsAfter: await read(a, '/query', APP_STATS_SQL),
    controlAfter: await read(r, '/query', controlSql),
  };
  return verifySealedProductionRecoveryInventory(evidence, expected);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  inspectSealedProductionRecovery({
    account: process.env.CLOUDFLARE_ACCOUNT_ID, token: process.env.CLOUDFLARE_API_TOKEN,
  }).then(value => console.log(JSON.stringify(value)), () => {
    console.error('Recovery sealed Production readback failed; no readiness claimed');
    process.exitCode = 1;
  });
}
