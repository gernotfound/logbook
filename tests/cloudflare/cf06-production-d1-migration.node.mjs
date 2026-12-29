import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { TARGETS, verifyPinnedMigrationSource } from '../../scripts/verify-cloudflare-freshstart-d1.mjs';
import { MIGRATION, readCf06Snapshot, verifyCf06MigrationSource,
  verifyCf06Snapshot } from '../../scripts/verify-cf06-d1-migration.mjs';
import { verifyCf06D1Release } from '../../scripts/verify-cf06-d1-release-gate.mjs';
import { verifyCf02ProductionSchema } from '../../scripts/verify-cf02-production-schema.mjs';

const baseline = verifyPinnedMigrationSource(TARGETS.app);
const recoveryBaseline = verifyPinnedMigrationSource(TARGETS.recovery);
const historicalNames = [...baseline, MIGRATION];
const historical = { historicalNames };

function ledger(names) {
  return names.map((name, index) => ({ id: index + 1, name }));
}

function objects(target, phase) {
  const rows = ['_cf_KV', ...target.tables].map(name => ({ name, type: 'table', sql: 'CREATE TABLE ' + name }));
  rows.push(...target.guards.map(name => ({ name, type: 'trigger', sql: 'CREATE TRIGGER ' + name })));
  if (target === TARGETS.app) {
    rows.push({ name: 'kinde_account_erasure_completion_fence', type: 'trigger',
      sql: phase === 'after' ? 'CREATE TRIGGER kinde_account_erasure_completion_fence kinde_account_erasure_provider_events'
        : 'CREATE TRIGGER kinde_account_erasure_completion_fence' });
    if (phase === 'after') {
      rows.push({ name: 'kinde_account_erasure_provider_events', type: 'table',
        sql: 'CREATE TABLE kinde_account_erasure_provider_events (...) STRICT' });
      for (const name of ['kinde_account_erasure_provider_event_insert_fence',
        'kinde_account_erasure_provider_event_no_update',
        'kinde_account_erasure_provider_event_no_delete']) {
        rows.push({ name, type: 'trigger', sql: 'CREATE TRIGGER ' + name + ' RAISE(ABORT)' });
      }
    }
  }
  return rows;
}

function snapshot(phase) {
  function metadata(target) {
    return { uuid: target.id, name: target.name, jurisdiction: 'eu',
      read_replication: { mode: 'disabled' } };
  }
  return {
    phase,
    app: { metadata: metadata(TARGETS.app), bookmark: 'bookmark-app',
      objects: objects(TARGETS.app, phase),
      ledger: ledger(phase === 'before' ? baseline : [...baseline, MIGRATION]),
      counts: [{ principals: 1, requests: 0, intents: 0, provider_progress: 0,
        completions: 0, targets: 0 }] },
    recovery: { metadata: metadata(TARGETS.recovery), bookmark: 'bookmark-recovery',
      objects: objects(TARGETS.recovery), ledger: ledger(recoveryBaseline),
      control: [{ mode: 'sealed', generation: 1 }], denials: [{ count: 0 }] },
  };
}

void test('0021 source is pinned, exclusively additive to the reviewed Production D1 pair', () => {
  assert.equal(verifyCf06MigrationSource({ names: historicalNames }).length, 21);
  assert.throws(() => verifyCf06MigrationSource(), /only migration/,
    'the retired 0021 Production workflow must refuse pending migration 0022');
  assert.throws(() => verifyCf06MigrationSource({ names: [...baseline, MIGRATION, '0022_surprise.sql'] }),
    /only migration/);
  assert.throws(() => verifyCf06MigrationSource({ names: historicalNames, sql: 'DROP TABLE auth_principals;' }),
    /reviewed source/);
  const config = JSON.parse(readFileSync('cloudflare/api/wrangler.isolated.jsonc', 'utf8'));
  config.d1_databases[0].database_id = config.d1_databases[1].database_id;
  assert.throws(() => verifyCf06MigrationSource({ names: historicalNames, config }), /Production D1 pair/);
});

void test('readback accepts 20→21 only with the signed-event table and fences', () => {
  assert.equal(verifyCf06Snapshot(snapshot('before'), historical).appMigrations, 20);
  assert.equal(verifyCf06Snapshot(snapshot('after'), historical).appMigrations, 21);
  const invalid = [
    current => { current.app.metadata.uuid = 'wrong'; },
    current => { current.app.ledger.pop(); },
    current => { current.app.objects = current.app.objects.filter(row => row.name !== 'kinde_account_erasure_provider_event_no_delete'); },
    current => { current.app.objects.find(row => row.name === 'kinde_account_erasure_completion_fence').sql = 'old'; },
    current => { current.app.counts[0].requests = 1; },
    current => { current.recovery.control[0].mode = 'open'; },
    current => { current.recovery.control[0].generation = 2; },
    current => { current.recovery.metadata.jurisdiction = 'default'; },
    current => { current.recovery.denials[0].count = 1; },
    current => { current.recovery.ledger.pop(); },
  ];
  for (const change of invalid) {
    const current = snapshot('after');
    change(current);
    assert.throws(() => verifyCf06Snapshot(current, historical));
  }
});

void test('Cloudflare preflight uses only fixed metadata reads and SELECT queries', async () => {
  const fixture = snapshot('before');
  const calls = [];
  const request = async (url, options) => {
    const isRecovery = url.includes(TARGETS.recovery.id);
    const current = isRecovery ? fixture.recovery : fixture.app;
    const endpoint = url.split('/d1/database/')[1].split('/').slice(1).join('/');
    const sql = options.body && JSON.parse(options.body).sql;
    calls.push({ isRecovery, endpoint, method: options.method, sql });
    let result;
    if (!endpoint) result = current.metadata;
    else if (endpoint === 'time_travel/bookmark') result = { bookmark: current.bookmark };
    else if (sql?.includes('sqlite_master')) result = current.objects;
    else if (sql?.includes('d1_migrations')) result = current.ledger;
    else if (sql?.includes('auth_principals')) result = current.counts;
    else if (sql?.includes('recovery_control')) result = current.control;
    else if (sql?.includes('recovery_account_erasure_denials')) result = current.denials;
    else throw new Error('Unexpected provider query: ' + sql);
    return { ok: true, json: async () => ({ success: true, result: sql
      ? [{ success: true, results: result }] : result }) };
  };
  const actual = await readCf06Snapshot({ phase: 'before', account: 'a'.repeat(32), token: 'synthetic', request, historicalNames });
  assert.equal(verifyCf06Snapshot(actual, historical).providerWrites, 0);
  assert.equal(calls.length, 11);
  assert.ok(calls.every(call => call.method === (call.sql ? 'POST' : 'GET')));
  assert.ok(calls.filter(call => call.sql).every(call => /^\s*SELECT\b/.test(call.sql)));
});

function installedSchema(target) {
  const db = new DatabaseSync(':memory:');
  try {
    const names = target === TARGETS.app ? [...baseline, MIGRATION] : recoveryBaseline;
    for (const name of names) db.exec(readFileSync(new URL(name, target.dir), 'utf8'));
    return db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
      .all().map(({ type, name, sql }) => ({ type, name, sql }));
  } finally {
    db.close();
  }
}

function productionSnapshot() {
  const fixture = snapshot('after');
  fixture.app.objects = installedSchema(TARGETS.app);
  fixture.recovery.objects = installedSchema(TARGETS.recovery);
  return fixture;
}

void test('CF-02 periodic audit checks exact DDL, not just migration names and trigger presence', () => {
  const valid = productionSnapshot();
  assert.deepEqual(verifyCf02ProductionSchema(valid, historical), {
    application: { migrations: 21, schemaObjects: 124 },
    recovery: { migrations: 5, schemaObjects: 21 },
    recoveryControl: { mode: 'sealed', generation: 1 }, providerWrites: 0,
  });
  const mutations = [
    item => { item.app.objects.find(row => row.name === 'auth_principal_fence').sql =
      'CREATE TRIGGER auth_principal_fence BEFORE UPDATE ON auth_principals BEGIN SELECT 1; END'; },
    item => { item.recovery.objects.find(row => row.name === 'recovery_owner_no_delete').sql =
      'CREATE TRIGGER recovery_owner_no_delete BEFORE DELETE ON recovery_owner_fences BEGIN SELECT 1; END'; },
    item => { item.app.objects.push({ type: 'table', name: 'unexpected_data', sql: 'CREATE TABLE unexpected_data (x)' }); },
    item => { item.app.objects = item.app.objects.filter(row => row.name !== 'sync_state'); },
    item => { item.app.ledger[20].name = '0021_unreviewed.sql'; },
    item => { item.recovery.ledger.pop(); },
    item => { item.recovery.metadata.jurisdiction = 'default'; },
    item => { item.recovery.control[0].mode = 'open'; },
  ];
  for (const change of mutations) {
    const candidate = productionSnapshot();
    change(candidate);
    assert.throws(() => verifyCf02ProductionSchema(candidate, historical), /schema|ledger|EU|sealed/);
  }
  const open = productionSnapshot();
  open.recovery.control[0] = { mode: 'open', generation: 2 };
  assert.equal(verifyCf02ProductionSchema(open, { requireSealed: false, historicalNames }).recoveryControl.mode, 'open');
  open.recovery.control[0] = { mode: 'open', generation: 0 };
  assert.throws(() => verifyCf02ProductionSchema(open, { requireSealed: false, historicalNames }), /malformed/);
});

void test('exact-main gate denies stale, unverified or non-manual migration', async () => {
  const sha = 'a'.repeat(40);
  const args = { repository: 'gernotfound/logbook', sha,
    event: 'workflow_dispatch', ref: 'refs/heads/main', workflowSha: sha,
    localSha: sha, remoteSha: sha };
  let verified = 0;
  await verifyCf06D1Release({ ...args, verifyGate: async ({ sha: gotSha }) => {
    verified += 1;
    assert.equal(gotSha, sha);
  } });
  assert.equal(verified, 1);
  for (const override of [ { remoteSha: 'b'.repeat(40) }, { localSha: 'b'.repeat(40) },
    { event: 'push' }, { ref: 'refs/heads/feature' }, { workflowSha: 'b'.repeat(40) } ]) {
    await assert.rejects(verifyCf06D1Release({ ...args, ...override, verifyGate: async () => { verified += 1; } }));
  }
  assert.equal(verified, 1);
  await assert.rejects(verifyCf06D1Release({ ...args,
    verifyGate: async () => { throw new Error('CodeQL failed'); } }), /CodeQL failed/);
});

void test('0032 D1 read-only preflight and postflight use a read credential distinct from migration writes', () => {
  const workflow = readFileSync('.github/workflows/cloudflare-d1-production-migrations.yml', 'utf8');
  const verifier = readFileSync('scripts/verify-sec3-d1-migration.mjs', 'utf8');
  assert.match(verifier, /token: process\.env\.CLOUDFLARE_D1_READ_TOKEN/);
  assert.doesNotMatch(verifier, /token: process\.env\.CLOUDFLARE_D1_API_TOKEN/);
  for (const phase of ['before-legal-renewals', 'after-legal-renewals']) {
    const step = workflow.split(/\n\s+- name: /).find(item =>
      item.includes('run: node scripts/verify-sec3-d1-migration.mjs ' + phase));
    assert.ok(step, 'missing migration ' + phase + ' readback step');
    assert.match(step, /CLOUDFLARE_ACCOUNT_ID: \$\{\{ vars\.CLOUDFLARE_ACCOUNT_ID \}\}/);
    assert.match(step, /CLOUDFLARE_D1_READ_TOKEN: \$\{\{ secrets\.CLOUDFLARE_D1_READ_TOKEN \}\}/);
    assert.doesNotMatch(step, /secrets\.CLOUDFLARE_D1_API_TOKEN/);
  }
  const credential = workflow.split(/\n\s+- name: /).find(item =>
    item.includes('Require dedicated migration write credential'));
  assert.ok(credential, 'missing dedicated write credential preflight');
  assert.match(credential, /\[\[ -z "\$CLOUDFLARE_API_TOKEN" \]\]/);
  assert.match(credential, /exit 1/);
  assert.ok(workflow.indexOf('Require dedicated migration write credential') < workflow.indexOf('before-legal-renewals'));
  const apply = workflow.split(/\n\s+- name: /).find(item =>
    item.includes('tools/wrangler/node_modules/.bin/wrangler d1 migrations apply'));
  assert.ok(apply, 'missing reviewed Wrangler migration step');
  assert.match(apply, /CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_D1_API_TOKEN \}\}/);
});

void test('one-off reviewed migration workflow cannot run on branch or without exact gate', () => {
  const file = readFileSync('.github/workflows/cloudflare-d1-production-migrations.yml', 'utf8');
  assert.match(file, /workflow_dispatch:/);
  assert.doesNotMatch(file, /workflow_run:|\bpush:/);
  assert.match(file, /github\.ref == 'refs\/heads\/main'/);
  assert.match(file, /secrets\.CLOUDFLARE_D1_API_TOKEN/);
  assert.doesNotMatch(file, /CLOUDFLARE_D1_MIGRATION_TOKEN/);
  assert.doesNotMatch(file, /secrets\.CLOUDFLARE_API_TOKEN/);
  assert.match(file, /verify-cf06-d1-release-gate\.mjs/g);
  assert.match(file, /verify-sec3-d1-migration\.mjs before-legal-renewals/);
  assert.match(file, /verify-sec3-d1-migration\.mjs after-legal-renewals/);
  assert.match(file, /migrate-legal-renewals-0032/);
  assert.doesNotMatch(file, /migrate-invite-codes-0031|migrate-operator-erasure-0030|migrate-online-session-0029|migrate-cf03-0027|migrate-cf03-0023|migrate-cf03-0022|migrate-cf06-0021/);
  assert.ok(file.indexOf('before-legal-renewals') < file.indexOf('d1 migrations apply'));
  assert.ok(file.indexOf('d1 migrations apply') < file.indexOf('after-legal-renewals'));
  assert.match(file, /thelogbook-prod-app-eu-fresh-20261129 --remote/);
  assert.doesNotMatch(file, /thelogbook-prod-recovery-eu-fresh-20261129 --remote/);
});
