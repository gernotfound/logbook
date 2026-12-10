import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyNoZoneWorkerRoutes } from './verify-cloudflare-zone-routes.mjs';
import { expectedIdentityRecoveryBindings, readActiveIdentityBindings, verifyIdentityRecoveryBindings }
  from './verify-cloudflare-identity-recovery.mjs';

import { ERASURE_KEY_SECRETS, KINDE_ERASURE_FLAGS } from './verify-cloudflare-erasure-provider.mjs';

const WORKER = 'thelogbook-cf03-kinde-http-isolated';
const GATE = 'thelogbook-cf03-auth-gate-isolated';
const DB_ID = '347ead53-e44d-4507-8c8f-94d1d3bf1fd5';
const PRIOR_DB_ID = '9aa51833-8adc-495f-bdfc-93b5542e8023';
const RECOVERY_DB_ID = 'b06447f8-47f2-476e-9772-332af43f1c29';
const PRIOR_RECOVERY_DB_ID = '19dad53f-0dda-4503-b161-758ac8cb7b21';
// A pre-deploy readback can see the previous app D1 and an auth Worker
// without the inert Recovery binding. Final readback requires both D1s
// on the current UUIDs; the opt-in flag remains absent from the manifest.
const CORE_BINDINGS = ['APP_ORIGIN', 'AUTH_GATE', 'AUTH_RATE_LIMITER', 'DB'];
const OAUTH_SECRETS = [
  'KINDE_ISSUER', 'KINDE_CLIENT_ID', 'KINDE_CLIENT_SECRET',
  'KINDE_API_AUDIENCE', 'KINDE_ID_TOKEN_AUDIENCE',
];

export async function verifyPrivateKindeWorker({ account, bearer, request = fetch,
  requireConfiguredOAuth = false, allowPriorDb = false, identityRecovery = undefined,
  publicFitnessAdmission = false }) {
  assert.ok(typeof publicFitnessAdmission === 'boolean'
    && (!publicFitnessAdmission || (identityRecovery?.phase === 'armed' && requireConfiguredOAuth)),
  'public fitness requires armed Kinde lifecycle');
  assert.ok(identityRecovery === undefined || !allowPriorDb,
    'identity Recovery phase requires strict current bindings');
  const recoveryExpectation = expectedIdentityRecoveryBindings(identityRecovery, 'kinde');
  assert.match(account ?? '', /^[a-f0-9]{32}$/, 'invalid Cloudflare account id');
  assert.ok(typeof bearer === 'string' && bearer.length > 0, 'missing Cloudflare token');
  const accountBase = 'https://api.cloudflare.com/client/v4/accounts/' + account;
  const base = accountBase + '/workers/scripts/' + WORKER;

  async function read(path, accountWide = false) {
    const response = await request((accountWide ? accountBase : base) + path, {
      method: 'GET', headers: { Authorization: 'Bearer ' + bearer },
    });
    assert.ok(response.ok, 'Kinde private Worker readback HTTP ' + response.status);
    const body = await response.json();
    assert.ok(body?.success && body.result, 'Kinde private Worker readback failed');
    return body.result;
  }

  const [bindings, subdomain, schedule, domains] = await Promise.all([
    identityRecovery === undefined ? read('/settings').then(settings => settings?.bindings)
      : readActiveIdentityBindings(read),
    read('/subdomain'), read('/schedules'), read('/workers/domains', true),
  ]);
  assert.deepEqual(schedule?.schedules, [], 'Kinde private Worker unexpected scheduled trigger');
  assert.ok(Array.isArray(domains) && domains.every(domain => typeof domain?.service === 'string'),
    'Kinde private Worker domain inventory unavailable');
  await verifyNoZoneWorkerRoutes({ domains, bearer, request });
  assert.ok(!domains.some(domain => domain.service === WORKER),
    'Kinde private Worker public custom domain attached');
  assert.ok(Array.isArray(bindings), 'Kinde private Worker settings missing');
  const secrets = bindings.filter(binding => OAUTH_SECRETS.includes(binding.name) && binding.type === 'secret_text');
  // Never accept an incomplete OAuth configuration or an unexpected secret.
  // Before provisioning, the isolated Worker intentionally has no credentials.
  assert.ok(secrets.length === 0 || secrets.length === OAUTH_SECRETS.length,
    'Kinde private Worker has an incomplete OAuth secret configuration');
  const hasRecovery = bindings.some(binding => binding.name === 'RECOVERY_DB');
  const expected = [...CORE_BINDINGS, ...(hasRecovery || !allowPriorDb ? ['RECOVERY_DB'] : []),
    ...(secrets.length ? OAUTH_SECRETS : []), ...recoveryExpectation.map(([name]) => name),
    ...(publicFitnessAdmission ? [...ERASURE_KEY_SECRETS, ...KINDE_ERASURE_FLAGS.map(([name]) => name)] : [])].sort();
  assert.deepEqual(bindings.map(binding => binding.name).sort(), expected,
    'Kinde private Worker has a missing or unapproved binding');
  verifyIdentityRecoveryBindings(bindings, recoveryExpectation, WORKER);
  if (publicFitnessAdmission) {
    verifyIdentityRecoveryBindings(bindings, KINDE_ERASURE_FLAGS, WORKER);
    for (const name of ERASURE_KEY_SECRETS) {
      assert.equal(bindings.find(binding => binding.name === name)?.type, 'secret_text',
        'Kinde erasure key must be stored as a Worker secret');
    }
  }
  for (const name of OAUTH_SECRETS) {
    if (secrets.length) {
      assert.equal(secrets.find(binding => binding.name === name)?.type, 'secret_text',
        'Kinde OAuth credential must be stored only as a Worker secret');
    }
  }
  if (requireConfiguredOAuth) {
    assert.equal(secrets.length, OAUTH_SECRETS.length,
      'Kinde OAuth not provisioned: refusing to expose browser route');
  }
  const binding = name => bindings.find(item => item.name === name);
  assert.ok(binding('DB')?.type === 'd1'
    && (binding('DB').id === DB_ID || (allowPriorDb && binding('DB').id === PRIOR_DB_ID))
    && (!binding('DB').database_id || binding('DB').database_id === binding('DB').id),
  'Kinde private Worker D1 UUID does not match isolated schema');
  if (hasRecovery) {
    const recovery = binding('RECOVERY_DB');
    const expectedRecoveryId = binding('DB').id === PRIOR_DB_ID
      ? PRIOR_RECOVERY_DB_ID : RECOVERY_DB_ID;
    assert.ok(recovery?.type === 'd1' && recovery.id === expectedRecoveryId
      && (!recovery.database_id || recovery.database_id === recovery.id)
      && recovery.id !== binding('DB').id,
    'Kinde independent Recovery D1 UUID mismatch');
  }
  assert.ok(binding('AUTH_GATE')?.type === 'service'
    && binding('AUTH_GATE').service === GATE,
  'Kinde private Worker Auth Gate service is missing');
  assert.ok(['ratelimit', 'rate_limit'].includes(binding('AUTH_RATE_LIMITER')?.type)
    && binding('AUTH_RATE_LIMITER').namespace_id === '31004',
  'Kinde private Worker OAuth limiter does not match the approved namespace');
  assert.ok(binding('APP_ORIGIN')?.type === 'plain_text'
    && binding('APP_ORIGIN').text === 'https://thelogbook.me',
  'Kinde private Worker origin is incorrect');
  assert.equal(subdomain?.enabled, false, 'Kinde private Worker workers.dev exposed');
  assert.equal(subdomain?.previews_enabled, false, 'Kinde private Worker preview exposed');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await verifyPrivateKindeWorker({
    account: process.env.CLOUDFLARE_ACCOUNT_ID,
    bearer: process.env.CLOUDFLARE_API_TOKEN,
    requireConfiguredOAuth: process.argv.includes('--require-configured-oauth'),
    allowPriorDb: process.argv.includes('--allow-prior-db'),
  });
  console.log('Kinde HTTP Worker verified: private bindings, no Workers Routes, domains, schedules, workers.dev or preview');
}
