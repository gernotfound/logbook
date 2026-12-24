import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyNoZoneWorkerRoutes } from './verify-cloudflare-zone-routes.mjs';
import { expectedIdentityRecoveryBindings, readActiveIdentityBindings, verifyIdentityRecoveryBindings }
  from './verify-cloudflare-identity-recovery.mjs';

const DB_ID = '347ead53-e44d-4507-8c8f-94d1d3bf1fd5';
const RECOVERY_DB_ID = 'b06447f8-47f2-476e-9772-332af43f1c29';
const PRIOR_DB_ID = '9aa51833-8adc-495f-bdfc-93b5542e8023';
const PRIOR_RECOVERY_DB_ID = '19dad53f-0dda-4503-b161-758ac8cb7b21';
// A two-Worker rollout can stop after Auth Gate moves. The cutover-only
// preflight admits either complete known pair; the final readback admits
// only the newly bootstrapped pair and never a cross-database combination.
const GATE_NAME = 'thelogbook-cf03-auth-gate-isolated';
const DATA_WORKER_NAME = 'thelogbook-api-isolated';
const LEGAL_BINDINGS = [
  ['API_ORIGIN', 'https://thelogbook.me'],
  ['CONSENT_PRIVACY_VERSION', '2.4.0'],
  ['CONSENT_TERMS_VERSION', '2.4.0'],
];
// The pre-deploy gate may also observe AuthGate without RECOVERY_DB while
// the inert binding rollout is pending. Strict readback requires both D1s.
// Read-only preflight may observe the last deployed legal revision. After the
// two private Workers are deployed, the strict readback must see only current.
// Every legal version bump must move the deployed pair here, or the release stops.
const PRIOR_LEGAL_BINDINGS = [
  ['API_ORIGIN', 'https://thelogbook.me'],
  ['CONSENT_PRIVACY_VERSION', '2.4.0'],
  ['CONSENT_TERMS_VERSION', '2.2.0'],
];

// The deploy token is scoped to Workers only. D1 schema and jurisdiction
// require an independently authorized provider readback, not a broader
// deployment credential with permission to execute remote SQL.
export async function verifyPrivateWorkerBindings({ account, bearer, request = fetch,
  allowPriorPair = false, allowPriorLegal = allowPriorPair, identityRecovery = undefined,
  publicFitnessAdmission = false }) {
  assert.ok(typeof publicFitnessAdmission === 'boolean'
    && (!publicFitnessAdmission || identityRecovery?.phase === 'armed'),
    'public fitness admission requires armed Recovery');
  assert.ok(identityRecovery === undefined || !allowPriorPair,
    'identity Recovery phase requires strict current bindings');
  const recoveryExpectation = expectedIdentityRecoveryBindings(identityRecovery, 'auth-gate');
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
    const workerRead = path => read('/workers/scripts/' + name + path);
    const bindings = (name === GATE_NAME && identityRecovery !== undefined) || publicFitnessAdmission
      ? await readActiveIdentityBindings(workerRead)
      : (await workerRead('/settings'))?.bindings;
    assert.ok(Array.isArray(bindings), name + ': Worker bindings inventory missing');
    if (name === DATA_WORKER_NAME) {
      // Only secret metadata is read; a Wrangler redeploy must not silently
      // remove the independently provisioned KEK or turn it into plaintext.
      const kek = bindings.filter(binding => binding.name === 'CLOUD_ACCOUNT_KEK_V1');
      assert.equal(kek.length, 1, 'private API KEK binding missing or duplicated');
      assert.equal(kek[0].type, 'secret_text', 'private API KEK must remain a secret');
    }
    const hasRecovery = bindings.some(binding => binding.name === 'RECOVERY_DB');
    // Inactivity decisions may be armed only when the API can record real
    // foreground activity. The AuthGate does not own this writer.
    const admissionBindings = publicFitnessAdmission ? [
      ['CF07_PUBLIC_FITNESS_ACCESS', 'enabled'],
      ...(name === DATA_WORKER_NAME ? [['CF06_FOREGROUND_ACTIVITY_ENABLED', 'enabled']] : []),
    ] : [];
    const expectedNames = [
      ...LEGAL_BINDINGS.map(([key]) => key), 'DB',
      ...admissionBindings.map(([key]) => key),
      ...(name === DATA_WORKER_NAME ? ['AUTH_GATE', 'CLOUD_ACCOUNT_KEK_V1', 'RECOVERY_DB']
        : ['API_RATE_LIMITER', ...(hasRecovery || !allowPriorPair ? ['RECOVERY_DB'] : []),
          ...recoveryExpectation.map(([key]) => key)]),
    ].sort();
    assert.deepEqual(bindings.map(binding => binding.name).sort(), expectedNames,
      name + ': missing, duplicated or unapproved binding');
    verifyIdentityRecoveryBindings(bindings, admissionBindings, name);
    const legalSets = allowPriorLegal ? [LEGAL_BINDINGS, PRIOR_LEGAL_BINDINGS] : [LEGAL_BINDINGS];
    assert.ok(legalSets.some(legal => legal.every(([key, value]) => {
      const binding = bindings.find(item => item.name === key);
      return binding?.type === 'plain_text' && binding.text === value;
    })), name + ': origin or legal version mismatch');
    const appBinding = bindings.find(binding => binding.name === 'DB');
    const eligibleAppIds = allowPriorPair ? [DB_ID, PRIOR_DB_ID] : [DB_ID];
    assert.ok(appBinding?.type === 'd1' && eligibleAppIds.includes(appBinding.id)
      && (!appBinding.database_id || appBinding.database_id === appBinding.id),
      name + ': D1 UUID binding absent or incorrect');
    if (name === DATA_WORKER_NAME) {
      const recovery = bindings.filter(binding => binding.name === 'RECOVERY_DB');
      assert.equal(recovery.length, 1, 'private API must bind exactly one independent recovery D1');
      const expectedRecoveryId = appBinding.id === PRIOR_DB_ID
        ? PRIOR_RECOVERY_DB_ID : RECOVERY_DB_ID;
      assert.ok(recovery[0].type === 'd1' && recovery[0].id === expectedRecoveryId
        && (!recovery[0].database_id || recovery[0].database_id === expectedRecoveryId)
        && recovery[0].id !== appBinding.id,
      'private API independent erasure D1 binding absent or incorrect');
      assert.ok(bindings.some(binding => binding.name === 'AUTH_GATE' &&
        binding.type === 'service' && binding.service === GATE_NAME),
        'private API authorization binding absent');
    } else {
      verifyIdentityRecoveryBindings(bindings, recoveryExpectation, name);
      if (hasRecovery) {
        const recovery = bindings.find(binding => binding.name === 'RECOVERY_DB');
        const expectedRecoveryId = appBinding.id === PRIOR_DB_ID
          ? PRIOR_RECOVERY_DB_ID : RECOVERY_DB_ID;
        assert.ok(recovery?.type === 'd1' && recovery.id === expectedRecoveryId
          && (!recovery.database_id || recovery.database_id === recovery.id)
          && recovery.id !== appBinding.id,
        'Auth Gate independent Recovery D1 binding absent or incorrect');
      }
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
    allowPriorPair: process.argv.includes('--allow-prior-pair'),
  });
  console.log('Cloudflare provider verified private API/Auth Gate bindings, no custom domains, Workers Routes, schedules or public URLs');
}
