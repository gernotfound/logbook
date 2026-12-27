import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import api from './retired-document-api-fixture.mjs';
import { issueVerifiedSession } from '../../cloudflare/auth/session-issuer.mjs';
import { deriveKindeOwnerId } from '../../cloudflare/auth/kinde-owner-id.mjs';
import { createKindeErasureTargetCodec } from '../../cloudflare/jobs/kinde-erasure-target.mjs';
import { createKindeErasureTargetWriter } from '../../cloudflare/jobs/kinde-erasure-target-store.mjs';
import { acceptKindeAccountErasure, recordKindeAccountErasureIntent } from '../../cloudflare/jobs/kinde-account-erasure-requests.mjs';
import { requireIndependentAccountAccess } from '../../cloudflare/recovery/account-erasure-denials.mjs';
import { routePublicFitnessFirstPartyApi } from '../../cloudflare/first-party-api-candidate.mjs';
import { CANDIDATE_PILOT_RECHECK_HEADER, PUBLIC_FITNESS_ATTESTATION_PATH, PUBLIC_FITNESS_RECHECK_VALUE } from '../../cloudflare/api-route-policy.mjs';
import { attempt, replica } from './cf02-documents-fixture.mjs';
import { createCloudKeyHttpFixture, D1, ORIGIN, SYNC, RIGHTS, ACCEPT } from './cloud-key-http-fixture.mjs';
import { enrollSyntheticKindeOwner, syntheticKindeOwner } from './kinde-enrollment-fixture.mjs';

const SUBJECT = 'kp_operation_fence_owner';
const uid = await syntheticKindeOwner(SUBJECT);
const other = await syntheticKindeOwner('kp_operation_fence_other');

// Only `uid` has the erasure target required by public admission.
async function enableFitness(f) {
  Object.assign(f.gateEnv, {
    CF07_PUBLIC_FITNESS_ACCESS: 'enabled', CF08_IDENTITY_RECOVERY_FENCE: 'enabled',
    CF06_RECOVERY_GENERATION: '2', RECOVERY_DB: f.recoveryDb,
  });
  f.env.CF07_PUBLIC_FITNESS_ACCESS = 'enabled';
  await enrollSyntheticKindeOwner(f.db, SUBJECT);
}

function seedReplica(f, owner = uid) {
  const now = Date.now();
  f.sqlite.prepare(`INSERT INTO sync_replicas (
    uid, slot, replica_id, generation, lease_until_ms, checkpoint_at_ms,
    checkpoint_clock_json, last_seq, status
  ) VALUES (?,?,?,?,?,?,?,?,?)`).run(
    owner, replica.slot, replica.replicaId, replica.generation,
    now + 86_400_000, now, '{}', 0, 'active',
  );
}

function commitBody(batchId = 'batch000000001991') {
  return { ...attempt(batchId), expectedFenceEpoch: 1 };
}

function request(f, route, body, { marker = PUBLIC_FITNESS_RECHECK_VALUE } = {}) {
  const session = f.sessions.get(uid);
  const headers = {
    origin: ORIGIN,
    cookie: session.cookies,
    'x-csrf-token': session.csrf,
    'content-type': 'application/json',
  };
  if (marker !== null) headers[CANDIDATE_PILOT_RECHECK_HEADER] = marker;
  return new Request(ORIGIN + route, {
    method: 'POST', headers, body: JSON.stringify(body),
  });
}

void test('operation fence admits only the enrolled Kinde UID while preserving rights after revocation', async () => {
  const f = await createCloudKeyHttpFixture([uid, other]);
  try {
    await enableFitness(f);
    await f.consent(uid);
    const denied = await f.call(other, '/v1/consent/initial', { body: ACCEPT });
    assert.equal(denied.response.status, 503, 'an owner without enrollment cannot consent');
    assert.equal(f.count('health_consent_acceptances', other), 0);
    assert.equal((await f.call(other, '/v1/consent/status')).response.status, 200);
    const provision = await f.call(uid, SYNC);
    assert.equal(provision.response.status, 200);
    assert.equal(f.count('cloud_key_issuance', uid), 1);

    // D1 must enforce the configured admission even if an internal caller forgot
    // the ingress stamp, and a forged noncanonical marker must never be enough.
    const malformed = await api.fetch(request(f, '/v1/sync/control', {}, { marker: 'forged' }), f.env);
    assert.equal(malformed.status, 503);
    const unstamped = await api.fetch(request(f, '/v1/sync/control', {}, { marker: null }), f.env);
    assert.equal(unstamped.status, 200);
    const markerOnly = await api.fetch(request(f, '/v1/sync/control', {}), {
      ...f.env, CF07_PUBLIC_FITNESS_ACCESS: undefined,
    });
    assert.equal(markerOnly.status, 503, 'an ingress stamp cannot replace the API configuration');

    f.gateEnv.CF07_PUBLIC_FITNESS_ACCESS = 'disabled';
    assert.equal((await f.call(uid, SYNC)).response.status, 503);
    assert.equal((await f.call(uid, '/v1/sync/control', { body: {} })).response.status, 503);
    assert.equal((await f.call(uid, '/v1/consent/status')).response.status, 200,
      'health-consent status is never contingent on fitness admission');
    await f.withdraw(uid);
    const rights = await f.call(uid, RIGHTS);
    assert.equal(rights.response.status, 200, 'rights export remains possible after withdrawal');
    assert.equal(rights.body.uid, uid);
  } finally { f.close(); }
});

void test('admission revoked after initial admission but before D1 CAS cannot write a receipt', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    await enableFitness(f);
    await f.consent(uid);
    assert.equal((await f.call(uid, SYNC)).response.status, 200);
    seedReplica(f);
    let attestations = 0;
    const sourceGate = f.env.AUTH_GATE;
    const env = {
      ...f.env,
      AUTH_GATE: { fetch: async req => {
        if (new URL(req.url).pathname === PUBLIC_FITNESS_ATTESTATION_PATH
          && ++attestations === 1) {
          f.gateEnv.CF07_PUBLIC_FITNESS_ACCESS = 'disabled';
        }
        return sourceGate.fetch(req);
      } },
    };
    const result = await f.call(uid, '/v1/sync/commit', {
      body: commitBody('batch000000001992'), env,
    });
    assert.equal(result.response.status, 503);
    assert.equal(attestations, 1, 'admission must be checked again just before the write');
    assert.equal(f.count('sync_receipts', uid), 0);
    assert.equal(f.count('sync_documents', uid), 0);
    assert.equal(f.sqlite.prepare('SELECT revision FROM sync_state WHERE uid=?').get(uid).revision, 0);
  } finally { f.close(); }
});

void test('admission revoked after durable D1 CAS suppresses ACK but preserves idempotent receipt recovery', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    await enableFitness(f);
    await f.consent(uid);
    assert.equal((await f.call(uid, SYNC)).response.status, 200);
    seedReplica(f);
    const input = commitBody('batch000000001993');
    const bridged = Object.create(f.db);
    let committed = false;
    bridged.batch = async statements => {
      const result = await f.db.batch(statements);
      if (statements[0]?.sql?.includes('INSERT INTO sync_receipts')) {
        committed = true;
        f.gateEnv.CF07_PUBLIC_FITNESS_ACCESS = 'disabled';
      }
      return result;
    };
    const lost = await f.call(uid, '/v1/sync/commit', {
      body: input, env: { ...f.env, DB: bridged },
    });
    assert.equal(committed, true, 'the source D1 commit really completed');
    assert.equal(lost.response.status, 503, 'no ACK after admission is revoked');
    assert.equal(f.count('sync_receipts', uid), 1, 'never erase a durable write on lost response');
    assert.equal(f.count('sync_documents', uid), 1);
    assert.equal(f.sqlite.prepare('SELECT revision FROM sync_state WHERE uid=?').get(uid).revision, 1);
    assert.equal((await f.call(uid, '/v1/sync/receipt', {
      body: { batchId: input.batchId },
    })).response.status, 503, 'no receipt disclosure while admission is disabled');

    f.gateEnv.CF07_PUBLIC_FITNESS_ACCESS = 'enabled';
    const replay = await f.call(uid, '/v1/sync/commit', { body: input });
    assert.equal(replay.response.status, 200);
    assert.equal(replay.body.replayed, true, 'restore historical receipt without recommit');
    assert.equal(replay.body.revision, 1);
    assert.equal(f.count('sync_receipts', uid), 1);
    assert.equal(f.count('sync_documents', uid), 1);
    const recovered = await f.call(uid, '/v1/sync/receipt', {
      body: { batchId: input.batchId },
    });
    assert.equal(recovered.response.status, 200);
    assert.equal(recovered.body.receipt.revision, 1);
  } finally { f.close(); }
});

void test('independent Recovery sealing after preflight forbids a new D1 commit', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    await enableFitness(f);
    await f.consent(uid);
    assert.equal((await f.call(uid, SYNC)).response.status, 200);
    seedReplica(f);
    const original = f.env.AUTH_GATE;
    let attestations = 0;
    const env = { ...f.env, AUTH_GATE: { fetch: async req => {
      if (new URL(req.url).pathname === PUBLIC_FITNESS_ATTESTATION_PATH
        && ++attestations === 1) {
        f.registry.exec("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1");
      }
      return original.fetch(req);
    } } };
    const stopped = await f.call(uid, '/v1/sync/commit', {
      body: commitBody('batch000000001994'), env,
    });
    assert.equal(stopped.response.status, 503);
    assert.equal(attestations, 1);
    assert.equal(f.count('sync_receipts', uid), 0);
    assert.equal(f.count('sync_documents', uid), 0);
  } finally { f.close(); }
});


void test('admission quota refusal before the SQL commit preserves all pending ciphertext and receipts', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    await enableFitness(f);
    await f.consent(uid);
    assert.equal((await f.call(uid, SYNC)).response.status, 200);
    seedReplica(f);
    let count = 0;
    f.gateEnv.API_RATE_LIMITER = { limit: async () => ({ success: ++count <= 1 }) };
    const input = commitBody('batch000000001995');
    const blocked = await f.call(uid, '/v1/sync/commit', { body: input });
    assert.equal(blocked.response.status, 429);
    assert.deepEqual(blocked.body, { error: 'rate-limited' });
    assert.equal(count, 2, 'initial AuthGate includes admission; pre-CAS check remains independently charged');
    assert.equal(f.count('sync_receipts', uid), 0);
    assert.equal(f.count('sync_documents', uid), 0);
    f.gateEnv.API_RATE_LIMITER = { limit: async () => ({ success: true }) };
    const recovered = await f.call(uid, '/v1/sync/commit', { body: input });
    assert.equal(recovered.response.status, 200);
    assert.equal(recovered.body.replayed, false);
    assert.equal(f.count('sync_receipts', uid), 1);
  } finally { f.close(); }
});

void test('admission quota refusal after the SQL commit is not an ACK and cannot trigger an extra recovery loop', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    await enableFitness(f);
    await f.consent(uid);
    assert.equal((await f.call(uid, SYNC)).response.status, 200);
    seedReplica(f);
    let count = 0;
    f.gateEnv.API_RATE_LIMITER = { limit: async () => ({ success: ++count <= 2 }) };
    const input = commitBody('batch000000001996');
    const blocked = await f.call(uid, '/v1/sync/commit', { body: input });
    assert.equal(blocked.response.status, 429);
    assert.deepEqual(blocked.body, { error: 'rate-limited' });
    assert.equal(count, 3, 'one combined initial proof, one pre-CAS and one post-CAS proof');
    assert.equal(f.count('sync_receipts', uid), 1);
    assert.equal(f.count('sync_documents', uid), 1);
    assert.equal(f.sqlite.prepare('SELECT revision FROM sync_state WHERE uid=?').get(uid).revision, 1);
    f.gateEnv.API_RATE_LIMITER = { limit: async () => ({ success: true }) };
    const resumed = await f.call(uid, '/v1/sync/commit', { body: input });
    assert.equal(resumed.response.status, 200);
    assert.equal(resumed.body.replayed, true);
    assert.equal(f.count('sync_receipts', uid), 1);
    assert.equal(f.count('sync_documents', uid), 1);
  } finally { f.close(); }
});

void test('admission quota on initial consent and key release is fail-closed without losing durable state', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    await enableFitness(f);
    let count = 0;
    f.gateEnv.API_RATE_LIMITER = { limit: async () => ({ success: ++count <= 3 }) };
    const limitedConsent = await f.call(uid, '/v1/consent/initial', { body: ACCEPT });
    assert.equal(limitedConsent.response.status, 429);
    assert.deepEqual(limitedConsent.body, { error: 'rate-limited' });
    assert.equal(f.count('health_consent_acceptances', uid), 1,
      'the prior D1 consent write is durable even though no success was returned');
    f.gateEnv.API_RATE_LIMITER = { limit: async () => ({ success: true }) };
    const status = await f.call(uid, '/v1/consent/status');
    assert.equal(status.response.status, 200);
    assert.equal(status.body.status, 'active');
    assert.equal((await f.call(uid, '/v1/consent/initial', { body: ACCEPT })).response.status, 409);

    count = 0;
    f.gateEnv.API_RATE_LIMITER = { limit: async () => ({ success: ++count <= 2 }) };
    const limitedKey = await f.call(uid, SYNC);
    assert.equal(limitedKey.response.status, 429);
    assert.deepEqual(limitedKey.body, { error: 'rate-limited' });
    assert.equal(f.count('cloud_key_issuance', uid), 1,
      'a persisted key issuance is not a successful ADK disclosure');
    f.gateEnv.API_RATE_LIMITER = { limit: async () => ({ success: true }) };
    const recoveredKey = await f.call(uid, SYNC);
    assert.equal(recoveredKey.response.status, 200);
    assert.equal(recoveredKey.body.format, 'thelogbook-account-data-key');
    assert.equal(f.count('cloud_key_issuance', uid), 1);
  } finally { f.close(); }
});


void test('admission AuthGate budget counts success, replay, and read paths without skipping Recovery', async t => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    await enableFitness(f);
    await f.consent(uid);
    assert.equal((await f.call(uid, SYNC)).response.status, 200);
    seedReplica(f);

    // Instrument the actual private AuthGate quota boundary and both primary
    // D1 adapters. These are service calls/primary-session opens, not billed
    // Cloudflare D1 rows or an end-to-end network latency benchmark.
    let rateChecks = 0;
    let appPrimaryOpens = 0;
    let recoveryPrimaryOpens = 0;
    const originalAppSession = f.db.withSession.bind(f.db);
    const originalRecoverySession = f.recoveryDb.withSession.bind(f.recoveryDb);
    f.gateEnv.API_RATE_LIMITER = {
      limit: async ({ key }) => {
        assert.match(key, /^sync(?:-read)?:[a-f0-9]{64}$/);
        rateChecks += 1;
        return { success: true };
      },
    };
    f.db.withSession = policy => {
      appPrimaryOpens += 1;
      return originalAppSession(policy);
    };
    f.recoveryDb.withSession = policy => {
      recoveryPrimaryOpens += 1;
      return originalRecoverySession(policy);
    };

    const sample = async (label, route, body, expectedRate, expectedRecovery) => {
      rateChecks = 0;
      appPrimaryOpens = 0;
      recoveryPrimaryOpens = 0;
      const result = await f.call(uid, route, { body });
      assert.equal(result.response.status, 200, label);
      assert.equal(rateChecks, expectedRate, label + ': initial admission and session validation share one charged AuthGate call');
      assert.equal(recoveryPrimaryOpens, expectedRecovery,
        label + ': every AuthGate check and both D1 response fences read Recovery');
      assert.ok(appPrimaryOpens >= expectedRate + 2,
        label + ': AuthGate and both runtime sync fences read application D1');
      t.diagnostic(JSON.stringify({
        operation: label,
        authGateQuotaChecks: rateChecks,
        appPrimarySessionOpens: appPrimaryOpens,
        recoveryPrimarySessionOpens: recoveryPrimaryOpens,
      }));
      return result;
    };

    const input = commitBody('batch000000001997');
    const fresh = await sample('fresh-commit', '/v1/sync/commit', input, 3, 9);
    assert.equal(fresh.body.replayed, false);
    assert.equal(f.count('sync_receipts', uid), 1);

    const replay = await sample('idempotent-replay', '/v1/sync/commit', input, 2, 6);
    assert.equal(replay.body.replayed, true);
    assert.equal(f.count('sync_receipts', uid), 1);

    const control = await sample('control-read', '/v1/sync/control', {}, 2, 6);
    assert.equal(control.body.uid, uid);
  } finally { f.close(); }
});


void test('gateway budget includes its own admission before private D1 checks', async t => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    await enableFitness(f);
    await f.consent(uid);
    assert.equal((await f.call(uid, SYNC)).response.status, 200);
    seedReplica(f);
    let charged = 0;
    let recoveryPrimary = 0;
    let d1ServiceCalls = 0;
    const originalRecoverySession = f.recoveryDb.withSession.bind(f.recoveryDb);
    f.gateEnv.API_RATE_LIMITER = {
      limit: async () => { charged += 1; return { success: true }; },
    };
    f.recoveryDb.withSession = policy => {
      recoveryPrimary += 1;
      return originalRecoverySession(policy);
    };
    const gatewayEnv = {
      APP_ORIGIN: ORIGIN,
      D1_API: { fetch: forwarded => {
        d1ServiceCalls += 1;
        return api.fetch(forwarded, f.env);
      } },
    };
    const sample = async (name, route, body, expectedAuth, expectedRecovery) => {
      charged = 0;
      recoveryPrimary = 0;
      d1ServiceCalls = 0;
      // The public caller's forged recheck header must be stripped and
      // replaced only after the independent private preflight.
      const response = await routePublicFitnessFirstPartyApi(
        request(f, route, body, { marker: 'forged' }), gatewayEnv,
      );
      assert.equal(response.status, 200, name);
      assert.equal(charged, expectedAuth, name + ': ingress and D1 quota');
      assert.equal(recoveryPrimary, expectedRecovery, name + ': Recovery primary proofs');
      assert.equal(d1ServiceCalls, 2, name + ': preflight plus actual D1 request');
      t.diagnostic(JSON.stringify({
        operation: name,
        authGateQuotaChecks: charged,
        recoveryPrimarySessionOpens: recoveryPrimary,
        d1ServiceBindingCalls: d1ServiceCalls,
      }));
      return response.json();
    };
    const input = commitBody('batch000000001998');
    const fresh = await sample('gateway-fresh-commit', '/v1/sync/commit', input, 4, 11);
    assert.equal(fresh.replayed, false);
    assert.equal(f.count('sync_receipts', uid), 1);
    const replay = await sample('gateway-idempotent-replay', '/v1/sync/commit', input, 3, 8);
    assert.equal(replay.replayed, true);
    assert.equal(f.count('sync_receipts', uid), 1);
    const control = await sample('gateway-control-read', '/v1/sync/control', {}, 3, 8);
    assert.equal(control.uid, uid);
  } finally { f.close(); }
});


void test('admission session A-B-A rejects the old in-flight cookie before CAS', async () => {
  const f = await createCloudKeyHttpFixture([uid, other]);
  try {
    await enableFitness(f);
    await f.consent(uid);
    assert.equal((await f.call(uid, SYNC)).response.status, 200);
    seedReplica(f);
    const originalA = f.sessions.get(uid);
    const otherOwnerSession = f.sessions.get(other);
    let attestations = 0;
    const sourceGate = f.env.AUTH_GATE;
    const env = {
      ...f.env,
      AUTH_GATE: { fetch: async req => {
        if (new URL(req.url).pathname === PUBLIC_FITNESS_ATTESTATION_PATH
          && ++attestations === 1) {
          f.sqlite.prepare('UPDATE auth_sessions SET revoked_at_ms = ? WHERE uid = ? AND revoked_at_ms IS NULL')
            .run(Date.now(), uid);
          f.sessions.set(uid, otherOwnerSession);
          const freshA = await issueVerifiedSession(f.db, uid);
          const cookies = freshA.setCookies.map(value => value.split(';')[0]).join('; ');
          const csrf = freshA.setCookies[1].split(';')[0].split('=')[1];
          f.sessions.set(uid, { cookies, csrf });
          assert.notEqual(cookies, originalA.cookies,
            'return to the same UID must not reuse the original session');
        }
        return sourceGate.fetch(req);
      } },
    };
    const input = commitBody('batch000000001999');
    const stale = await f.call(uid, '/v1/sync/commit', { body: input, env });
    assert.equal(stale.response.status, 403, 'old in-flight session is revoked before the CAS');
    assert.deepEqual(stale.body, { error: 'access-revoked' },
      'fresh account identity cannot revive a previous HTTP session');
    assert.equal(attestations, 1);
    assert.equal(f.count('sync_receipts', uid), 0);
    assert.equal(f.count('sync_documents', uid), 0);
    const resumed = await f.call(uid, '/v1/sync/commit', { body: input });
    assert.equal(resumed.response.status, 200, 'a new authorized A session may retry safely');
    assert.equal(resumed.body.replayed, false);
    assert.equal(f.count('sync_receipts', uid), 1);
    assert.equal(f.count('sync_documents', uid), 1);
  } finally { f.close(); }
});

void test('combined initial admission requires an explicit AuthGate witness before any D1 sync write', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    await enableFitness(f);
    await f.consent(uid);
    assert.equal((await f.call(uid, SYNC)).response.status, 200);
    seedReplica(f);
    const original = f.env.AUTH_GATE;
    let rechecksSeen = 0;
    f.env.AUTH_GATE = { fetch: async req => {
      if (new URL(req.url).pathname !== '/__internal/authorize') {
        rechecksSeen += 1;
        return original.fetch(req);
      }
      const result = await original.fetch(req);
      const data = await result.json();
      if (data.pilotAdmissionConfirmed === true) delete data.pilotAdmissionConfirmed;
      return Response.json(data, { status: result.status, headers: { 'cache-control': 'no-store' } });
    } };
    const denied = await f.call(uid, '/v1/sync/commit', {
      body: commitBody('batch000000002000'),
    });
    assert.equal(denied.response.status, 503, 'missing initial admission witness cannot become a grant');
    assert.equal(rechecksSeen, 0, 'must stop before any independent pre-CAS attestation');
    assert.equal(f.count('sync_receipts', uid), 0);
    assert.equal(f.count('sync_documents', uid), 0);
  } finally { f.close(); }
});

void test('initial combined admission denies a revoked admission without a downstream D1 operation', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    await enableFitness(f);
    await f.consent(uid);
    assert.equal((await f.call(uid, SYNC)).response.status, 200);
    seedReplica(f);
    const original = f.env.AUTH_GATE;
    let rechecks = 0;
    f.env.AUTH_GATE = { fetch: async req => {
      if (new URL(req.url).pathname === PUBLIC_FITNESS_ATTESTATION_PATH) rechecks += 1;
      return original.fetch(req);
    } };
    f.gateEnv.CF07_PUBLIC_FITNESS_ACCESS = 'disabled';
    const denied = await f.call(uid, '/v1/sync/commit', {
      body: commitBody('batch000000002001'),
    });
    assert.equal(denied.response.status, 503);
    assert.equal(rechecks, 0, 'initial combined proof prevents any later D1 sync work');
    assert.equal(f.count('sync_receipts', uid), 0);
    assert.equal(f.count('sync_documents', uid), 0);
  } finally { f.close(); }
});

void test('combined AuthGate witness remains private, route-scoped and owner-bound', async () => {
  const f = await createCloudKeyHttpFixture([uid, other]);
  try {
    await f.consent(uid);
    await f.consent(other);
    await enableFitness(f);
    const authorize = (owner, route, admissionHeader) => {
      const session = f.sessions.get(owner);
      const headers = {
        origin: ORIGIN, 'x-original-method': 'POST',
        'x-original-route': route, cookie: session.cookies,
        'x-csrf-token': session.csrf,
      };
      if (admissionHeader !== null) headers['x-logbook-private-initial-pilot'] = admissionHeader;
      return f.env.AUTH_GATE.fetch(new Request('https://auth-gate.internal/__internal/authorize', {
        method: 'POST', headers,
      }));
    };
    const ordinary = await authorize(uid, '/v1/sync/control', null);
    assert.equal(ordinary.status, 200);
    assert.equal((await ordinary.json()).pilotAdmissionConfirmed, undefined,
      'ordinary claims must never imply admission');

    const combined = await authorize(uid, '/v1/sync/control', PUBLIC_FITNESS_RECHECK_VALUE);
    assert.equal(combined.status, 200);
    const claims = await combined.json();
    assert.equal(claims.uid, uid);
    assert.equal(claims.pilotAdmissionConfirmed, true,
      'the owner-bound proof is issued by AuthGate and not by the API caller');

    assert.equal((await authorize(uid, '/v1/consent/status', PUBLIC_FITNESS_RECHECK_VALUE)).status, 403,
      'identity/rights routes cannot be relabeled as fitness');
    assert.equal((await authorize(uid, '/v1/sync/control', 'forged')).status, 403,
      'noncanonical private admission header fails closed');
    assert.equal((await authorize(other, '/v1/sync/control', PUBLIC_FITNESS_RECHECK_VALUE)).status, 401,
      'a different, unenrolled Kinde owner cannot obtain the witness');

    f.registry.exec("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1");
    assert.equal((await authorize(uid, '/v1/sync/control', PUBLIC_FITNESS_RECHECK_VALUE)).status, 503,
      'sealed independent Recovery denies the combined witness');
  } finally { f.close(); }
});

void test('admission turned off between initial proof and sync read cannot disclose control data', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    await enableFitness(f);
    await f.consent(uid);
    const db = Object.create(f.db);
    const originalSession = f.db.withSession.bind(f.db);
    let revoked = false;
    db.withSession = policy => {
      if (!revoked) {
        revoked = true;
        f.gateEnv.CF07_PUBLIC_FITNESS_ACCESS = 'disabled';
      }
      return originalSession(policy);
    };
    const denied = await f.call(uid, '/v1/sync/control', {
      body: {}, env: { ...f.env, DB: db },
    });
    assert.equal(revoked, true, 'the revocation happened after the initial AuthGate proof');
    assert.equal(denied.response.status, 503,
      'the post-read admission check must deny a stale control snapshot');
    assert.ok(!JSON.stringify(denied.body).includes(uid),
      'a failed request must not leak the owner-bound control document');
    f.gateEnv.CF07_PUBLIC_FITNESS_ACCESS = 'enabled';
    assert.equal((await f.call(uid, '/v1/sync/control', { body: {} })).response.status, 200);
  } finally { f.close(); }
});

void test('admission attestation aborts private AuthGate proof after disconnect even if service ignores abort', async () => {
  const disconnect = new AbortController();
  let resolveEntered;
  const entered = new Promise(resolve => { resolveEntered = resolve; });
  let calls = 0;
  let privateSignal;
  const env = {
    API_ORIGIN: ORIGIN, CF07_PUBLIC_FITNESS_ACCESS: 'enabled',
    AUTH_GATE: {
      fetch: async request => {
        calls++;
        privateSignal = request.signal;
        resolveEntered();
        return new Promise(() => {}); // Deliberately ignores abort.
      },
    },
  };
  const makeProbe = signal => new Request(ORIGIN + PUBLIC_FITNESS_ATTESTATION_PATH, {
    method: 'POST',
    headers: { origin: ORIGIN, 'x-original-route': '/v1/sync/control' },
    signal,
  });
  const start = Date.now();
  const pending = api.fetch(makeProbe(disconnect.signal), env);
  await entered;
  disconnect.abort();
  const response = await pending;
  assert.equal(response.status, 503, 'abandoned request cannot grant 204');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(privateSignal.aborted, true, 'the private AuthGate request must inherit cancellation');
  assert.ok(Date.now() - start < 3_000, 'must stop before the 10-second AuthGate timeout');
  assert.equal(calls, 1);

  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  const rejected = await api.fetch(makeProbe(alreadyAborted.signal), env);
  assert.equal(rejected.status, 503);
  assert.equal(calls, 1, 'pre-aborted requests do not start private authorization');
});

void test('admission preflight cannot return 204 when client aborts during successful AuthGate response', async () => {
  const disconnect = new AbortController();
  let calls = 0;
  const response = await api.fetch(new Request(ORIGIN + PUBLIC_FITNESS_ATTESTATION_PATH, {
    method: 'POST',
    headers: { origin: ORIGIN, 'x-original-route': '/v1/sync/control' },
    signal: disconnect.signal,
  }), {
    API_ORIGIN: ORIGIN, CF07_PUBLIC_FITNESS_ACCESS: 'enabled',
    AUTH_GATE: {
      fetch: async () => {
        calls++;
        disconnect.abort();
        return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
      },
    },
  });
  assert.equal(response.status, 503, 'disconnect and a 204 response are not a lasting grant');
  assert.equal(calls, 1);
});

void test('retired owner-only v1 admission is refused by every private boundary', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    await enableFitness(f);
    await f.consent(uid);
    const control = marker => api.fetch(request(f, '/v1/sync/control', {}, { marker }), f.env);
    assert.equal((await control(PUBLIC_FITNESS_RECHECK_VALUE)).status, 200);
    assert.equal((await control('v1')).status, 503);

    const session = f.sessions.get(uid);
    const headers = { origin: ORIGIN, cookie: session.cookies, 'x-csrf-token': session.csrf,
      'x-original-method': 'POST', 'x-original-route': '/v1/sync/control' };
    const retired = '/__internal/pilot-authorize';
    assert.equal((await api.fetch(new Request(ORIGIN + retired, { method: 'POST', headers }), f.env)).status, 404);
    const gate = (path, extra = {}) => f.env.AUTH_GATE.fetch(new Request('https://auth-gate.internal' + path,
      { method: 'POST', headers: { ...headers, ...extra } }));
    assert.equal((await gate(PUBLIC_FITNESS_ATTESTATION_PATH)).status, 204);
    assert.equal((await gate(retired)).status, 404);
    assert.equal((await gate('/__internal/authorize', { 'x-logbook-private-initial-pilot': 'v1' })).status, 403);

    // A leftover setting closes fitness on either Worker, even next to v2
    // or without a stamp. Rights remain available.
    const digest = createHash('sha256').update('thelogbook:pilot-owner:v1:' + uid).digest('hex');
    for (const leftover of [{ CF07_PILOT_ACCESS: 'enabled' }, { CF07_PILOT_OWNER_SHA256: digest }]) {
      for (const target of [f.gateEnv, f.env]) {
        Object.assign(target, leftover);
        for (const marker of [PUBLIC_FITNESS_RECHECK_VALUE, 'v1', null]) assert.equal((await control(marker)).status, 503);
        assert.equal((await f.call(uid, '/v1/consent/status')).response.status, 200);
        delete target[Object.keys(leftover)[0]];
      }
      const pilotOnly = { ...f.env, ...leftover, CF07_PUBLIC_FITNESS_ACCESS: undefined };
      assert.equal((await f.call(uid, '/v1/sync/control', { body: {}, env: pilotOnly })).response.status, 503);
    }
    assert.equal((await control(null)).status, 200);
  } finally { f.close(); }
});

void test('public admission supports distinct verified Kinde owners without pilot digests; mixed rollout and revocation fail closed', async () => {
  const issuer = 'https://synthetic-kinde.example';
  const subjects = ['kp_public_fitness_a', 'kp_public_fitness_b'];
  const owners = await Promise.all(subjects.map(subject => deriveKindeOwnerId(issuer, subject)));
  const [ownerA, ownerB] = owners;
  const key = await crypto.subtle.importKey('raw', new Uint8Array(32).fill(13), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const enroll = createKindeErasureTargetWriter(createKindeErasureTargetCodec({ issuer, keyId: 'fixture-v1', key }));
  const f = await createCloudKeyHttpFixture(owners);
  try {
    const seen = [];
    const gateway = {
      APP_ORIGIN: ORIGIN,
      D1_API: { fetch: req => { seen.push(new URL(req.url).pathname); return api.fetch(req, f.env); } },
    };
    const through = (owner, route, body, overrides = {}) => {
      const session = f.sessions.get(owner);
      return routePublicFitnessFirstPartyApi(new Request(ORIGIN + route, {
        method: 'POST', headers: {
          origin: ORIGIN, cookie: session.cookies, 'x-csrf-token': session.csrf,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...overrides,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), gateway);
    };
    // Leftover owner-only settings neither admit anyone nor stand in for v2.
    Object.assign(f.gateEnv, {
      CF07_PILOT_ACCESS: 'enabled',
      CF07_PILOT_OWNER_SHA256: createHash('sha256').update('thelogbook:pilot-owner:v1:' + ownerA).digest('hex'),
      CF08_IDENTITY_RECOVERY_FENCE: 'enabled', CF06_RECOVERY_GENERATION: '2', RECOVERY_DB: f.recoveryDb,
    });
    f.env.CF07_PILOT_ACCESS = 'enabled';
    assert.equal((await through(ownerA, '/v1/consent/initial', ACCEPT)).status, 503);
    assert.deepEqual(seen, [PUBLIC_FITNESS_ATTESTATION_PATH]);
    assert.equal(f.count('health_consent_acceptances', ownerA), 0);
    delete f.gateEnv.CF07_PILOT_ACCESS;
    delete f.gateEnv.CF07_PILOT_OWNER_SHA256;
    delete f.env.CF07_PILOT_ACCESS;
    f.env.CF07_PUBLIC_FITNESS_ACCESS = 'enabled';
    assert.equal((await through(ownerA, '/v1/consent/initial', ACCEPT)).status, 503);
    f.gateEnv.CF07_PUBLIC_FITNESS_ACCESS = 'enabled';
    assert.equal((await through(ownerA, '/v1/consent/initial', ACCEPT)).status, 401,
      'a verified session without an enrolled erasure target cannot start health consent');
    assert.equal(f.count('health_consent_acceptances', ownerA), 0);
    await enroll(f.db, { uid: ownerA, subject: subjects[0], authEpoch: 1 });
    assert.equal((await through(ownerB, '/v1/consent/initial', ACCEPT)).status, 401,
      'another owner cannot borrow the first erasure enrollment');
    assert.equal(f.count('health_consent_acceptances', ownerB), 0);
    await enroll(f.db, { uid: ownerB, subject: subjects[1], authEpoch: 1 });
    assert.equal((await through(ownerA, '/v1/sync/control', {})).status, 401,
      'public admission still requires active consent');
    assert.equal((await through(ownerA, '/v1/consent/initial', ACCEPT, { 'x-csrf-token': 'invalid' })).status, 403);
    assert.equal((await through(ownerA, '/v1/consent/initial', ACCEPT, { cookie: '' })).status, 401);
    for (const owner of owners) {
      const consent = await through(owner, '/v1/consent/initial', ACCEPT, {
        [CANDIDATE_PILOT_RECHECK_HEADER]: 'v1',
      });
      assert.equal(consent.status, 200);
      const key = await through(owner, SYNC);
      assert.equal(key.status, 200);
      assert.equal((await key.json()).uid, owner);
      const control = await through(owner, '/v1/sync/control', {});
      assert.equal(control.status, 200);
      assert.equal((await control.json()).uid, owner);
      assert.equal(f.count('cloud_key_issuance', owner), 1);
    }
    // A configured v2 private API cannot bypass admission when unstamped.
    f.gateEnv.CF07_PUBLIC_FITNESS_ACCESS = 'disabled';
    assert.equal((await f.call(ownerA, '/v1/sync/control', { body: {} })).response.status, 503);
    f.gateEnv.CF07_PUBLIC_FITNESS_ACCESS = 'enabled';
    f.registry.prepare('INSERT INTO recovery_account_erasure_denials (uid,intent_digest) VALUES (?,?)')
      .run(ownerA, '9'.repeat(64));
    assert.equal((await through(ownerA, SYNC)).status, 503);
    assert.equal((await through(ownerB, '/v1/sync/control', {})).status, 200);
    f.registry.exec("UPDATE recovery_control SET mode='open',generation=3 WHERE singleton=1");
    assert.equal((await through(ownerB, '/v1/sync/control', {})).status, 503);
  } finally { f.close(); }
});

void test('public fitness cannot renew the generation of an already authorized API request', async () => {
  const issuer = 'https://synthetic-kinde.example';
  const subject = 'kp_public_recovery_transition';
  const owner = await deriveKindeOwnerId(issuer, subject);
  const key = await crypto.subtle.importKey('raw', new Uint8Array(32).fill(13), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const enroll = createKindeErasureTargetWriter(createKindeErasureTargetCodec({ issuer, keyId: 'fixture-v1', key }));
  const f = await createCloudKeyHttpFixture([owner]);
  try {
    Object.assign(f.gateEnv, {
      CF07_PUBLIC_FITNESS_ACCESS: 'enabled', CF08_IDENTITY_RECOVERY_FENCE: 'enabled',
      CF06_RECOVERY_GENERATION: '2', RECOVERY_DB: f.recoveryDb,
    });
    f.env.CF07_PUBLIC_FITNESS_ACCESS = 'enabled';
    await enroll(f.db, { uid: owner, subject, authEpoch: 1 });
    const original = f.env.AUTH_GATE;
    const generationHeader = 'x-logbook-private-recovery-generation';
    const crossed = async (route, body) => {
      let switched = false;
      const before = Number(f.gateEnv.CF06_RECOVERY_GENERATION);
      const env = { ...f.env, AUTH_GATE: { async fetch(req) {
        const response = await original.fetch(req);
        if (!switched && new URL(req.url).pathname === '/__internal/authorize' && response.status === 200) {
          assert.equal(response.headers.get(generationHeader), String(before));
          f.registry.exec(`UPDATE recovery_control SET mode='sealed',generation=${before + 1} WHERE singleton=1`);
          f.registry.exec(`UPDATE recovery_control SET mode='open',generation=${before + 2} WHERE singleton=1`);
          f.gateEnv.CF06_RECOVERY_GENERATION = String(before + 2);
          switched = true;
        }
        return response;
      } } };
      const result = await f.call(owner, route, { body, env });
      assert.equal(switched, true, route + ': must cross the actual successful AuthGate response');
      assert.equal(result.response.status, 503, route);
      assert.equal(result.response.headers.has(generationHeader), false);
    };

    // A previous private version without the witness, and malformed or
    // ambiguous witnesses, cannot authorize a configured public API.
    for (const value of [null, '02', '2, 4', '9007199254740992']) {
      const env = { ...f.env, AUTH_GATE: { async fetch(req) {
        const response = await original.fetch(req);
        assert.equal(response.status, 200);
        if (value === null) response.headers.delete(generationHeader);
        else response.headers.set(generationHeader, value);
        return response;
      } } };
      assert.equal((await f.call(owner, '/v1/consent/status', { env })).response.status, 503);
    }
    await crossed('/v1/consent/status');
    await crossed('/v1/consent/initial', ACCEPT);
    assert.equal(f.count('health_consent_acceptances', owner), 0);
    assert.equal(f.registry.prepare('SELECT COUNT(*) AS n FROM recovery_owner_fences').get().n, 0);
    await f.consent(owner);

    await crossed('/v1/consent/status');
    await crossed(SYNC);
    assert.equal(f.count('cloud_key_issuance', owner), 0);
    const issued = await f.call(owner, SYNC);
    assert.equal(issued.response.status, 200);
    assert.equal(issued.response.headers.has(generationHeader), false);
    seedReplica(f, owner);

    const batch = commitBody('batch000000009901');
    await crossed('/v1/sync/commit', batch);
    assert.equal(f.count('sync_receipts', owner), 0);
    assert.equal(f.count('sync_documents', owner), 0);
    const committed = await f.call(owner, '/v1/sync/commit', { body: batch });
    assert.equal(committed.response.status, 200);
    assert.equal(committed.response.headers.has(generationHeader), false);
    assert.equal(f.count('sync_receipts', owner), 1);

    await crossed('/v1/consent/withdraw', { action: 'withdraw', expectedRevision: 1, confirmsErasure: true });
    assert.equal(f.count('health_erasure_jobs', owner), 0);
    assert.equal(f.registry.prepare('SELECT status FROM recovery_owner_fences WHERE uid=?').get(owner).status, 'active');
    await f.withdraw(owner);
    await crossed('/v1/consent/status');
    await crossed(RIGHTS);
    await crossed('/v1/rights/scan', { after: null, expectedRevision: null });
    assert.equal((await f.call(owner, RIGHTS)).response.status, 200);
    assert.equal((await f.call(owner, '/v1/rights/scan', { body: { after: null, expectedRevision: null } })).response.status, 200);
    assert.equal(f.count('sync_receipts', owner), 1);
  } finally { f.close(); }
});

void test('current application D1 denies accepted erasure decisions after isolated Recovery record loss', async (t) => {
  const issuer = 'https://synthetic-kinde.example';
  const subjects = ['kp_single_registry_loss_health', 'kp_single_registry_loss_account', 'kp_single_registry_loss_control'];
  const owners = await Promise.all(subjects.map(subject => deriveKindeOwnerId(issuer, subject)));
  const [healthOwner, accountOwner, unaffectedOwner] = owners;
  const key = await crypto.subtle.importKey('raw', new Uint8Array(32).fill(13), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const enroll = createKindeErasureTargetWriter(createKindeErasureTargetCodec({ issuer, keyId: 'fixture-v1', key }));
  const f = await createCloudKeyHttpFixture(owners);
  const dir = mkdtempSync(join(tmpdir(), 'logbook-cf08-single-registry-loss-'));
  const batch = commitBody('batch000000009902');
  let older;
  t.after(() => {
    older?.close();
    f.close();
    rmSync(dir, { recursive: true, force: true });
  });

  Object.assign(f.gateEnv, {
    CF07_PUBLIC_FITNESS_ACCESS: 'enabled', CF08_IDENTITY_RECOVERY_FENCE: 'enabled',
    CF06_RECOVERY_GENERATION: '2', RECOVERY_DB: f.recoveryDb,
  });
  f.env.CF07_PUBLIC_FITNESS_ACCESS = 'enabled';
  for (const [i, owner] of owners.entries()) {
    await enroll(f.db, { uid: owner, subject: subjects[i], authEpoch: 1 });
    await f.consent(owner);
    assert.equal((await f.call(owner, SYNC)).response.status, 200);
    seedReplica(f, owner);
    assert.equal((await f.call(owner, '/v1/sync/control', { body: {} })).response.status, 200);
  }

  // This is a fault model confined to synthetic SQLite, not a supported
  // restore procedure. The old registry passes the unchanged pin and has
  // valid active owner floors, so a denial cannot rely on its corruption.
  const snapshot = join(dir, 'before-decisions.sqlite');
  f.registry.prepare('VACUUM INTO ?').run(snapshot);
  await f.withdraw(healthOwner);
  const token = f.sessions.get(accountOwner).cookies.split('; ')[0].split('=')[1];
  const sessionHash = createHash('sha256').update(token).digest('hex');
  const intent = await recordKindeAccountErasureIntent(f.db, {
    uid: accountOwner, authEpoch: 1, sessionHash, receiptHash: 'a'.repeat(64),
    authenticatedAtMs: Math.floor(Date.now() / 1000) * 1000,
  });
  assert.ok(intent);
  assert.equal(await acceptKindeAccountErasure(f.db, f.recoveryDb, intent, 2), true);
  assert.equal(f.sqlite.prepare('SELECT status FROM sync_subjects WHERE uid=?').get(healthOwner).status, 'withdrawn');
  assert.equal(f.sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(accountOwner).status, 'disabled');
  assert.equal(f.count('health_erasure_jobs', healthOwner), 1);
  assert.equal(f.count('kinde_account_erasure_requests', accountOwner), 1);

  older = new DatabaseSync(snapshot, { readOnly: true });
  assert.equal(older.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  const staleRecovery = new D1(older);
  assert.equal(await requireIndependentAccountAccess(staleRecovery, accountOwner, 2), 2);
  assert.equal(older.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials').get().n, 0);
  assert.equal(older.prepare('SELECT status FROM recovery_owner_fences WHERE uid=?').get(healthOwner).status, 'active');
  f.env.RECOVERY_DB = staleRecovery;
  f.gateEnv.RECOVERY_DB = staleRecovery;

  for (const owner of [healthOwner, accountOwner]) {
    const keyRead = await f.call(owner, SYNC);
    assert.ok([401, 403, 503].includes(keyRead.response.status), 'a stale registry cannot authorize a key');
    const control = await f.call(owner, '/v1/sync/control', { body: {} });
    assert.ok([401, 403, 503].includes(control.response.status), 'a stale registry cannot authorize sync');
    const write = await f.call(owner, '/v1/sync/commit', { body: batch });
    assert.ok([401, 403, 503].includes(write.response.status), 'a stale registry cannot authorize a write');
    assert.equal(f.count('sync_receipts', owner), 0);
    assert.equal(f.count('sync_documents', owner), 0);
    assert.equal(f.count('cloud_key_issuance', owner), 1);
    assert.equal(f.count('health_consent_acceptances', owner), 1);
  }
  await assert.rejects(issueVerifiedSession(f.db, accountOwner), /session-issuance-unavailable/);
  assert.equal((await f.call(unaffectedOwner, SYNC)).response.status, 200);
  assert.equal((await f.call(unaffectedOwner, '/v1/sync/control', { body: {} })).response.status, 200);
  // The exact same batch must be valid for an unaffected owner, otherwise
  // a malformed payload could make every negative assertion pass vacuously.
  assert.equal((await f.call(unaffectedOwner, '/v1/sync/commit', { body: batch })).response.status, 200);
  assert.equal(f.count('sync_receipts', unaffectedOwner), 1);
  assert.equal(f.count('sync_documents', unaffectedOwner), batch.documents.length);
  assert.equal(f.sqlite.prepare('SELECT status FROM sync_subjects WHERE uid=?').get(healthOwner).status, 'withdrawn');
  assert.equal(f.sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(accountOwner).status, 'disabled');
  assert.equal(f.count('kinde_account_erasure_requests', accountOwner), 1);
  assert.equal(f.count('health_erasure_jobs', healthOwner), 1);
  // A separate preexisting test preserves the counterexample when there is
  // no current witness. This test proves neither two-database loss recovery
  // nor safety inside the incomplete cross-D1 decision interval.
});

void test('fitness v2 preserves an independent erasure block and can reconcile a rejected application commit', async (t) => {
  const issuer = 'https://synthetic-kinde.example';
  const subjects = ['kp_pending_health', 'kp_pending_account', 'kp_pending_control'];
  const owners = await Promise.all(subjects.map(subject => deriveKindeOwnerId(issuer, subject)));
  const [healthOwner, accountOwner, unaffectedOwner] = owners;
  const key = await crypto.subtle.importKey('raw', new Uint8Array(32).fill(13), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const enroll = createKindeErasureTargetWriter(createKindeErasureTargetCodec({ issuer, keyId: 'fixture-v1', key }));
  const f = await createCloudKeyHttpFixture(owners);
  t.after(() => f.close());

  Object.assign(f.gateEnv, {
    CF07_PUBLIC_FITNESS_ACCESS: 'enabled', CF08_IDENTITY_RECOVERY_FENCE: 'enabled',
    CF06_RECOVERY_GENERATION: '2', RECOVERY_DB: f.recoveryDb,
  });
  f.env.CF07_PUBLIC_FITNESS_ACCESS = 'enabled';
  const gateway = {
    APP_ORIGIN: ORIGIN,
    D1_API: { fetch: request => api.fetch(request, f.env) },
  };
  function through(owner, route, body) {
    const session = f.sessions.get(owner);
    return routePublicFitnessFirstPartyApi(new Request(ORIGIN + route, {
      method: 'POST',
      headers: {
        origin: ORIGIN, 'sec-fetch-site': 'same-origin',
        cookie: session.cookies, 'x-csrf-token': session.csrf,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), gateway);
  }
  for (const [i, owner] of owners.entries()) {
    await enroll(f.db, { uid: owner, subject: subjects[i], authEpoch: 1 });
    assert.equal((await through(owner, '/v1/consent/initial', ACCEPT)).status, 200);
    assert.equal((await through(owner, SYNC)).status, 200);
    assert.equal((await through(owner, '/v1/sync/control', {})).status, 200);
    seedReplica(f, owner);
  }

  const dir = mkdtempSync(join(tmpdir(), 'logbook-cf08-interrupted-health-'));
  const beforeWithdrawal = join(dir, 'before-withdrawal.sqlite');
  f.registry.prepare('VACUUM INTO ?').run(beforeWithdrawal);
  const earlierRegistry = new DatabaseSync(beforeWithdrawal, { readOnly: true });
  t.after(() => {
    earlierRegistry.close();
    rmSync(dir, { recursive: true, force: true });
  });

  f.sqlite.exec(`
    CREATE TRIGGER synthetic_reject_health_job BEFORE INSERT ON health_erasure_jobs
      BEGIN SELECT RAISE(ABORT, 'synthetic health commit failure'); END;
    CREATE TRIGGER synthetic_reject_account_request BEFORE INSERT ON kinde_account_erasure_requests
      BEGIN SELECT RAISE(ABORT, 'synthetic account commit failure'); END;
  `);
  const withdrawal = { action: 'withdraw', expectedRevision: 1, confirmsErasure: true };
  const failedWithdrawal = await through(healthOwner, '/v1/consent/withdraw', withdrawal);
  assert.equal(failedWithdrawal.status, 503);
  assert.equal('deletionStatus' in await failedWithdrawal.json(), false);
  assert.equal(f.count('health_erasure_jobs', healthOwner), 0);
  assert.equal(f.sqlite.prepare('SELECT status FROM sync_subjects WHERE uid=?').get(healthOwner).status, 'withdrawn');
  assert.equal(f.registry.prepare('SELECT status FROM recovery_owner_fences WHERE uid=?').get(healthOwner).status, 'blocked');

  const token = f.sessions.get(accountOwner).cookies.split('; ')[0].split('=')[1];
  const intent = await recordKindeAccountErasureIntent(f.db, {
    uid: accountOwner, authEpoch: 1, sessionHash: createHash('sha256').update(token).digest('hex'),
    receiptHash: 'b'.repeat(64), authenticatedAtMs: Math.floor(Date.now() / 1000) * 1000,
  });
  assert.ok(intent);
  await assert.rejects(acceptKindeAccountErasure(f.db, f.recoveryDb, intent, 2), /kinde-erasure-request-unavailable/);
  assert.equal(f.count('kinde_account_erasure_intents', accountOwner), 1);
  assert.equal(f.count('kinde_account_erasure_requests', accountOwner), 0);
  assert.equal(f.sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(accountOwner).status, 'active');
  assert.equal(f.registry.prepare('SELECT COUNT(*) AS n FROM recovery_account_erasure_denials WHERE uid=?')
    .get(accountOwner).n, 1);

  const batch = commitBody('batch000000009903');
  for (const owner of [healthOwner, accountOwner]) {
    const denied = owner === healthOwner ? 401 : 503;
    assert.equal((await through(owner, SYNC)).status, denied);
    assert.equal((await through(owner, '/v1/sync/control', {})).status, denied);
    assert.equal((await through(owner, '/v1/sync/commit', batch)).status, denied);
    assert.equal(f.count('cloud_key_issuance', owner), 1);
    assert.equal(f.count('sync_documents', owner), 0);
    assert.equal(f.count('sync_receipts', owner), 0);
  }
  assert.equal((await through(unaffectedOwner, '/v1/sync/commit', batch)).status, 200);
  assert.equal(f.count('sync_receipts', unaffectedOwner), 1);

  assert.equal(earlierRegistry.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  const earlierRecovery = new D1(earlierRegistry);
  assert.equal(await requireIndependentAccountAccess(earlierRecovery, healthOwner, 2), 2);
  f.env.RECOVERY_DB = earlierRecovery;
  f.gateEnv.RECOVERY_DB = earlierRecovery;
  try {
    for (const [route, body] of [[SYNC], ['/v1/sync/control', {}], ['/v1/sync/commit', batch]]) {
      assert.ok([401, 403, 503].includes((await through(healthOwner, route, body)).status), route);
    }
    assert.equal((await through(healthOwner, '/v1/consent/status')).status, 503);
    assert.ok([401, 403, 503].includes((await through(healthOwner, RIGHTS)).status));
    assert.equal(f.count('health_erasure_jobs', healthOwner), 0);
    assert.equal(f.count('sync_documents', healthOwner), 0);
    assert.equal(f.count('sync_receipts', healthOwner), 0);
    assert.equal((await through(unaffectedOwner, '/v1/sync/control', {})).status, 200);
  } finally {
    f.env.RECOVERY_DB = f.recoveryDb;
    f.gateEnv.RECOVERY_DB = f.recoveryDb;
  }

  f.sqlite.exec('DROP TRIGGER synthetic_reject_health_job; DROP TRIGGER synthetic_reject_account_request;');
  f.env.CF07_PUBLIC_FITNESS_ACCESS = 'disabled';
  f.gateEnv.CF07_PUBLIC_FITNESS_ACCESS = 'disabled';
  assert.equal((await through(unaffectedOwner, '/v1/sync/control', {})).status, 503);
  const retried = await through(healthOwner, '/v1/consent/withdraw', withdrawal);
  assert.equal(retried.status, 200);
  assert.equal((await retried.json()).deletionStatus, 'pending');
  assert.equal(await acceptKindeAccountErasure(f.db, f.recoveryDb, intent, 2), true);
  assert.equal(f.count('health_erasure_jobs', healthOwner), 1);
  assert.equal(f.count('kinde_account_erasure_intents', accountOwner), 1);
  assert.equal(f.count('kinde_account_erasure_requests', accountOwner), 1);
  assert.equal(f.sqlite.prepare('SELECT status FROM sync_subjects WHERE uid=?').get(healthOwner).status, 'withdrawn');
  assert.equal(f.sqlite.prepare('SELECT status FROM auth_principals WHERE uid=?').get(accountOwner).status, 'disabled');
});
