import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import test from 'node:test';
import { validateRetiredProviderSource } from './check-m7-smoke-test.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const getSource = () => ({
  hasConfig: existsSync(join(root, 'vercel.json')),
  hasBuildPreparer: existsSync(join(root, 'scripts/prepare-vercel-backend-static.mjs')),
  hasGitSelector: existsSync(join(root, 'scripts/vercel-ignore-build.mjs')),
  hasLegacyRegression: existsSync(join(root, 'scripts/vercel-ignore-build-regressions.mjs')),
  apiFiles: existsSync(join(root, 'api')) ? readdirSync(join(root, 'api')) : [],
});

await test('retired Vercel project has no new backend, build or deployment source', () => {
  assert.deepEqual(validateRetiredProviderSource(getSource()), []);
});

await test('every independent Vercel source reintroduction is denied without provider credentials', () => {
  for (const candidate of [
    { hasConfig: true }, { hasBuildPreparer: true }, { hasGitSelector: true },
    { hasLegacyRegression: true }, { apiFiles: ['account-deletion.ts'] },
    { apiFiles: ['health-consent.mjs'] }, { apiFiles: ['account-deletion-cron.js'] },
  ]) assert.notDeepEqual(validateRetiredProviderSource(candidate), [], JSON.stringify(candidate));
  assert.deepEqual(validateRetiredProviderSource({ apiFiles: ['.gitkeep'] }), []);
});
