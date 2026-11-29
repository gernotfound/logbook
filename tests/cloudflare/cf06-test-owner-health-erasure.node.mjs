import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import worker from '../../cloudflare/jobs/health-erasure-test-owner-worker.mjs';
import generalWorker from '../../cloudflare/jobs/health-erasure-worker.mjs';
import { wrapCloudAccountDataKey } from '../../cloudflare/api/cloud-key-crypto.mjs';
import { applyCurrentD1RecoverySchema } from './current-d1-schema.mjs';
import {
  armIndependentHealthWithdrawal, enrollIndependentOwner, recordVerifiedInitialConsent,
} from '../../cloudflare/recovery/independent-owner-fence.mjs';

const A = 'k_' + 'a'.repeat(43);
const B = 'k_' + 'b'.repeat(43);
const KEK = Buffer.alloc(32, 23).toString('base64');
const future = () => new Date(Math.floor((Date.now() + 2 * 24 * 3600_000) / 1000) * 1000)
  .toISOString().replace('.000Z', 'Z');
const files = readdirSync(new URL('../../cloudflare/api/migrations/', import.meta.url))
  .filter(name => /^[0-9]{4}_[a-z0-9_]+\.sql$/.test(name)).sort();

class Statement {
  constructor(sqlite, sql, args = []) { this.sqlite = sqlite; this.sql = sql; this.args = args; }
  bind(...args) { return new Statement(this.sqlite, this.sql, args); }
  async first() { return this.sqlite.prepare(this.sql).get(...this.args) ?? null; }
  async run() {
    const r = this.sqlite.prepare(this.sql).run(...this.args);
    return { success: true, meta: { changes: r.changes } };
  }
}
class D1Sqlite {
  constructor(sqlite) { this.sqlite = sqlite; }
  withSession(mode) { assert.equal(mode, 'first-primary'); return this; }
  prepare(sql) { return new Statement(this.sqlite, sql); }
}
function fixture() {
  const app = new DatabaseSync(':memory:');
  const recovery = new DatabaseSync(':memory:');
  app.exec('PRAGMA foreign_keys=ON');
  recovery.exec('PRAGMA foreign_keys=ON');
  for (const file of files) {
    app.exec(readFileSync(new URL('../../cloudflare/api/migrations/' + file, import.meta.url), 'utf8'));
  }
  applyCurrentD1RecoverySchema(recovery);
  recovery.exec("UPDATE recovery_control SET mode='open', generation=2 WHERE singleton=1");
  return { app, recovery, DB: new D1Sqlite(app), RECOVERY_DB: new D1Sqlite(recovery) };
}
async function addWithdrawnOwner(f, uid, age = 0) {
  const now = Date.now() - 20_000;
  f.app.prepare('INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?,\'active\',?,1)')
    .run(uid, now);
  f.app.prepare("INSERT INTO sync_subjects(uid,status,consent_revision,fence_epoch) VALUES (?,'active',1,1)")
    .run(uid);
  f.app.prepare('INSERT INTO sync_state(uid,revision) VALUES (?,0)').run(uid);
  f.app.prepare(`INSERT INTO health_consent_acceptances
    (uid,consent_revision,privacy_version,terms_version,accepted_at_ms,over_18_confirmed)
    VALUES (?,1,'1.3.9','1.2.5',?,1)`).run(uid, now);
  await enrollIndependentOwner(f.RECOVERY_DB, uid);
  await armIndependentHealthWithdrawal(f.RECOVERY_DB,
    await recordVerifiedInitialConsent(f.DB, f.RECOVERY_DB, uid));
  const key = crypto.getRandomValues(new Uint8Array(32));
  const sealed = await wrapCloudAccountDataKey(uid, key, KEK);
  key.fill(0);
  f.app.prepare(`INSERT INTO cloud_account_keys
    (uid,consent_revision,format,version,key_version,iv,ciphertext,tag,issued_at_ms)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(uid, 1, sealed.format, sealed.version, sealed.keyVersion,
    sealed.iv, sealed.ciphertext, sealed.tag, Date.now() - 1000);
  f.app.prepare('INSERT INTO sync_documents(uid,path,envelope_json,revision) VALUES (?,?,?,1)')
    .run(uid, '', '{"sealed":"synthetic-ciphertext"}');
  f.app.prepare('INSERT INTO health_erasure_jobs(uid,consent_revision,fence_epoch,requested_at_ms) VALUES (?,1,1,?)')
    .run(uid, Date.now() - age);
}
const row = (f, table, uid) => f.app.prepare('SELECT * FROM ' + table + ' WHERE uid = ?').get(uid);
const env = f => ({
  DB: f.DB, RECOVERY_DB: f.RECOVERY_DB,
  CF06_TEST_ENABLED: 'enabled', CF06_TEST_MODE: 'health-only',
  CF06_TEST_OWNER_UID: A, CF06_RECOVERY_GENERATION: '2', CF06_TEST_EXPIRES_AT: future(),
});

void test('retired test-only manifest has no cron and is disabled even if manually invoked', () => {
  const c = JSON.parse(readFileSync('cloudflare/jobs/wrangler.test-owner.jsonc', 'utf8'));
  const general = JSON.parse(readFileSync('cloudflare/jobs/wrangler.isolated.jsonc', 'utf8'));
  assert.notEqual(c.name, general.name);
  assert.equal(c.name, 'thelogbook-cf06-health-erasure-test-isolated');
  assert.deepEqual(Object.keys(c).sort(), [
    'compatibility_date', 'd1_databases', 'main', 'name', 'preview_urls', 'triggers', 'vars', 'workers_dev',
  ]);
  assert.equal(c.main, './health-erasure-test-owner-worker.mjs');
  assert.equal(c.workers_dev, false);
  assert.equal(c.preview_urls, false);
  assert.deepEqual(c.triggers, { crons: [] });
  assert.equal(c.vars.CF06_TEST_MODE, 'health-only');
  assert.equal(c.vars.CF06_TEST_ENABLED, 'disabled');
  assert.equal(c.vars.CF06_TEST_EXPIRES_AT, '2026-12-02T00:00:00Z');
  assert.equal(c.vars.CF06_RECOVERY_GENERATION, '2');
  assert.deepEqual(Object.keys(c.vars).sort(), [
    'CF06_RECOVERY_GENERATION', 'CF06_TEST_ENABLED', 'CF06_TEST_EXPIRES_AT', 'CF06_TEST_MODE',
  ]);
  // The disabled test-owner Worker must not silently follow the new
  // production D1 pair while its old live script awaits retirement.
  assert.deepEqual(c.d1_databases.map(db => db.database_id), [
    '9aa51833-8adc-495f-bdfc-93b5542e8023',
    '19dad53f-0dda-4503-b161-758ac8cb7b21',
  ]);
  assert.deepEqual(general.d1_databases.map(db => db.database_id), [
    '347ead53-e44d-4507-8c8f-94d1d3bf1fd5',
    'b06447f8-47f2-476e-9772-332af43f1c29',
  ]);
  for (const field of ['route', 'routes', 'assets', 'services', 'unsafe', 'secrets']) {
    assert.equal(Object.hasOwn(c, field), false, field);
  }
  assert.equal(JSON.stringify(c).includes(A), false);
  assert.equal(Object.hasOwn(c.vars, 'CF06_TEST_OWNER_UID'), false);
  assert.equal(Object.hasOwn(worker, 'fetch'), false);
  assert.equal(Object.hasOwn(generalWorker, 'fetch'), false);
});

void test('test-only cron pauses before reading either D1 without exact independent gates', async () => {
  const base = {
    CF06_TEST_ENABLED: 'enabled', CF06_TEST_MODE: 'health-only',
    CF06_RECOVERY_GENERATION: '2', CF06_TEST_OWNER_UID: A, CF06_TEST_EXPIRES_AT: future(),
  };
  for (const changed of [
    { CF06_TEST_ENABLED: undefined }, { CF06_TEST_ENABLED: 'enabled ' },
    { CF06_TEST_MODE: 'health' }, { CF06_TEST_MODE: 'account-application' },
    { CF06_TEST_OWNER_UID: undefined }, { CF06_TEST_OWNER_UID: B.slice(0, -1) },
    { CF06_RECOVERY_GENERATION: undefined }, { CF06_RECOVERY_GENERATION: '02' },
    { CF06_TEST_EXPIRES_AT: '2020-01-01T00:00:00Z' },
    { CF06_TEST_EXPIRES_AT: '2099-01-01T00:00:00Z' },
    { CF06_TEST_EXPIRES_AT: '2026-13-01T00:00:00Z' },
  ]) {
    const gated = { ...base, ...changed };
    Object.defineProperties(gated, {
      DB: { get() { throw new Error('unexpected-app-db'); } },
      RECOVERY_DB: { get() { throw new Error('unexpected-recovery-db'); } },
    });
    assert.deepEqual(await worker.scheduled({}, gated), { outcome: 'paused' });
  }
  assert.deepEqual(await worker.scheduled({}, undefined), { outcome: 'paused' });
});

void test('test-only cron never leases, deletes or reconciles a second owner, even with an older job/cutoff', async () => {
  const f = fixture();
  try {
    await addWithdrawnOwner(f, B, 10_000);
    await addWithdrawnOwner(f, A, 1_000);
    f.recovery.prepare('INSERT INTO recovery_erasure_cutoffs(uid,consent_revision,fence_epoch) VALUES (?,1,1)')
      .run(B);
    const bJob = { ...row(f, 'health_erasure_jobs', B) };
    const beforeB = f.recovery.prepare('SELECT * FROM recovery_erasure_cutoffs WHERE uid=?').get(B);
    const tick = () => worker.scheduled({}, env(f));
    assert.deepEqual(await tick(), { outcome: 'progress', phase: 'data', removed: 1, table: 'sync_documents' });
    assert.equal(row(f, 'sync_documents', A), undefined);
    assert.ok(row(f, 'sync_documents', B));
    assert.deepEqual({ ...row(f, 'health_erasure_jobs', B) }, bJob);
    assert.deepEqual(f.recovery.prepare('SELECT * FROM recovery_erasure_cutoffs WHERE uid=?').get(B), beforeB);

    f.app.prepare('UPDATE health_erasure_jobs SET lease_until_ms = ? WHERE uid = ?')
      .run(Date.now() - 1, A);
    assert.deepEqual(await tick(), { outcome: 'awaiting-keys' });
    f.app.prepare('UPDATE health_erasure_jobs SET lease_until_ms = ? WHERE uid = ?')
      .run(Date.now() - 1, A);
    assert.deepEqual(await tick(), { outcome: 'complete', keyDisposition: 'destroyed' });
    assert.equal(row(f, 'health_erasure_jobs', A).status, 'complete');
    assert.equal(row(f, 'sync_subjects', A).erased_before_revision, 2);
    assert.equal(f.recovery.prepare('SELECT erased_before_revision FROM recovery_owner_fences WHERE uid=?')
      .get(A).erased_before_revision, 2);
    assert.deepEqual({ ...row(f, 'health_erasure_jobs', B) }, bJob);
    assert.ok(row(f, 'cloud_account_keys', B));
    assert.deepEqual(f.recovery.prepare('SELECT * FROM recovery_erasure_cutoffs WHERE uid=?').get(B), beforeB);
    assert.deepEqual(await tick(), { outcome: 'idle' });
  } finally { f.app.close(); f.recovery.close(); }
});

void test('test-only cron cannot start against sealed or advanced recovery generation', async () => {
  const f = fixture();
  try {
    await addWithdrawnOwner(f, A);
    f.recovery.exec("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1");
    await assert.rejects(worker.scheduled({}, env(f)), /independent-recovery-fence-unavailable/);
    assert.equal(row(f, 'health_erasure_jobs', A).lease_epoch, 0);
    assert.ok(row(f, 'sync_documents', A));
  } finally { f.app.close(); f.recovery.close(); }
});
