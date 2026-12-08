import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectRetiredDeploymentSources, retiredDeploymentFiles, validateRetiredDeploymentSources } from './retired-deployment-boundary.mjs';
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

void test('filesystem scanner detects nested legacy Function and restored manifest', () => {
  const root = mkdtempSync(join(tmpdir(), 'logbook-retired-provider-'));
  try {
    assert.deepEqual(inspectRetiredDeploymentSources(root), []);
    mkdirSync(join(root, 'api', 'nested'), { recursive: true });
    writeFileSync(join(root, 'api', 'nested', 'cron.mjs'), 'export default {}');
    assert.match(inspectRetiredDeploymentSources(root).join(' '), /api\/ Functions/);
    writeFileSync(join(root, 'vercel.json'), '{}');
    const findings = inspectRetiredDeploymentSources(root);
    assert.ok(findings.some(issue => issue.includes('vercel.json')));
    assert.ok(findings.some(issue => issue.includes('api/')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
