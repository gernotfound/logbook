import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { validateRetiredVercelConfig, smokeRetiredVercelAndCloudflareCandidate } from './check-m7-smoke-test.mjs';

const valid = {
  git: { deploymentEnabled: false }, crons: [], functions: {},
  buildCommand: 'node scripts/prepare-vercel-backend-static.mjs',
  outputDirectory: 'vercel-backend-static',
};

void test('retired Vercel and private Cloudflare candidate smoke succeeds without provider access', async () => {
  await smokeRetiredVercelAndCloudflareCandidate();
});

void test('native API, cron or Git auto-deploy reintroduction fails the retired-backend contract', () => {
  for (const candidate of [
    [{ ...valid, git: { deploymentEnabled: true } }, []],
    [{ ...valid, crons: [{ path: '/api/account-deletion-cron', schedule: '0 3 * * *' }] }, []],
    [{ ...valid, functions: { 'api/account-deletion.ts': { maxDuration: 300 } } }, []],
    [valid, ['account-deletion.ts']],
    [{ ...valid, ignoreCommand: 'node scripts/vercel-ignore-build.mjs' }, []],
    [{ ...valid, buildCommand: 'vite build' }, []],
    [{ ...valid, outputDirectory: 'dist' }, []],
  ]) assert.notDeepEqual(validateRetiredVercelConfig(candidate[0], candidate[1]), []);
});

void test('a disabled empty Vercel project remains acceptable while remote retirement awaits separate consent', () => {
  assert.deepEqual(validateRetiredVercelConfig(valid, []), []);
});
