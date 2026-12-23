import assert from 'node:assert/strict';
import publicFitnessCutover from '../config/public-fitness-cutover.json' with { type: 'json' };
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PUBLIC_D1_ROUTES, RETIRED_ACCOUNT_SYNC_ROUTES } from '../cloudflare/public-d1-route-list.mjs';

const ORIGIN = 'https://thelogbook.me';
const METHODS = Object.freeze(['GET', 'HEAD']);
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * A live read-only witness of the exact source-selected ingress mode.
 * Anonymous GET/HEAD must be denied (closed: 404; fitness POST-only: 405).
 * When the edge bot check is on, it answers instead of the Worker: that is a
 * denial too, but it leaves the ingress mode unobserved and is counted apart.
 * It does not attest POST authorization, consent, data or operational readiness.
 */
export async function verifyFitnessIngress({ request = fetch, origin = ORIGIN,
  fitnessEnabled = publicFitnessCutover.mode === 'fitness' } = {}) {
  assert.ok(typeof fitnessEnabled === 'boolean', 'invalid public fitness release mode');
  assert.equal(origin, ORIGIN, 'fitness smoke is restricted to the reviewed production origin');
  const routes = [...PUBLIC_D1_ROUTES, ...RETIRED_ACCOUNT_SYNC_ROUTES];
  assert.equal(new Set(routes).size, routes.length, 'fitness route inventory must be unique');
  assert.ok(routes.length > 0 && routes.every(path => /^\/v1\/[a-z0-9/-]+$/.test(path)),
  'fitness route inventory is not safe for anonymous probes');
  assert.equal(typeof request, 'function', 'fetch transport required');

  let challenged = 0;
  for (const path of routes) {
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
      if (response.status === 403 && response.headers.get('cf-mitigated') === 'challenge') {
        challenged += 1;
        await response.body?.cancel();
        continue;
      }
      assert.equal(response.status, fitnessEnabled && PUBLIC_D1_ROUTES.includes(path) ? 405 : 404, 'unexpected fitness ingress mode or method response');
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
  return { outcome: fitnessEnabled ? 'anonymous-get-head-method-denied' : 'anonymous-get-head-closed-only',
    routes: routes.length, methods: [...METHODS], challenged,
    operationalReadiness: 'not-attested' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    assert.equal(process.argv.length, 2, 'no target or arguments accepted');
    const result = await verifyFitnessIngress();
    console.log(JSON.stringify(result));
  } catch {
    // Never print provider responses or request URLs into privileged CI logs.
    console.error('Public fitness ingress mode could not be proven: STOP; no fitness GO');
    process.exitCode = 1;
  }
}
