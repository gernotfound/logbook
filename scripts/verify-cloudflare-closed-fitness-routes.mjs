import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PUBLIC_D1_ROUTES } from '../cloudflare/public-d1-route-list.mjs';

const ORIGIN = 'https://thelogbook.me';
const METHODS = Object.freeze(['GET', 'HEAD']);
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * A live read-only witness that the public fitness ingress is still closed.
 * All probes are anonymous and non-mutating; this deliberately cannot prove
 * that POST or an authenticated session would be denied. Source-level tests
 * separately cover those paths. No route is enabled by this check.
 */
export async function verifyClosedFitnessIngress({ request = fetch, origin = ORIGIN } = {}) {
  assert.equal(origin, ORIGIN, 'fitness smoke is restricted to the reviewed production origin');
  assert.equal(new Set(PUBLIC_D1_ROUTES).size, PUBLIC_D1_ROUTES.length,
    'fitness route inventory must be unique');
  assert.ok(PUBLIC_D1_ROUTES.length > 0
    && PUBLIC_D1_ROUTES.every(path => /^\/v1\/[a-z0-9/-]+$/.test(path)),
  'fitness route inventory is not safe for anonymous probes');
  assert.equal(typeof request, 'function', 'fetch transport required');

  for (const path of PUBLIC_D1_ROUTES) {
    for (const method of METHODS) {
      // Only GET and HEAD with no cookies, body, CSRF, Authorization or
      // state-changing headers are permitted in a Production smoke.
      const probe = new Request(ORIGIN + path, {
        method, headers: { accept: 'application/json' },
        credentials: 'omit', cache: 'no-store', redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const response = await request(probe);
      assert.ok(response instanceof Response, 'invalid fitness smoke response');
      assert.equal(response.status, 404, 'fitness ingress is no longer closed');
      assert.equal(response.headers.has('location'), false,
        'fitness ingress must not redirect');
      assert.equal(response.headers.has('set-cookie'), false,
        'fitness ingress must not set cookies');
      assert.ok((response.headers.get('cache-control') ?? '').toLowerCase()
        .split(',').some(value => value.trim() === 'no-store'),
      'fitness ingress denial must not be cached');
      await response.body?.cancel();
    }
  }
  return { outcome: 'anonymous-get-head-closed-only',
    routes: PUBLIC_D1_ROUTES.length, methods: [...METHODS],
    operationalReadiness: 'not-attested' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    assert.equal(process.argv.length, 2, 'no target or arguments accepted');
    const result = await verifyClosedFitnessIngress();
    console.log(JSON.stringify(result));
  } catch {
    // Never print provider responses or request URLs into privileged CI logs.
    console.error('Public fitness ingress closure could not be proven: STOP; no fitness GO');
    process.exitCode = 1;
  }
}
