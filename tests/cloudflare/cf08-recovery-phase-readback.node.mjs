import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applyCurrentD1RecoverySchema, applyCurrentD1Schema } from './current-d1-schema.mjs';
import {
  CONTROL_SQL, INACTIVITY_CONTROL_SQL, inspectIdentityRecoveryPhase, verifyRecoveryPhaseControl,
} from '../../scripts/check-cloudflare-recovery-phase-d1.mjs';

import { verifyReleaseRecovery } from '../../scripts/check-cloudflare-release-recovery.mjs';
import {
  APP_DECISIONS_SQL, RECOVERY_DECISIONS_SQL, reviewErasureContinuity,
} from '../../scripts/review-cloudflare-erasure-continuity.mjs';

const expectedRecoveryDatabaseId = 'b06447f8-47f2-476e-9772-332af43f1c29';
const expectedRecoveryFormat = 'thelogbook-cf08-recovery-pin-v1';
function independentPinMessage(generation) {
  return Buffer.from('TheLogBook:CF08:recovery-pin:v1\n'
    + expectedRecoveryDatabaseId + '\n' + generation + '\n');
}

const emptyWitness = { owners: 0, ownerChangeSeq: 0, cutoffs: 0, finalizedCutoffs: 0, denials: 0 };
const sealed = { singleton: 1, mode: 'sealed', generation: 1, ...emptyWitness };
const opened = { singleton: 1, mode: 'open', generation: 2, ...emptyWitness };
const expectedUrl = '/d1/database/b06447f8-47f2-476e-9772-332af43f1c29/query';

function fixture({ first = sealed, second = first, status = 200,
  responseError = false, rejectWorkers = false } = {}) {
  const events = [];
  let reads = 0;
  const request = async (url, options) => {
    events.push('D1-' + ++reads);
    assert.ok(url.endsWith(expectedUrl),
      'readback may target only the pinned Production Recovery D1');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-d1-read');
    assert.deepEqual(JSON.parse(options.body), { sql: CONTROL_SQL });
    assert.match(CONTROL_SQL, /^SELECT /);
    assert.ok(!/[;]|--|\/\*/.test(CONTROL_SQL), 'only one read-only SQL statement');
    const data = responseError
      ? { success: false, errors: [{ code: 400, message: 'synthetic failure' }] }
      : { success: true, result: [{ success: true,
        results: [reads === 1 ? first : second] }] };
    return new Response(JSON.stringify(data), { status });
  };
  const verifyApi = async args => {
    events.push('API');
    assert.equal(args.bearer, 'synthetic-worker-read');
    assert.equal(args.account, 'a'.repeat(32));
    assert.equal(args.request, request);
    assert.ok(['inert', 'pinned', 'auth-gate-only', 'armed'].includes(args.identityRecovery.phase));
    assert.equal(args.identityRecovery.generation,
      args.identityRecovery.phase === 'inert' ? undefined : '2');
    if (rejectWorkers) throw Error('synthetic AuthGate failure');
  };
  const verifyKinde = async args => {
    events.push('Kinde');
    assert.equal(args.bearer, 'synthetic-worker-read');
    assert.equal(args.requireConfiguredOAuth, true);
    assert.equal(args.request, request);
  };
  const verifyErasure = async args => {
    events.push('Erasure');
    assert.equal(args.bearer, 'synthetic-worker-read');
    assert.equal(args.generation, undefined);
    assert.equal(args.request, request);
  };
  const params = {
    account: 'a'.repeat(32),
    workerToken: 'synthetic-worker-read', d1ReadToken: 'synthetic-d1-read',
    request, verifyApi, verifyKinde, verifyErasure,
  };
  return { params, events };
}

void test('baseline and every planned phase require matching independent expectations, without granting GO', async () => {
  for (const [phase, generation, control] of [
    ['inert', undefined, sealed], ['pinned', '2', opened],
    ['auth-gate-only', '2', opened], ['armed', '2', opened],
  ]) {
    const { params, events } = fixture({ first: control });
    const status = await inspectIdentityRecoveryPhase({ ...params, phase, generation });
    assert.equal(status.phase, phase);
    assert.equal(status.generation, control.generation);
    assert.equal(status.operationalReadiness, 'not-attested');
    assert.ok(status.limitations.includes('external-pin-authenticity'));
    assert.equal(events[0], 'D1-1');
    assert.deepEqual(events.slice(1, -1).sort(),
      phase === 'inert' ? ['API', 'Erasure', 'Kinde'] : ['API', 'Kinde']);
    assert.equal(events.at(-1), 'D1-2');
    assert.equal(events.filter(x => x.startsWith('D1')).length, 2);
  }
});

void test('recovered or substituted generations, sealed gate, and non-monotone open fail closed', () => {
  const cases = [
    { before: [sealed], after: [sealed], phase: 'armed', generation: '2' },
    { before: [opened], after: [opened], phase: 'inert' },
    { before: [{ ...sealed, owners: 1, ownerChangeSeq: 1 }],
      after: [{ ...sealed, owners: 1, ownerChangeSeq: 1 }], phase: 'inert' },
    { before: [opened], after: [opened], phase: 'pinned', generation: '3' },
    { before: [{ ...opened, generation: 1 }],
      after: [{ ...opened, generation: 1 }], phase: 'armed', generation: '1' },
    { before: [opened], after: [{ ...opened, generation: 3 }], phase: 'armed', generation: '2' },
    { before: [opened], after: [{ ...opened, mode: 'sealed' }], phase: 'armed', generation: '2' },
    { before: [], after: [], phase: 'inert' },
    { before: [opened, opened], after: [opened, opened], phase: 'pinned', generation: '2' },
    { before: [{ ...opened, generation: '2' }], after: [opened], phase: 'pinned', generation: '2' },
    { before: [{ ...opened, singleton: 2 }], after: [opened], phase: 'pinned', generation: '2' },
    { before: [{ ...opened, owners: -1 }], after: [opened], phase: 'pinned', generation: '2' },
    { before: [{ ...opened, ownerChangeSeq: 1 }], after: [opened], phase: 'pinned', generation: '2' },
    { before: [{ ...opened, finalizedCutoffs: 1 }], after: [opened], phase: 'pinned', generation: '2' },
    { before: [{ ...opened, denials: '0' }], after: [opened], phase: 'pinned', generation: '2' },
  ];
  for (const scenario of cases) assert.throws(() => verifyRecoveryPhaseControl(scenario),
    undefined, 'must stop on invalid Recovery phase observation');
  for (const generation of ['02', '0', '-1', '9007199254740991', '2\n', 2, null]) {
    assert.throws(() => verifyRecoveryPhaseControl({
      before: [opened], after: [opened], phase: 'armed', generation,
    }), /expected identity Recovery generation/);
  }
  assert.throws(() => verifyRecoveryPhaseControl({
    before: [opened], after: [opened], phase: 'unknown', generation: '2',
  }), /unknown identity Recovery phase/);
});

void test('live-check rejects changes between D1 observations and authorization errors', async () => {
  const altered = fixture({ first: opened, second: { ...opened, generation: 3 } });
  await assert.rejects(inspectIdentityRecoveryPhase({
    ...altered.params, phase: 'armed', generation: '2',
  }), /changed during Worker readback/);
  const decisionChanged = fixture({ first: opened, second: { ...opened, denials: 1 } });
  await assert.rejects(inspectIdentityRecoveryPhase({
    ...decisionChanged.params, phase: 'armed', generation: '2',
  }), /changed during Worker readback/);
  const denied = fixture({ first: opened, status: 403 });
  await assert.rejects(inspectIdentityRecoveryPhase({
    ...denied.params, phase: 'armed', generation: '2',
  }), /HTTP 403/);
  assert.deepEqual(denied.events, ['D1-1'], 'no Worker readback after denied D1 query');
  const malformed = fixture({ first: opened, responseError: true });
  await assert.rejects(inspectIdentityRecoveryPhase({
    ...malformed.params, phase: 'pinned', generation: '2',
  }), /query rejected/);
  const workerDenied = fixture({ first: opened, rejectWorkers: true });
  await assert.rejects(inspectIdentityRecoveryPhase({
    ...workerDenied.params, phase: 'pinned', generation: '2',
  }), /AuthGate failure/);
  assert.ok(!workerDenied.events.includes('D1-2'),
    'do not claim a bounded readback after Worker failure');
});

void test('malformed operator expectations and missing token prevent any provider requests', async () => {
  const { params, events } = fixture();
  for (const change of [
    { ...params, phase: 'inert', generation: '2' },
    { ...params, phase: 'armed', generation: undefined },
    { ...params, phase: 'armed', generation: '0002' },
    { ...params, phase: 'toString', generation: '2' },
    { ...params, account: 'not-an-account', phase: 'inert' },
    { ...params, workerToken: '', phase: 'inert' },
    { ...params, d1ReadToken: '', phase: 'inert' },
    { ...params, d1ReadToken: params.workerToken, phase: 'inert' },
  ]) await assert.rejects(inspectIdentityRecoveryPhase(change));
  assert.deepEqual(events, [], 'invalid preflight must not perform an HTTP request');
});

void test('the sealed generation is not an empty baseline if an owner floor exists', () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    applyCurrentD1RecoverySchema(sqlite);
    // The current DDL permits a pending owner insert while sealed. A stable
    // mode/generation alone is therefore not a sufficient rollout witness.
    sqlite.prepare(`INSERT INTO recovery_owner_fences
      (uid,status,consent_revision,fence_epoch,erased_before_revision,change_seq)
      VALUES (?,'pending',0,1,0,1)`).run('synthetic-sealed-owner');
    const rows = [sqlite.prepare(CONTROL_SQL).get()];
    assert.equal(rows[0].mode, 'sealed');
    assert.equal(rows[0].generation, 1);
    assert.throws(() => verifyRecoveryPhaseControl({
      before: rows, after: rows, phase: 'inert',
    }), /baseline contains decisions/);
  } finally { sqlite.close(); }
});

void test('current Recovery SQL schema detects observable decisions without a generation change', () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec('PRAGMA foreign_keys=ON');
    applyCurrentD1RecoverySchema(sqlite);
    const read = () => [sqlite.prepare(CONTROL_SQL).get()];
    assert.deepEqual({ ...read()[0] }, sealed);

    sqlite.prepare("UPDATE recovery_control SET mode='open',generation=2 WHERE singleton=1").run();
    const testChange = (mutate, description) => {
      const before = read();
      mutate();
      const after = read();
      assert.equal(after[0].generation, before[0].generation, description);
      assert.throws(() => verifyRecoveryPhaseControl({
        before, after, phase: 'pinned', generation: '2',
      }), /changed during Worker readback/, description);
    };

    const uid = 'synthetic-recovery-owner';
    testChange(() => sqlite.prepare(`INSERT INTO recovery_owner_fences
      (uid,status,consent_revision,fence_epoch,erased_before_revision,change_seq)
      VALUES (?,'pending',0,1,0,1)`).run(uid), 'new owner floor');
    testChange(() => sqlite.prepare(`UPDATE recovery_owner_fences
      SET status='active',consent_revision=1,change_seq=change_seq+1 WHERE uid=?`)
      .run(uid), 'owner state transition with constant owner count');
    testChange(() => sqlite.prepare(`UPDATE recovery_owner_fences
      SET status='blocked',change_seq=change_seq+1 WHERE uid=?`)
      .run(uid), 'withdrawal intent');
    testChange(() => sqlite.prepare(`INSERT INTO recovery_erasure_cutoffs
      (uid,consent_revision,fence_epoch) VALUES (?,1,1)`).run(uid),
    'new independent erasure cutoff');
    testChange(() => {
      sqlite.prepare(`UPDATE recovery_owner_fences SET status='withdrawn',
        change_seq=change_seq+1 WHERE uid=?`).run(uid);
      sqlite.prepare(`UPDATE recovery_owner_fences SET status='withdrawn',
        consent_revision=2,fence_epoch=2,erased_before_revision=2,
        change_seq=change_seq+1 WHERE uid=?`).run(uid);
    }, 'terminal erasure floor and cutoff finalization');
    assert.equal(read()[0].finalizedCutoffs, 1);

    testChange(() => sqlite.prepare(`INSERT INTO recovery_account_erasure_denials
      (uid,intent_digest) VALUES (?,?)`).run('k_' + 'A'.repeat(43), 'a'.repeat(64)),
    'independent account erasure denial');
    const stable = read();
    assert.equal(verifyRecoveryPhaseControl({
      before: stable, after: stable, phase: 'pinned', generation: '2',
    }).operationalReadiness, 'not-attested');
  } finally {
    sqlite.close();
  }
});

const releaseAccount = 'a'.repeat(32);
const apiWorker = 'thelogbook-api-isolated';
const gateWorker = 'thelogbook-cf03-auth-gate-isolated';
const kindeWorker = 'thelogbook-cf03-kinde-http-isolated';
const erasureWorker = 'thelogbook-cf06-health-erasure-isolated';
// Independent expected contract, not derived from the production verifier.
const lifecycleCrons = ['*/2 * * * *', '1-59/2 * * * *', '17 * * * *'];
const appDb = '347ead53-e44d-4507-8c8f-94d1d3bf1fd5';
const inactivityUrl = '/d1/database/' + appDb + '/query';
const activeVersionId = 'c0d0e0f0-1000-4000-8000-0123456789ab';
const deploymentId = '01234567-1000-4000-8000-0123456789ab';
const releaseKey = generateKeyPairSync('ed25519');
const standardEnv = {
  CLOUDFLARE_ACCOUNT_ID: releaseAccount,
  CLOUDFLARE_API_TOKEN: 'synthetic-deploy',
};
const readOnlyEnv = {
  ...standardEnv,
  CLOUDFLARE_WORKERS_READ_TOKEN: 'synthetic-worker-read',
  CLOUDFLARE_D1_READ_TOKEN: 'synthetic-d1-read',
};

function signedReleaseEnv(generation = '2') {
  return {
    ...readOnlyEnv,
    LOGBOOK_RECOVERY_RELEASE_GENERATION: generation,
    LOGBOOK_RECOVERY_MINIMUM_GENERATION: '2',
    LOGBOOK_RECOVERY_PIN_TRUSTED_SPKI: releaseKey.publicKey.export({
      type: 'spki', format: 'der',
    }).toString('base64'),
    LOGBOOK_RECOVERY_RELEASE_PIN_ATTESTATION: JSON.stringify({
      format: expectedRecoveryFormat, databaseId: expectedRecoveryDatabaseId, generation,
      signatureBase64: sign(null, independentPinMessage(generation), releaseKey.privateKey).toString('base64'),
    }),
  };
}

function releaseProvider({ control = opened, lastControl = control, gateFlag = true,
  kindeFlag = true, pin = '2', kindePin = pin, apiLegalVersion = '1.2.7-draft.1', apiPrivacyVersion = '1.3.11-draft.1',
  gateDb = appDb, omitKindeSecret = false, credential = 'synthetic-worker-read',
  apiAdmission = [], gateAdmission = [], apiActiveAdmission = apiAdmission,
  kindeLifecycle = apiAdmission.length > 0 && gateAdmission.length > 0,
  omitLifecycleBinding = '', plaintextBinding = '', runnerGeneration = pin,
  runnerDormant = !kindeLifecycle,
  runnerCrons = runnerDormant ? [] : lifecycleCrons, runnerPublic = false, runnerDb = appDb, runnerExtra = [],
  inactivity = [{ singleton: 1, mode: 'enabled', generation: 2 }], lastInactivity = inactivity } = {}) {
  const calls = [];
  let queryCount = 0;
  let inactivityReads = 0;
  const text = (name, value) => ({ name, type: 'plain_text', text: value });
  const service = { name: 'AUTH_GATE', type: 'service', service: gateWorker };
  const secret = name => ({ name, type: 'secret_text' });
  const limiter = (name, namespace_id) => ({ name, type: 'ratelimit', namespace_id });
  const db = id => ({ name: 'DB', type: 'd1', id });
  const recoveryDb = { name: 'RECOVERY_DB', type: 'd1', id: expectedRecoveryDatabaseId };
  const recoveryBindings = (value, flag) => [
    ...(value ? [text('CF06_RECOVERY_GENERATION', value)] : []),
    ...(flag ? [text('CF08_IDENTITY_RECOVERY_FENCE', 'enabled')] : []),
  ];
  const legal = terms => [
    text('API_ORIGIN', 'https://thelogbook.me'),
    text('CONSENT_PRIVACY_VERSION', apiPrivacyVersion),
    text('CONSENT_TERMS_VERSION', terms),
  ];
  const bindings = {
    [apiWorker]: [...legal(apiLegalVersion), db(appDb), recoveryDb,
      service, secret('CLOUD_ACCOUNT_KEK_V1'), ...apiAdmission],
    [gateWorker]: [...legal(apiLegalVersion), db(gateDb), recoveryDb,
      limiter('API_RATE_LIMITER', '31003'), ...recoveryBindings(pin, gateFlag), ...gateAdmission],
    [kindeWorker]: [db(appDb), recoveryDb, service, text('APP_ORIGIN', 'https://thelogbook.me'),
      limiter('AUTH_RATE_LIMITER', '31004'), ...recoveryBindings(kindePin, kindeFlag),
      ...['KINDE_ISSUER', 'KINDE_CLIENT_ID', 'KINDE_CLIENT_SECRET',
        'KINDE_API_AUDIENCE', ...(omitKindeSecret ? [] : ['KINDE_ID_TOKEN_AUDIENCE'])].map(secret),
      ...(kindeLifecycle ? [text('CF06_DELETION_ENROLLMENT_ENABLED', 'enabled'),
        text('CF06_MANUAL_DELETION_ENABLED', 'enabled'), text('CF06_KINDE_WEBHOOK_ENABLED', 'enabled'),
        secret('KINDE_ERASURE_KEY_ID'), secret('KINDE_ERASURE_KEY_B64')] : [])],
    [erasureWorker]: [db(runnerDb), recoveryDb,
      ...(runnerDormant ? [] : [...['KINDE_ISSUER', 'KINDE_MANAGEMENT_CLIENT_ID', 'KINDE_MANAGEMENT_CLIENT_SECRET',
        'KINDE_ERASURE_KEY_ID', 'KINDE_ERASURE_KEY_B64'].map(secret),
      text('CF06_RECOVERY_GENERATION', runnerGeneration), text('CF06_ERASURE_RUN_ENABLED', 'enabled'),
      text('CF06_ERASURE_RUN_MODE', 'production-lifecycle'), text('CF06_PROVIDER_ERASURE_ENABLED', 'enabled'),
      text('CF06_INACTIVITY_ENQUEUE_ENABLED', 'enabled')]), ...runnerExtra],
  };
  for (const worker of [kindeWorker, erasureWorker]) {
    bindings[worker] = bindings[worker].filter(binding => binding.name !== omitLifecycleBinding)
      .map(binding => binding.name === plaintextBinding ? text(binding.name, 'synthetic-not-a-secret') : binding);
  }
  const request = async (target, options) => {
    const url = new URL(target);
    const path = url.pathname;
    calls.push(path);
    assert.equal(url.origin, 'https://api.cloudflare.com');
    if (path.endsWith(inactivityUrl)) {
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.Authorization, 'Bearer synthetic-d1-read');
      assert.deepEqual(JSON.parse(options.body), { sql: 'SELECT singleton,mode,generation FROM kinde_inactivity_control WHERE singleton=1' });
      assert.equal(INACTIVITY_CONTROL_SQL, JSON.parse(options.body).sql);
      return Response.json({ success: true, result: [{ success: true,
        results: inactivityReads++ === 0 ? inactivity : lastInactivity }] });
    }
    if (path.endsWith(expectedUrl)) {
      assert.equal(options.method, 'POST');
      assert.equal(options.headers.Authorization, 'Bearer synthetic-d1-read');
      assert.deepEqual(JSON.parse(options.body), { sql: CONTROL_SQL });
      const row = queryCount++ === 0 ? control : lastControl;
      return Response.json({ success: true, result: [{ success: true, results: [row] }] });
    }
    assert.equal(options.method, 'GET');
    assert.equal(options.headers.Authorization, 'Bearer ' + credential);
    if (path.endsWith('/workers/domains')) return Response.json({ success: true, result: [
      { service: 'thelogbook-frontend', hostname: 'thelogbook.me', zone_id: 'a'.repeat(32) },
    ] });
    if (path.endsWith('/workers/routes')) return Response.json({ success: true, result: [] });
    const chunks = path.split('/');
    const worker = chunks[7];
    assert.ok(Object.hasOwn(bindings, worker), 'unexpected Worker readback');
    const endpoint = chunks.slice(8).join('/');
    const payload = {
      settings: { bindings: bindings[worker] },
      deployments: { deployments: [{ id: deploymentId,
        versions: [{ version_id: activeVersionId, percentage: 100 }] }] },
      ['versions/' + activeVersionId]: { id: activeVersionId, resources: { bindings: worker === apiWorker
        ? [...bindings[worker].filter(binding => !apiAdmission.includes(binding)), ...apiActiveAdmission]
        : bindings[worker] } },
      subdomain: { enabled: worker === erasureWorker && runnerPublic, previews_enabled: false },
      schedules: { schedules: worker === erasureWorker ? runnerCrons.map(cron => ({ cron })) : [] },
    };
    assert.ok(Object.hasOwn(payload, endpoint), 'unexpected Worker endpoint');
    return Response.json({ success: true, result: payload[endpoint] });
  };
  return { request, calls };
}

void test('release attests active pin and both guards around Recovery SQL on every workflow path', async () => {
  const env = signedReleaseEnv();
  for (const [target, beforeWorkerDeploy] of [
    ['api', true], ['api', false], ['kinde', true], ['kinde', false], ['frontend', false],
  ]) {
    const { request, calls } = releaseProvider();
    assert.deepEqual(await verifyReleaseRecovery({ target, beforeWorkerDeploy, fitnessEnabled: false, env, request }),
      { phase: 'armed', readback: 'recovery-d1-and-workers' });
    assert.ok(calls[0].endsWith(expectedUrl) && calls.at(-1).endsWith(expectedUrl));
    assert.equal(calls.filter(path => path.endsWith(expectedUrl)).length, 2);
    for (const worker of [gateWorker, kindeWorker]) {
      assert.equal(calls.filter(path => path.endsWith(worker + '/deployments')).length, 2);
      assert.ok(calls.some(path => path.endsWith(worker + '/versions/' + activeVersionId)));
    }
  }
});

void test('release preserves existing inert path and enforces sealed D1 when read tokens are configured', async () => {
  const inert = { control: sealed, pin: '', gateFlag: false, kindeFlag: false };
  const { request, calls } = releaseProvider({ ...inert, credential: 'synthetic-deploy' });
  assert.deepEqual(await verifyReleaseRecovery({ target: 'frontend', fitnessEnabled: false, env: standardEnv, request }),
    { phase: 'inert', readback: 'workers-only' });
  assert.ok(calls.some(path => path.endsWith(kindeWorker + '/settings')));
  assert.ok(calls.some(path => path.endsWith(gateWorker + '/settings')));
  assert.ok(!calls.some(path => path.endsWith(expectedUrl)));

  const sealedProvider = releaseProvider(inert);
  assert.equal((await verifyReleaseRecovery({
    target: 'frontend', fitnessEnabled: false, env: readOnlyEnv, request: sealedProvider.request,
  })).readback, 'recovery-d1-and-workers');
  assert.ok(sealedProvider.calls.some(path => path.endsWith(erasureWorker + '/versions/' + activeVersionId)));
  assert.equal(sealedProvider.calls.filter(path => path.endsWith(erasureWorker + '/deployments')).length, 2);
  for (const change of [{ runnerDormant: false }, { runnerCrons: ['*/2 * * * *'] },
    { runnerDb: 'wrong' }, { runnerPublic: true }]) {
    await assert.rejects(verifyReleaseRecovery({ target: 'frontend', fitnessEnabled: false,
      env: readOnlyEnv, request: releaseProvider({ ...inert, ...change }).request }));
  }
  const openedProvider = releaseProvider({ ...inert, control: opened });
  await assert.rejects(verifyReleaseRecovery({
    target: 'frontend', fitnessEnabled: false, env: readOnlyEnv, request: openedProvider.request,
  }), /inert Recovery must remain sealed/);
});

void test('partial or unauthenticated release evidence stops before any provider I/O', async () => {
  const env = signedReleaseEnv();
  const olderPin = signedReleaseEnv('2').LOGBOOK_RECOVERY_RELEASE_PIN_ATTESTATION;
  const badSignature = JSON.parse(env.LOGBOOK_RECOVERY_RELEASE_PIN_ATTESTATION);
  badSignature.signatureBase64 = Buffer.alloc(64).toString('base64');
  for (const invalid of [
    { ...standardEnv, CLOUDFLARE_WORKERS_READ_TOKEN: 'synthetic-worker-read' },
    { ...standardEnv, LOGBOOK_RECOVERY_RELEASE_GENERATION: '2' },
    { ...standardEnv, LOGBOOK_RECOVERY_MINIMUM_GENERATION: '2' },
    { ...env, LOGBOOK_RECOVERY_MINIMUM_GENERATION: '' },
    { ...env, LOGBOOK_RECOVERY_MINIMUM_GENERATION: '1' },
    { ...env, LOGBOOK_RECOVERY_MINIMUM_GENERATION: '02' },
    { ...env, LOGBOOK_RECOVERY_MINIMUM_GENERATION: '3' },
    { ...env, CLOUDFLARE_WORKERS_READ_TOKEN: env.CLOUDFLARE_API_TOKEN },
    { ...env, CLOUDFLARE_D1_READ_TOKEN: env.CLOUDFLARE_WORKERS_READ_TOKEN },
    { ...env, LOGBOOK_RECOVERY_PIN_TRUSTED_SPKI: '' },
    { ...env, LOGBOOK_RECOVERY_RELEASE_PIN_ATTESTATION: '{' },
    { ...env, LOGBOOK_RECOVERY_RELEASE_PIN_ATTESTATION: JSON.stringify(badSignature) },
    { ...signedReleaseEnv('3'), LOGBOOK_RECOVERY_RELEASE_PIN_ATTESTATION: olderPin },
  ]) {
    const { request, calls } = releaseProvider();
    await assert.rejects(verifyReleaseRecovery({ target: 'api', env: invalid, request }));
    assert.deepEqual(calls, []);
  }
});

void test('every Recovery release workflow forwards the independently supplied minimum', () => {
  for (const file of [
    'cloudflare-api-isolated.yml', 'cloudflare-kinde-private.yml',
    'cloudflare-candidate.yml',
  ]) {
    const source = readFileSync(new URL('../../.github/workflows/' + file, import.meta.url), 'utf8');
    const configCount = source.split('LOGBOOK_RECOVERY_RELEASE_GENERATION:').length - 1;
    const floorCount = source.split(
      'LOGBOOK_RECOVERY_MINIMUM_GENERATION: ${{ vars.LOGBOOK_RECOVERY_MINIMUM_GENERATION }}',
    ).length - 1;
    assert.ok(configCount > 0, 'missing pinned release config in ' + file);
    assert.equal(floorCount, configCount,
      'each Recovery release verification must receive the independent floor in ' + file);
  }
});

void test('release compares a valid signed pin against a separate monotone floor before provider I/O', async () => {
  const validGeneration3 = signedReleaseEnv('3');
  const current = releaseProvider({
    control: { ...opened, generation: 3 }, pin: '3',
  });
  assert.deepEqual(await verifyReleaseRecovery({
    target: 'kinde', env: validGeneration3, request: current.request,
  }), { phase: 'armed', readback: 'recovery-d1-and-workers' });

  // Even an authentic old signature and matching old Worker/D1 pins must not
  // authorize a release after the custodian's separately kept floor advances.
  for (const invalid of [
    { ...signedReleaseEnv('2'), LOGBOOK_RECOVERY_MINIMUM_GENERATION: '3' },
    { ...signedReleaseEnv('3'), LOGBOOK_RECOVERY_MINIMUM_GENERATION: '4' },
    { ...signedReleaseEnv('3'), LOGBOOK_RECOVERY_MINIMUM_GENERATION: undefined },
  ]) {
    const { request, calls } = releaseProvider();
    await assert.rejects(verifyReleaseRecovery({
      target: 'frontend', fitnessEnabled: false, env: invalid, request,
    }));
    assert.deepEqual(calls, [], 'invalid independent floor must stop before provider access');
  }
});

void test('normal release rejects partial rollout, drift and OAuth loss even during private preflight', async () => {
  for (const [change, expected] of [
    [{ control: sealed }, /requires an open register/],
    [{ gateFlag: false, kindeFlag: false }, /unapproved binding/],
    [{ kindeFlag: false }, /unapproved binding/],
    [{ kindePin: '3' }, /incorrect identity Recovery binding/],
    [{ lastControl: { ...opened, denials: 1 } }, /changed during Worker readback/],
    [{ gateDb: '9aa51833-8adc-495f-bdfc-93b5542e8023' }, /D1 UUID/],
    [{ omitKindeSecret: true }, /incomplete OAuth secret/],
  ]) {
    const { request } = releaseProvider(change);
    await assert.rejects(verifyReleaseRecovery({
      target: 'api', beforeWorkerDeploy: true, env: signedReleaseEnv(), request,
    }), expected);
  }
  const { request } = releaseProvider({ apiLegalVersion: '1.2.6', apiPrivacyVersion: '1.3.10' });
  await verifyReleaseRecovery({ target: 'api', beforeWorkerDeploy: true,
    env: signedReleaseEnv(), request });
  await assert.rejects(verifyReleaseRecovery({ target: 'api',
    env: signedReleaseEnv(), request }), /legal version mismatch/);
});

void test('public admission release requires both active v2 flags, signed armed Recovery and no pilot', async () => {
  const enabled = { name: 'CF07_PUBLIC_FITNESS_ACCESS', type: 'plain_text', text: 'enabled' };
  const env = { ...signedReleaseEnv(), LOGBOOK_PUBLIC_FITNESS_ADMISSION: 'enabled' };
  const foreground = { name: 'CF06_FOREGROUND_ACTIVITY_ENABLED', type: 'plain_text', text: 'enabled' };
  const both = { apiAdmission: [enabled, foreground], gateAdmission: [enabled] };
  for (const [target, beforeWorkerDeploy] of [
    ['api', true], ['api', false], ['kinde', true], ['kinde', false], ['frontend', false],
  ]) {
    const { request, calls } = releaseProvider(both);
    assert.deepEqual(await verifyReleaseRecovery({ target, beforeWorkerDeploy, env, request }),
      { phase: 'armed', readback: 'recovery-d1-and-workers' });
    assert.ok(calls.some(path => path.endsWith(apiWorker + '/versions/' + activeVersionId)));
    assert.equal(calls.filter(path => path.endsWith(apiWorker + '/deployments')).length, 2);
    assert.equal(calls.filter(path => path.endsWith(erasureWorker + '/deployments')).length, 2);
    assert.ok(calls.some(path => path.endsWith(erasureWorker + '/schedules')));
    assert.equal(calls.filter(path => path.endsWith(inactivityUrl)).length, 2);
    assert.ok(calls[1].endsWith(inactivityUrl) && calls.at(-2).endsWith(inactivityUrl));
  }
  // The operator switch gates only new orders: on or off, it never stops a release.
  const operatorSwitch = { name: 'CF06_OPERATOR_ERASURE_ENABLED', type: 'plain_text', text: 'enabled' };
  for (const text of ['enabled', 'disabled']) {
    const { request } = releaseProvider({ ...both, runnerExtra: [{ ...operatorSwitch, text }] });
    assert.equal((await verifyReleaseRecovery({ target: 'frontend', env, request })).phase, 'armed');
  }
  for (const change of [
    { ...both, runnerExtra: [operatorSwitch, operatorSwitch] },
    { ...both, runnerExtra: [{ ...operatorSwitch, type: 'secret_text' }] },
    { ...both, runnerExtra: [{ ...operatorSwitch, name: 'CF06_OPERATOR_ERASURE_ENABLE' }] },
    { ...both, apiActiveAdmission: [] },
    { ...both, apiActiveAdmission: [enabled] },
    { ...both, apiActiveAdmission: [enabled, { ...foreground, text: 'disabled' }] },
    { ...both, apiActiveAdmission: [enabled, { ...foreground, type: 'secret_text' }] },
    { ...both, gateAdmission: [enabled, foreground] },
    { ...both, gateAdmission: [] },
    { ...both, apiAdmission: [{ ...enabled, text: 'disabled' }] },
    { ...both, gateAdmission: [{ ...enabled, type: 'secret_text' }] },
    { ...both, gateAdmission: [enabled, enabled] },
    { ...both, apiAdmission: [enabled, { name: 'CF07_PILOT_ACCESS', type: 'plain_text', text: 'enabled' }] },
    { ...both, control: sealed },
    { ...both, gateFlag: false },
    { ...both, kindeLifecycle: false },
    { ...both, omitLifecycleBinding: 'CF06_MANUAL_DELETION_ENABLED' },
    { ...both, omitLifecycleBinding: 'CF06_KINDE_WEBHOOK_ENABLED' },
    { ...both, plaintextBinding: 'KINDE_ERASURE_KEY_B64' },
    { ...both, omitLifecycleBinding: 'KINDE_MANAGEMENT_CLIENT_SECRET' },
    { ...both, runnerGeneration: '3' },
    { ...both, runnerCrons: [] },
    { ...both, runnerCrons: [...lifecycleCrons, '* * * * *'] },
    { ...both, runnerPublic: true },
    { ...both, runnerDb: 'wrong' },
    { ...both, inactivity: [{ singleton: 1, mode: 'paused', generation: 1 }] },
    { ...both, inactivity: [{ singleton: 1, mode: 'enabled', generation: 1 }] },
    { ...both, inactivity: [] },
    { ...both, inactivity: [{ singleton: 1, mode: 'enabled', generation: '2' }] },
    { ...both, lastInactivity: [{ singleton: 1, mode: 'paused', generation: 3 }] },
    { ...both, lastInactivity: [{ singleton: 1, mode: 'enabled', generation: 4 }] },
  ]) {
    const { request } = releaseProvider(change);
    await assert.rejects(verifyReleaseRecovery({ target: 'frontend', env, request }));
  }
  await assert.rejects(verifyReleaseRecovery({
    target: 'frontend', fitnessEnabled: false, env: signedReleaseEnv(), request: releaseProvider(both).request,
  }), /binding/);
  for (const invalid of [
    { ...standardEnv, LOGBOOK_PUBLIC_FITNESS_ADMISSION: 'enabled' },
    { ...env, LOGBOOK_PUBLIC_FITNESS_ADMISSION: 'true' },
    { ...env, LOGBOOK_RECOVERY_RELEASE_PIN_ATTESTATION: '' },
  ]) {
    const { request, calls } = releaseProvider(both);
    await assert.rejects(verifyReleaseRecovery({ target: 'frontend', env: invalid, request }));
    assert.deepEqual(calls, []);
  }
});

void test('all release checks receive the explicit public admission expectation', () => {
  for (const file of ['cloudflare-api-isolated.yml', 'cloudflare-kinde-private.yml', 'cloudflare-candidate.yml']) {
    const source = readFileSync(new URL('../../.github/workflows/' + file, import.meta.url), 'utf8');
    const configCount = source.split('LOGBOOK_RECOVERY_RELEASE_GENERATION:').length - 1;
    const expectationCount = source.split('LOGBOOK_PUBLIC_FITNESS_ADMISSION: ${{ vars.LOGBOOK_PUBLIC_FITNESS_ADMISSION }}').length - 1;
    assert.ok(configCount > 0);
    assert.equal(expectationCount, configCount);
  }
});

void test('a fitness release cannot be published with inert or only armed private Workers', async () => {
  for (const env of [standardEnv, readOnlyEnv, signedReleaseEnv()]) {
    const { request, calls } = releaseProvider();
    await assert.rejects(verifyReleaseRecovery({ target: 'frontend', fitnessEnabled: true, env, request }),
      /fitness frontend requires active public account admission/);
    assert.deepEqual(calls, []);
  }
  const flag = { name: 'CF07_PUBLIC_FITNESS_ACCESS', type: 'plain_text', text: 'enabled' };
  const env = { ...signedReleaseEnv(), LOGBOOK_PUBLIC_FITNESS_ADMISSION: 'enabled' };
  const activity = { name: 'CF06_FOREGROUND_ACTIVITY_ENABLED', type: 'plain_text', text: 'enabled' };
  const { request } = releaseProvider({ apiAdmission: [flag, activity], gateAdmission: [flag] });
  assert.deepEqual(await verifyReleaseRecovery({ target: 'frontend', fitnessEnabled: true, env, request }),
    { phase: 'armed', readback: 'recovery-d1-and-workers' });
});

void test('armed operator readback pairs current erasure evidence without exposing owners or changing either database', async (t) => {
  const app = new DatabaseSync(':memory:');
  const recovery = new DatabaseSync(':memory:');
  t.after(() => { app.close(); recovery.close(); });
  applyCurrentD1Schema(app);
  applyCurrentD1RecoverySchema(recovery);
  recovery.exec("UPDATE recovery_control SET mode='open',generation=2 WHERE singleton=1");

  for (const owner of ['owner-paired', 'owner-recovery-only']) {
    app.prepare("INSERT INTO auth_principals VALUES (?,'active',?,1)").run(owner, Date.now());
    app.prepare("INSERT INTO sync_subjects(uid,status,consent_revision,fence_epoch) VALUES (?,'active',1,1)").run(owner);
    recovery.prepare(`INSERT INTO recovery_owner_fences
      (uid,status,consent_revision,fence_epoch,erased_before_revision,change_seq)
      VALUES (?,'pending',0,1,0,1)`).run(owner);
    recovery.prepare("UPDATE recovery_owner_fences SET status='active',consent_revision=1,change_seq=2 WHERE uid=?").run(owner);
    recovery.prepare("UPDATE recovery_owner_fences SET status='blocked',change_seq=3 WHERE uid=?").run(owner);
  }
  app.prepare(`INSERT INTO health_erasure_jobs(uid,consent_revision,fence_epoch,requested_at_ms)
    VALUES ('owner-paired',1,1,?)`).run(Date.now());
  const sample = database => database.prepare('SELECT total_changes() AS n').get().n;
  const previous = [sample(app), sample(recovery)];
  const reads = [];
  const noopWorker = async () => {};
  const result = await inspectIdentityRecoveryPhase({
    account: 'a'.repeat(32), workerToken: 'synthetic-worker-read', d1ReadToken: 'synthetic-d1-read',
    phase: 'armed', generation: '2', reviewDecisions: true,
    verifyApi: noopWorker, verifyKinde: noopWorker,
    request: async (target, options) => {
      const { sql } = JSON.parse(options.body);
      const isRecovery = target.endsWith(expectedUrl);
      assert.equal(options.headers.Authorization, 'Bearer synthetic-d1-read');
      assert.ok(isRecovery || target.endsWith(inactivityUrl));
      assert.ok((isRecovery ? [CONTROL_SQL, RECOVERY_DECISIONS_SQL] : [APP_DECISIONS_SQL]).includes(sql));
      reads.push(sql);
      return Response.json({ success: true, result: [{ success: true,
        results: (isRecovery ? recovery : app).prepare(sql).all() }] });
    },
  });
  assert.deepEqual(reads, [CONTROL_SQL, RECOVERY_DECISIONS_SQL, APP_DECISIONS_SQL,
    APP_DECISIONS_SQL, RECOVERY_DECISIONS_SQL, CONTROL_SQL]);
  assert.deepEqual(result.decisions.health, { agreement: 1, applicationOnly: 0, recoveryOnly: 1, stageDifference: 0 });
  assert.equal(result.decisions.operationalReadiness, 'not-attested');
  assert.doesNotMatch(JSON.stringify(result), /owner-paired|owner-recovery-only/);
  assert.deepEqual([sample(app), sample(recovery)], previous);
});

void test('decision review distinguishes empty, changed, oversize and inconsistent observations', async () => {
  const account = (uid, stage) => ({ kind: 'account', uid, revision: 0, epoch: 0, stage });
  const health = (uid, revision, epoch, stage) => ({ kind: 'health', uid, revision, epoch, stage });
  const reviews = (a, r) => reviewErasureContinuity({ readApp: async () => a, readRecovery: async () => r });
  assert.equal((await reviews([], [])).result, 'no-current-decisions-to-pair');
  assert.equal((await reviews(Array.from({ length: 65 }, (_, i) => account('subject-' + i, 'intent')), [])).result,
    'decision-review-limit-exceeded');

  const pending = account('owner-in-progress', 'intent');
  assert.equal((await reviewErasureContinuity({
    readApp: async () => [pending],
    readRecovery: async () => [],
  })).account.intentOnly, 1);
  let observations = 0;
  assert.equal((await reviewErasureContinuity({
    readApp: async () => (++observations === 1 ? [pending] : [{ ...pending, stage: 'accepted' }]),
    readRecovery: async () => [],
  })).result, 'decision-review-changed-during-readback');

  const report = await reviews([
    pending, account('owner-paired', 'accepted'), account('owner-missing-deny', 'accepted'),
    health('owner-drift', 1, 1, 'complete'), health('owner-lone-job', 1, 1, 'pending'),
  ], [
    account(pending.uid, 'deny'), account('owner-paired', 'deny'), account('owner-lone-deny', 'deny'),
    health('owner-drift', 1, 1, 'cutoff-unconfirmed'), health('owner-other-epoch', 1, 2, 'blocked'),
  ]);
  assert.deepEqual(report.account, {
    acceptedWithDeny: 1, intentOnly: 0, intentWithDeny: 1, acceptedWithoutDeny: 1, recoveryOnly: 1,
  });
  assert.deepEqual(report.health, { agreement: 0, applicationOnly: 1, recoveryOnly: 1, stageDifference: 1 });
  await assert.rejects(reviews([pending, pending], []), /duplicate decision rows/);
});
