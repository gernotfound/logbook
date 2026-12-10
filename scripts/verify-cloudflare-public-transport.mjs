import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const HTTP_URL = 'http://thelogbook.me/about?probe=transport';
const HTTPS_URL = 'https://thelogbook.me/about?probe=transport';
const TIMEOUT_MS = 10_000;

async function observe(request, url, check) {
  const response = await request(new Request(url, {
    method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }));
  assert.ok(response instanceof Response, 'invalid transport smoke response');
  try {
    check(response);
  } finally {
    await response.body?.cancel();
  }
}

export async function verifyPublicTransport({ request = fetch } = {}) {
  // The HTTP probe is deliberately unauthenticated and never follows a redirect
  // to an unexpected destination. Check a non-root path and query together.
  await observe(request, HTTP_URL, response => {
    assert.ok([301, 308].includes(response.status), 'HTTP must redirect permanently to HTTPS');
    assert.equal(response.headers.get('location'), HTTPS_URL, 'HTTP redirect must preserve the exact HTTPS path and query');
  });
  await observe(request, HTTPS_URL, response => {
    assert.equal(response.status, 200, 'HTTPS probe must succeed directly');
    assert.equal(response.headers.has('location'), false, 'HTTPS probe must not redirect');
    // Match the approved zone policy, not merely the presence of an HSTS header.
    assert.match(response.headers.get('strict-transport-security') ?? '',
      /^\s*max-age\s*=\s*2592000\s*;?\s*$/i,
      'HTTPS must serve the approved 30-day HSTS policy without subdomains or preload');
  });
  return { outcome: 'http-https-hsts-verified' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    assert.equal(process.argv.length, 2, 'no target or arguments accepted');
    console.log(JSON.stringify(await verifyPublicTransport()));
  } catch {
    console.error('Public HTTP redirect or HTTPS/HSTS policy could not be proven; check the provider without automatic changes');
    process.exitCode = 1;
  }
}
