import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { retiredDeploymentFiles, validateRetiredDeploymentSources } from './retired-deployment-boundary.mjs';
import { smokeRetiredProviderAndCloudflareCandidate } from './check-m7-smoke-test.mjs';

void test('private Cloudflare erasure candidate remains paused and legacy HTTP denied', async () => {
  await smokeRetiredProviderAndCloudflareCandidate();
});

void test('every retired deployment file is rejected independently', () => {
  for (const path of retiredDeploymentFiles) {
    assert.notDeepEqual(validateRetiredDeploymentSources([path], []), [], path);
  }
  assert.deepEqual(validateRetiredDeploymentSources([], []), []);
});

void test('native API Functions remain forbidden even in nested api directories', () => {
  for (const path of ['account-deletion.ts', 'health-consent.mjs', 'nested/erasure.tsx', 'nested/cron.js']) {
    assert.notDeepEqual(validateRetiredDeploymentSources([], [path]), [], path);
  }
  assert.deepEqual(validateRetiredDeploymentSources([], ['README.md']), []);
});
