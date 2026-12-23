import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import worker from '../../cloudflare/jobs/health-erasure-worker.mjs';

const fromRoot = path => new URL('../../' + path, import.meta.url);

void test('retired CF-06 test-owner deploy cannot be recreated from the current tree', () => {
  for (const path of [
    'cloudflare/jobs/wrangler.test-owner.jsonc',
    'cloudflare/jobs/health-erasure-test-owner-worker.mjs',
  ]) {
    assert.equal(existsSync(fromRoot(path)), false, path);
  }

  const manifest = JSON.parse(readFileSync(fromRoot('cloudflare/jobs/wrangler.isolated.jsonc'), 'utf8'));
  assert.equal(manifest.main, './erasure-worker-entrypoint.mjs');
  assert.equal(manifest.workers_dev, false);
  assert.equal(manifest.preview_urls, false);
  assert.equal(Object.hasOwn(manifest, 'triggers'), false);
  assert.equal(Object.hasOwn(manifest, 'vars'), false);
  assert.deepEqual(manifest.d1_databases.map(db => db.database_name), [
    'thelogbook-prod-app-eu-fresh-20261129',
    'thelogbook-prod-recovery-eu-fresh-20261129',
  ]);

  const runner = readFileSync(fromRoot('cloudflare/jobs/health-erasure-worker.mjs'), 'utf8');
  const cutoff = readFileSync(fromRoot('cloudflare/recovery/terminal-erasure-cutoff.mjs'), 'utf8');
  assert.doesNotMatch(runner, /runTestOwnerHealthErasureTick|FIND_TEST_OWNER_JOB|testOwnerUid/);
  assert.doesNotMatch(cutoff, /testOwnerUid/);
  assert.equal(Object.hasOwn(worker, 'fetch'), false);
});

void test('obsolete test-owner flags cannot enable the generic erasure scheduler', async () => {
  const env = {
    CF06_TEST_ENABLED: 'enabled',
    CF06_TEST_MODE: 'health-only',
    CF06_TEST_OWNER_UID: 'k_' + 'a'.repeat(43),
    CF06_TEST_EXPIRES_AT: '2099-01-01T00:00:00Z',
    get DB() { throw new Error('unexpected-app-D1-access'); },
    get RECOVERY_DB() { throw new Error('unexpected-recovery-D1-access'); },
  };
  assert.deepEqual(await worker.scheduled({}, env), { outcome: 'paused' });
  const invalidMode = Object.create(env);
  invalidMode.CF06_ERASURE_RUN_ENABLED = 'enabled';
  invalidMode.CF06_ERASURE_RUN_MODE = 'test-owner';
  assert.deepEqual(await worker.scheduled({}, invalidMode), { outcome: 'paused' });
});
