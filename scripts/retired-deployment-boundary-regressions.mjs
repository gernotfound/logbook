import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectRetiredDeploymentSources } from './retired-deployment-boundary.mjs';

void test('filesystem scanner detects a restored root api namespace', () => {
  const root = mkdtempSync(join(tmpdir(), 'logbook-retired-provider-'));
  try {
    assert.deepEqual(inspectRetiredDeploymentSources(root), []);
    mkdirSync(join(root, 'api', 'nested'), { recursive: true });
    writeFileSync(join(root, 'api', 'nested', 'cron.mjs'), 'export default {}');
    assert.match(inspectRetiredDeploymentSources(root).join(' '), /root api\/ namespace/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('dangling symlinks never bypass retired deployment source detection', () => {
  for (const name of ['api']) {
    const root = mkdtempSync(join(tmpdir(), 'logbook-retired-symlink-'));
    try {
      symlinkSync('missing-target', join(root, name));
      assert.ok(inspectRetiredDeploymentSources(root).length > 0, name);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

void test('retired Firebase deployment files cannot reappear at the repository root', () => {
  const root = mkdtempSync(join(tmpdir(), 'logbook-retired-firebase-'));
  try {
    writeFileSync(join(root, '.firebaserc'), '{"projects":{"default":"retired"}}\n');
    assert.match(inspectRetiredDeploymentSources(root).join(' '), /retired Firebase deployment file/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('retired cron credentials are not offered in development templates', () => {
  const env = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  assert.doesNotMatch(env, /^CRON_SECRET\s*=/m);
  assert.match('CRON_SECRET = retired', /^CRON_SECRET\s*=/m);
});
