import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { listRetiredApiEntries } from './retired-provider-api-surface.mjs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import test from 'node:test';
import { validateRetiredProviderSource } from './check-m7-smoke-test.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const getSource = () => ({
  hasConfig: existsSync(join(root, 'vercel.json')),
  hasBuildPreparer: existsSync(join(root, 'scripts/prepare-vercel-backend-static.mjs')),
  hasGitSelector: existsSync(join(root, 'scripts/vercel-ignore-build.mjs')),
  apiFiles: listRetiredApiEntries(join(root, 'api')),
});

await test('retired Vercel project has no new backend, build or deployment source', () => {
  assert.deepEqual(validateRetiredProviderSource(getSource()), []);
});

await test('every independent Vercel source reintroduction is denied without provider credentials', () => {
  for (const candidate of [
    { hasConfig: true }, { hasBuildPreparer: true }, { hasGitSelector: true },
    { apiFiles: ['account-deletion.ts'] },
    { apiFiles: ['health-consent.mjs'] }, { apiFiles: ['account-deletion-cron.js'] },
    { apiFiles: ['nested/handler.ts'] }, { apiFiles: ['@symlink:route'] },
  ]) assert.notDeepEqual(validateRetiredProviderSource(candidate), [], JSON.stringify(candidate));
  assert.deepEqual(validateRetiredProviderSource({ apiFiles: ['.gitkeep'] }), []);
});

await test('nested API Function source is detected by the real directory enumerator', () => {
  const directory = mkdtempSync(join(tmpdir(), 'logbook-retired-api-'));
  try {
    mkdirSync(join(directory, 'nested'), { recursive: true });
    writeFileSync(join(directory, 'nested', 'handler.ts'), 'export default {}');
    const files = listRetiredApiEntries(directory);
    assert.deepEqual(files, ['nested/handler.ts']);
    assert.notDeepEqual(validateRetiredProviderSource({ apiFiles: files }), []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
