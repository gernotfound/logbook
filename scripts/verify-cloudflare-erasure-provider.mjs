import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyNoZoneWorkerRoutes } from './verify-cloudflare-zone-routes.mjs';
import { readActiveIdentityBindings, verifyIdentityRecoveryBindings } from './verify-cloudflare-identity-recovery.mjs';
import { PRODUCTION_LIFECYCLE_SCHEDULES } from '../cloudflare/jobs/production-lifecycle-schedule.mjs';

export const ERASURE_WORKER = 'thelogbook-cf06-health-erasure-isolated';
const APP_DB = '347ead53-e44d-4507-8c8f-94d1d3bf1fd5';
const RECOVERY_DB = 'b06447f8-47f2-476e-9772-332af43f1c29';
export const ERASURE_KEY_SECRETS = Object.freeze(['KINDE_ERASURE_KEY_ID', 'KINDE_ERASURE_KEY_B64']);
export const KINDE_ERASURE_FLAGS = Object.freeze([
  'CF06_DELETION_ENROLLMENT_ENABLED', 'CF06_MANUAL_DELETION_ENABLED', 'CF06_KINDE_WEBHOOK_ENABLED',
].map(name => Object.freeze([name, 'enabled'])));
// Only fixed categories and numeric response codes may reach release logs.
class ErasureProviderReadbackError extends Error {
  constructor(stage, reason, status, codes = []) {
    super('erasure Worker readback failed');
    const numeric = value => Number.isSafeInteger(value) && value >= 0 && value <= 999999;
    this.diagnostic = [stage, reason, ...(numeric(status) ? ['HTTP ' + status] : []),
      ...codes.filter(numeric).map(code => 'code ' + code)].join(' / ');
  }
}

export function erasureProviderReadbackDiagnostic(error) {
  return error instanceof ErasureProviderReadbackError ? error.diagnostic : undefined;
}

// Off unless the operator deliberately sets it; gates only NEW operator orders.
const OPERATOR_SWITCH = 'CF06_OPERATOR_ERASURE_ENABLED';
const RUNNER_SECRETS = ['KINDE_ISSUER', 'KINDE_MANAGEMENT_CLIENT_ID', 'KINDE_MANAGEMENT_CLIENT_SECRET',
  ...ERASURE_KEY_SECRETS];

export function expectedErasureRunnerFlags(generation) {
  assert.ok(typeof generation === 'string' && /^[1-9][0-9]{0,14}$/.test(generation)
    && String(Number(generation)) === generation && Number(generation) >= 2,
  'invalid erasure runner Recovery generation');
  return [
    ['CF06_RECOVERY_GENERATION', generation],
    ['CF06_ERASURE_RUN_ENABLED', 'enabled'],
    ['CF06_ERASURE_RUN_MODE', 'production-lifecycle'],
    ['CF06_PROVIDER_ERASURE_ENABLED', 'enabled'],
    ['CF06_INACTIVITY_ENQUEUE_ENABLED', 'enabled'],
  ];
}

// Metadata proves an exact private deployment, not key equality, provider
// scopes, webhook delivery, scheduled execution or completed erasure.
export async function verifyPrivateErasureWorker({ account, bearer, request = fetch, generation }) {
  const active = generation !== undefined;
  const flags = active ? expectedErasureRunnerFlags(generation) : [];
  assert.match(account ?? '', /^[a-f0-9]{32}$/, 'invalid Cloudflare account');
  assert.ok(typeof bearer === 'string' && bearer.length > 0, 'missing Workers read token');
  const root = 'https://api.cloudflare.com/client/v4/accounts/' + account;
  const base = '/workers/scripts/' + ERASURE_WORKER;
  async function read(path) {
    const stage = path === '/workers/domains' ? 'domains'
      : path.endsWith('/deployments') ? 'deployments'
        : path.includes('/versions/') ? 'version'
          : path.endsWith('/subdomain') ? 'subdomain' : 'schedules';
    let response;
    try {
      response = await request(root + path, { method: 'GET', redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + bearer } });
    } catch { throw new ErasureProviderReadbackError(stage, 'transport'); }
    let data;
    try { data = await response.json(); }
    catch { throw new ErasureProviderReadbackError(stage, 'invalid-json', response.status); }
    if (!response.ok || data?.success !== true) {
      const codes = Array.isArray(data?.errors) ? data.errors.slice(0, 3).map(item => item?.code) : [];
      throw new ErasureProviderReadbackError(stage, 'rejected', response.status, codes);
    }
    return data.result;
  }
  const [bindings, subdomain, schedules, domains] = await Promise.all([
    readActiveIdentityBindings(path => read(base + path)),
    read(base + '/subdomain'), read(base + '/schedules'), read('/workers/domains'),
  ]);
  assert.ok(Array.isArray(domains) && domains.every(domain => typeof domain?.service === 'string'),
    'erasure Worker domains inventory unavailable');
  await verifyNoZoneWorkerRoutes({ domains, bearer, request });
  assert.ok(!domains.some(domain => domain.service === ERASURE_WORKER),
    'erasure Worker public custom domain attached');
  assert.equal(subdomain?.enabled, false, 'erasure Worker workers.dev exposed');
  assert.equal(subdomain?.previews_enabled, false, 'erasure Worker preview exposed');
  assert.ok(Array.isArray(schedules?.schedules), 'erasure Worker schedule inventory unavailable');
  assert.deepEqual(schedules.schedules.map(item => item.cron).sort(),
    active ? Object.keys(PRODUCTION_LIFECYCLE_SCHEDULES).sort() : [], 'erasure Worker schedule mismatch');
  const operatorSwitch = active ? bindings.filter(binding => binding.name === OPERATOR_SWITCH) : [];
  assert.ok(operatorSwitch.every(binding => binding.type === 'plain_text'), 'erasure Worker operator switch type mismatch');
  const expected = ['DB', 'RECOVERY_DB', ...(active ? RUNNER_SECRETS : []), ...flags.map(([name]) => name),
    ...(operatorSwitch.length ? [OPERATOR_SWITCH] : [])].sort();
  assert.deepEqual(bindings.map(binding => binding.name).sort(), expected, 'erasure Worker binding mismatch');
  for (const [name, id] of [['DB', APP_DB], ['RECOVERY_DB', RECOVERY_DB]]) {
    const binding = bindings.find(item => item.name === name);
    assert.ok(binding?.type === 'd1' && binding.id === id
      && (!binding.database_id || binding.database_id === id), 'erasure Worker D1 UUID mismatch');
  }
  verifyIdentityRecoveryBindings(bindings, flags, ERASURE_WORKER);
  if (active) for (const name of RUNNER_SECRETS) {
    assert.equal(bindings.find(item => item.name === name)?.type, 'secret_text',
      'erasure Worker credential must be a secret');
  }
}

// First deployment only: never replace an existing runner or disturb its
// bindings/schedules through a provisioning command.
export async function verifyErasureBootstrapAbsent({ account, bearer, request = fetch }) {
  assert.match(account ?? '', /^[a-f0-9]{32}$/, 'invalid Cloudflare account');
  assert.ok(typeof bearer === 'string' && bearer.length > 0, 'missing Workers read token');
  const response = await request('https://api.cloudflare.com/client/v4/accounts/' + account + '/workers/scripts',
    { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + bearer } });
  assert.ok(response.ok, 'erasure bootstrap inventory unavailable');
  const data = await response.json();
  assert.ok(data?.success === true && Array.isArray(data.result)
    && data.result.every(item => typeof item?.id === 'string')
    && (data.result_info === undefined || data.result_info.total_count === data.result.length)
    && data.result.some(item => item.id === 'thelogbook-frontend'),
  'complete expected Worker inventory unavailable');
  assert.ok(!data.result.some(item => item.id === ERASURE_WORKER), 'erasure Worker already exists; refusing bootstrap');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [mode, ...rest] = process.argv.slice(2);
    assert.ok(rest.length === 0 && ['bootstrap', 'dormant'].includes(mode), 'invalid erasure readback mode');
    const options = { account: process.env.CLOUDFLARE_ACCOUNT_ID, bearer: process.env.CLOUDFLARE_WORKERS_READ_TOKEN };
    if (mode === 'bootstrap') await verifyErasureBootstrapAbsent(options);
    else await verifyPrivateErasureWorker(options);
    console.log('Private erasure Worker ' + mode + ' readback verified; no active lifecycle attested');
  } catch (error) {
    const diagnostic = erasureProviderReadbackDiagnostic(error);
    console.error('Erasure Worker readback failed; STOP' + (diagnostic ? ' (' + diagnostic + ')' : ''));
    process.exitCode = 1;
  }
}
