import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applyCurrentD1RecoverySchema } from './current-d1-schema.mjs';
import {
  CONTROL_SQL, inspectIdentityRecoveryPhase, verifyRecoveryPhaseControl,
} from '../../scripts/check-cloudflare-recovery-phase-d1.mjs';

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
