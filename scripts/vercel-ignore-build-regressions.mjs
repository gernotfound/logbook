import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { validateRetiredVercelConfig } from './check-m7-smoke-test.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const config = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
const apiFiles = existsSync(join(root, 'api')) ? readdirSync(join(root, 'api')) : [];

await test('Vercel Git selector stays retired while Function, cron and frontend builds remain disabled', () => {
  assert.equal(config.git?.deploymentEnabled, false);
  assert.equal(Object.hasOwn(config, 'ignoreCommand'), false);
  assert.equal(existsSync(join(root, 'scripts/vercel-ignore-build.mjs')), false);
  assert.deepEqual(validateRetiredVercelConfig(config, apiFiles), []);
  assert.equal(config.framework, null);
  assert.equal(config.buildCommand, 'node scripts/prepare-vercel-backend-static.mjs');
  assert.equal(config.outputDirectory, 'vercel-backend-static');
});

await test('Vercel no-deploy guard rejects independent regressions, including a restored ignoreCommand', () => {
  for (const candidate of [
    { ...config, git: { deploymentEnabled: true } },
    { ...config, ignoreCommand: 'node scripts/vercel-ignore-build.mjs' },
    { ...config, functions: { 'api/account-deletion.ts': {} } },
    { ...config, crons: [{ path: '/api/account-deletion-cron', schedule: '0 3 * * *' }] },
    { ...config, buildCommand: 'vite build' },
    { ...config, outputDirectory: 'dist' },
  ]) {
    assert.notDeepEqual(validateRetiredVercelConfig(candidate, []), []);
  }
  assert.notDeepEqual(validateRetiredVercelConfig(config, ['account-deletion.ts']), []);
});

await test('a manually invoked Vercel build prepares only an inert placeholder, never a PWA', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'logbook-retired-vercel-build-'));
  try {
    const script = join(root, 'scripts/prepare-vercel-backend-static.mjs');
    const result = spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    const files = readdirSync(join(cwd, 'vercel-backend-static'));
    assert.deepEqual(files, ['backend-only.txt']);
    const placeholder = readFileSync(join(cwd, 'vercel-backend-static/backend-only.txt'), 'utf8');
    assert.match(placeholder, /contains no Functions, cron or PWA assets/);
    assert.equal(existsSync(join(cwd, 'dist/index.html')), false);
    assert.equal(existsSync(join(cwd, 'api')), false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
