import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyNoZoneWorkerRoutes } from './verify-cloudflare-zone-routes.mjs';

const DB_ID = '9aa51833-8adc-495f-bdfc-93b5542e8023';
const RECOVERY_DB_ID = '19dad53f-0dda-4503-b161-758ac8cb7b21';
const GATE_NAME = 'thelogbook-cf03-auth-gate-isolated';
const DATA_WORKER_NAME = 'thelogbook-api-isolated';
const LEGAL_BINDINGS = [
  ['API_ORIGIN', 'https://thelogbook.me'],
  ['CONSENT_PRIVACY_VERSION', '1.3.9'],
  ['CONSENT_TERMS_VERSION', '1.2.5'],
];

// The deploy token is scoped to Workers only. D1 schema and jurisdiction
// require an independently authorized provider readback, not a broader
// deployment credential with permission to execute remote SQL.
export async function verifyPrivateWorkerBindings({ account, bearer, request = fetch }) {
  assert.match(account ?? '', /^[a-f0-9]{32}$/, 'invalid Cloudflare account id');
  assert.ok(typeof bearer === 'string' && bearer.length > 0, 'missing Cloudflare token');

  async function read(path) {
    const response = await request('https://api.cloudflare.com/client/v4/accounts/' +
      account + path, { method: 'GET', headers: { Authorization: 'Bearer ' + bearer } });
    assert.ok(response.ok, 'Cloudflare Workers readback HTTP ' + response.status);
    const body = await response.json();
    assert.ok(body.success, 'Cloudflare Workers readback failed');
    return body.result;
  }

  // The account-wide domain list is needed: workers.dev=false does not
  // prevent someone from manually attaching a custom domain to a Worker.
  const domains = await read('/workers/domains');
  assert.ok(Array.isArray(domains), 'Cloudflare Worker domains inventory missing');
  assert.ok(domains.every(domain => typeof domain?.service === 'string'),
    'Cloudflare Worker domains inventory malformed');
  await verifyNoZoneWorkerRoutes({ domains, bearer, request });

  for (const name of [GATE_NAME, DATA_WORKER_NAME]) {
    assert.ok(!domains.some(domain => domain.service === name), name + ': public custom domain attached');
    const settings = await read('/workers/scripts/' + name + '/settings');
    const bindings = settings?.bindings;
    assert.ok(Array.isArray(bindings), name + ': Worker bindings inventory missing');
    if (name === DATA_WORKER_NAME) {
      // Only secret metadata is read; a Wrangler redeploy must not silently
      // remove the independently provisioned KEK or turn it into plaintext.
      const kek = bindings.filter(binding => binding.name === 'CLOUD_ACCOUNT_KEK_V1');
      assert.equal(kek.length, 1, 'private API KEK binding missing or duplicated');
      assert.equal(kek[0].type, 'secret_text', 'private API KEK must remain a secret');
    }
    const expectedNames = [
      ...LEGAL_BINDINGS.map(([key]) => key), 'DB',
      ...(name === DATA_WORKER_NAME ? ['AUTH_GATE', 'CLOUD_ACCOUNT_KEK_V1', 'RECOVERY_DB'] : ['API_RATE_LIMITER']),
    ].sort();
    assert.deepEqual(bindings.map(binding => binding.name).sort(), expectedNames,
      name + ': missing, duplicated or unapproved binding');
    for (const [key, value] of LEGAL_BINDINGS) {
      const binding = bindings.find(item => item.name === key);
      assert.ok(binding.type === 'plain_text' && binding.text === value,
        name + ': origin or legal version mismatch');
    }
    assert.ok(bindings.some(binding => binding.name === 'DB' &&
      binding.type === 'd1' && binding.id === DB_ID &&
      (!binding.database_id || binding.database_id === DB_ID)),
      name + ': D1 UUID binding absent or incorrect');
    if (name === DATA_WORKER_NAME) {
      const recovery = bindings.filter(binding => binding.name === 'RECOVERY_DB');
      assert.equal(recovery.length, 1, 'private API must bind exactly one independent recovery D1');
      assert.ok(recovery[0].type === 'd1' && recovery[0].id === RECOVERY_DB_ID
        && (!recovery[0].database_id || recovery[0].database_id === RECOVERY_DB_ID)
        && recovery[0].id !== DB_ID,
      'private API independent erasure D1 binding absent or incorrect');
      assert.ok(bindings.some(binding => binding.name === 'AUTH_GATE' &&
        binding.type === 'service' && binding.service === GATE_NAME),
        'private API authorization binding absent');
    } else {
      assert.ok(bindings.some(binding => binding.name === 'API_RATE_LIMITER' &&
        (binding.type === 'ratelimit' || binding.type === 'rate_limit') &&
        binding.namespace_id === '31003'),
        'Auth Gate limiter absent or incorrect');
    }
    const subdomain = await read('/workers/scripts/' + name + '/subdomain');
    assert.equal(subdomain.enabled, false, name + ': workers.dev exposed');
    assert.equal(subdomain.previews_enabled, false, name + ': preview exposed');
    const schedule = await read('/workers/scripts/' + name + '/schedules');
    assert.deepEqual(schedule?.schedules, [], name + ': unexpected scheduled trigger');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await verifyPrivateWorkerBindings({
    account: process.env.CLOUDFLARE_ACCOUNT_ID,
    bearer: process.env['CLOUDFLARE_API_TOKEN'],
  });
  console.log('Cloudflare provider verified private API/Auth Gate bindings, no custom domains, Workers Routes, schedules or public URLs');
}
