import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  inspectIdentityRecoveryPhase, verifyRecoveryPhaseControl,
} from '../../scripts/check-cloudflare-recovery-phase-d1.mjs';

const sealed = { singleton: 1, mode: 'sealed', generation: 1 };
const opened = { singleton: 1, mode: 'open', generation: 2 };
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
    assert.deepEqual(JSON.parse(options.body), {
      sql: 'SELECT singleton,mode,generation FROM recovery_control WHERE singleton=1',
    });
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
  const params = {
    account: 'a'.repeat(32),
    workerToken: 'synthetic-worker-read', d1ReadToken: 'synthetic-d1-read',
    request, verifyApi, verifyKinde,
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
    assert.deepEqual(events.slice(1, 3).sort(), ['API', 'Kinde']);
    assert.equal(events.at(-1), 'D1-2');
    assert.equal(events.filter(x => x.startsWith('D1')).length, 2);
  }
});

void test('recovered or substituted generations, sealed gate, and non-monotone open fail closed', () => {
  const cases = [
    { before: [sealed], after: [sealed], phase: 'armed', generation: '2' },
    { before: [opened], after: [opened], phase: 'inert' },
    { before: [opened], after: [opened], phase: 'pinned', generation: '3' },
    { before: [{ ...opened, generation: 1 }],
      after: [{ ...opened, generation: 1 }], phase: 'armed', generation: '1' },
    { before: [opened], after: [{ ...opened, generation: 3 }], phase: 'armed', generation: '2' },
    { before: [opened], after: [{ ...opened, mode: 'sealed' }], phase: 'armed', generation: '2' },
    { before: [], after: [], phase: 'inert' },
    { before: [opened, opened], after: [opened, opened], phase: 'pinned', generation: '2' },
    { before: [{ ...opened, generation: '2' }], after: [opened], phase: 'pinned', generation: '2' },
    { before: [{ ...opened, singleton: 2 }], after: [opened], phase: 'pinned', generation: '2' },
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
  ]) await assert.rejects(inspectIdentityRecoveryPhase(change));
  assert.deepEqual(events, [], 'invalid preflight must not perform an HTTP request');
});
