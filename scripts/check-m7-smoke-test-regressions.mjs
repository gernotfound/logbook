import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectRetiredDeploymentSources } from './retired-deployment-boundary.mjs';
import { test } from 'node:test';
import { smokeRetiredProviderAndCloudflareCandidate, validateMandatoryPwaLeaf } from './check-m7-smoke-test.mjs';

void test('private Cloudflare erasure candidate remains paused and legacy HTTP denied', async () => {
  await smokeRetiredProviderAndCloudflareCandidate();
});


void test('M7 PWA contract runs directly instead of through the retired deployment wrapper', () => {
  const valid = { 'test:pwa:m7': 'node scripts/check-m7-pwa-contract.mjs && npm run test:nested' };
  assert.deepEqual(validateMandatoryPwaLeaf(valid), []);
  for (const invalid of [
    {},
    { 'test:pwa:m7': 'node scripts/missing-pwa-wrapper.mjs && npm run test:nested' },
    { 'test:pwa:m7': 'npm run test:nested && node scripts/check-m7-pwa-contract.mjs' },
  ]) {
    assert.match(validateMandatoryPwaLeaf(invalid).join(' '), /mandatory M7 CI leaf/);
  }
});

void test('root api directory cannot be restored as a deployment entrypoint', t => {
  const root = mkdtempSync(join(tmpdir(), 'logbook-retired-api-entrypoints-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'api'));
  assert.ok(inspectRetiredDeploymentSources(root).some(issue => issue.includes('api/')));
});
