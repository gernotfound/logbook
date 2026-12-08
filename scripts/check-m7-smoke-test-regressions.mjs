import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectRetiredDeploymentSources } from './retired-deployment-boundary.mjs';
import { test } from 'node:test';
import { smokeRetiredProviderAndCloudflareCandidate, validateMandatoryPwaLeaf } from './check-m7-smoke-test.mjs';

void test('private Cloudflare erasure candidate remains paused and legacy HTTP denied', async () => {
  await smokeRetiredProviderAndCloudflareCandidate();
});


void test('M7 PWA contract runs directly instead of through the retired deployment wrapper', () => {
  const valid = { 'test:pwa:m7': 'node scripts/check-m7-pwa-contract.mjs && npm run test:cf00' };
  assert.deepEqual(validateMandatoryPwaLeaf(valid), []);
  for (const invalid of [
    {},
    { 'test:pwa:m7': 'node scripts/check-m7-native-vercel.mjs && npm run test:cf00' },
    { 'test:pwa:m7': 'npm run test:cf00 && node scripts/check-m7-pwa-contract.mjs' },
  ]) {
    assert.match(validateMandatoryPwaLeaf(invalid).join(' '), /mandatory M7 CI leaf/);
  }
});

void test('removed Vercel verification entrypoints cannot be restored as tracked source', t => {
  const root = mkdtempSync(join(tmpdir(), 'logbook-retired-vercel-entrypoints-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  for (const name of ['check-m7-native-vercel.mjs', 'vercel-ignore-build-regressions.mjs']) {
    writeFileSync(join(root, 'scripts', name), 'export {};\n');
    assert.ok(inspectRetiredDeploymentSources(root).some(issue => issue.includes(name)), name);
  }
});
