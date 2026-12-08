import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectRetiredDeploymentSources, retiredDeploymentFiles, validateRetiredDeploymentSources } from './retired-deployment-boundary.mjs';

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
  assert.notDeepEqual(validateRetiredDeploymentSources([], ['README.md']), [], 'even documentation must not recreate root api/');
});

void test('filesystem scanner detects nested legacy Function and restored manifest', () => {
  const root = mkdtempSync(join(tmpdir(), 'logbook-retired-provider-'));
  try {
    assert.deepEqual(inspectRetiredDeploymentSources(root), []);
    mkdirSync(join(root, 'api', 'nested'), { recursive: true });
    writeFileSync(join(root, 'api', 'nested', 'cron.mjs'), 'export default {}');
    assert.match(inspectRetiredDeploymentSources(root).join(' '), /root api\/ namespace/);
    writeFileSync(join(root, 'vercel.json'), '{}');
    const findings = inspectRetiredDeploymentSources(root);
    assert.ok(findings.some(issue => issue.includes('vercel.json')));
    assert.ok(findings.some(issue => issue.includes('api/')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('dangling symlinks never bypass retired deployment source detection', () => {
  for (const name of ['api', 'vercel.json']) {
    const root = mkdtempSync(join(tmpdir(), 'logbook-retired-symlink-'));
    try {
      symlinkSync('missing-target', join(root, name));
      assert.ok(inspectRetiredDeploymentSources(root).length > 0, name);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

void test('retired cron credentials are not offered in development templates', () => {
  const env = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  assert.doesNotMatch(env, /^CRON_SECRET\s*=/m);
  assert.match('CRON_SECRET = retired', /^CRON_SECRET\s*=/m);
});
