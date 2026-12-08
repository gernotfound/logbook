import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { validateRetiredProviderSource, smokeRetiredProviderAndCloudflareCandidate } from './check-m7-smoke-test.mjs';

void test('deleted Vercel source and private Cloudflare candidate smoke pass without provider access', async () => {
  await smokeRetiredProviderAndCloudflareCandidate();
});
void test('each independently restored Vercel source fails the retirement contract', () => {
  const originals = [
    { hasConfig: true }, { hasBuildPreparer: true },
    { hasGitSelector: true },
    { apiFiles: ['account-deletion.ts'] }, { apiFiles: ['health-consent.ts'] },
    { apiFiles: ['account-deletion-cron.js'] },
    { apiFiles: ['nested/handler.ts'] },
    { apiFiles: ['@symlink:handlers'] },
  ];
  for (const candidate of originals) {
    assert.notDeepEqual(validateRetiredProviderSource(candidate), [], JSON.stringify(candidate));
  }
  assert.deepEqual(validateRetiredProviderSource({ apiFiles: ['README.md', '.gitkeep'] }), []);
});
