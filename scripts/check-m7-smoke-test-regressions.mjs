import { test } from 'node:test';
import { smokeRetiredProviderAndCloudflareCandidate } from './check-m7-smoke-test.mjs';

void test('private Cloudflare erasure candidate remains paused and legacy HTTP denied', async () => {
  await smokeRetiredProviderAndCloudflareCandidate();
});

