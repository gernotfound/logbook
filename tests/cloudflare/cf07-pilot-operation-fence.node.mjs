import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import api from '../../cloudflare/api/worker.mjs';
import { issueVerifiedSession } from '../../cloudflare/auth/session-issuer.mjs';
import { routePilotAdmittedFirstPartyApi } from '../../cloudflare/first-party-api-candidate.mjs';
import { CANDIDATE_PILOT_ATTESTATION_PATH, CANDIDATE_PILOT_RECHECK_HEADER, CANDIDATE_PILOT_RECHECK_VALUE } from '../../cloudflare/api-route-policy.mjs';
import { attempt, replica } from './cf02-documents-fixture.mjs';
import { createCloudKeyHttpFixture, ORIGIN, SYNC, RIGHTS, ACCEPT } from './cloud-key-http-fixture.mjs';

const uid = 'k_' + 'P'.repeat(43);
const other = 'k_' + 'Q'.repeat(43);

function enablePilot(f) {
  const digest = createHash('sha256').update('thelogbook:pilot-owner:v1:' + uid).digest('hex');
  Object.assign(f.gateEnv, {
    CF07_PILOT_ACCESS: 'enabled', CF07_PILOT_OWNER_SHA256: digest,
    CF08_IDENTITY_RECOVERY_FENCE: 'enabled',
    CF06_RECOVERY_GENERATION: '2', RECOVERY_DB: f.recoveryDb,
  });
  f.env.CF07_PILOT_ACCESS = 'enabled';
}

function seedReplica(f) {
  const now = Date.now();
  f.sqlite.prepare(`INSERT INTO sync_replicas (
    uid, slot, replica_id, generation, lease_until_ms, checkpoint_at_ms,
    checkpoint_clock_json, last_seq, status
  ) VALUES (?,?,?,?,?,?,?,?,?)`).run(
    uid, replica.slot, replica.replicaId, replica.generation,
    now + 86_400_000, now, '{}', 0, 'active',
  );
}

function commitBody(batchId = 'batch000000001991') {
  return { ...attempt(batchId), expectedFenceEpoch: 1 };
}

function request(f, route, body, { marker = CANDIDATE_PILOT_RECHECK_VALUE } = {}) {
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

void test('pilot operation fence isolates one Kinde UID while preserving rights after revocation', async () => {
  const f = await createCloudKeyHttpFixture([uid, other]);
  try {
    enablePilot(f);
    await f.consent(uid);
    const denied = await f.call(other, '/v1/consent/initial', { body: ACCEPT });
    assert.equal(denied.response.status, 503, 'wrong server-derived UID cannot consent');
    assert.equal(f.count('health_consent_acceptances', other), 0);
    assert.equal((await f.call(other, '/v1/consent/status')).response.status, 200);
    const provision = await f.call(uid, SYNC);
    assert.equal(provision.response.status, 200);
    assert.equal(f.count('cloud_key_issuance', uid), 1);

    // D1 must enforce the configured pilot even if an internal caller forgot
    // the ingress stamp, and a forged noncanonical marker must never be enough.
    const malformed = await api.fetch(request(f, '/v1/sync/control', {}, { marker: 'forged' }), f.env);
    assert.equal(malformed.status, 503);
    const unstamped = await api.fetch(request(f, '/v1/sync/control', {}, { marker: null }), f.env);
    assert.equal(unstamped.status, 200);
    const markerOnly = await api.fetch(request(f, '/v1/sync/control', {}), {
      ...f.env, CF07_PILOT_ACCESS: undefined,
    });
    assert.equal(markerOnly.status, 200, 'a real ingress stamp still requires an AuthGate proof');

    f.gateEnv.CF07_PILOT_ACCESS = 'disabled';
    assert.equal((await f.call(uid, SYNC)).response.status, 503);
    assert.equal((await f.call(uid, '/v1/sync/control', { body: {} })).response.status, 503);
    assert.equal((await f.call(uid, '/v1/consent/status')).response.status, 200,
      'health-consent status is never contingent on pilot admission');
    await f.withdraw(uid);
    const rights = await f.call(uid, RIGHTS);
    assert.equal(rights.response.status, 200, 'rights export remains possible after withdrawal');
    assert.equal(rights.body.uid, uid);
  } finally { f.close(); }
});

void test('pilot revoked after initial admission but before D1 CAS cannot write a receipt', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    enablePilot(f);
    await f.consent(uid);
    assert.equal((await f.call(uid, SYNC)).response.status, 200);
    seedReplica(f);
    let attestations = 0;
    const sourceGate = f.env.AUTH_GATE;
    const env = {
      ...f.env,
      AUTH_GATE: { fetch: async req => {
        if (new URL(req.url).pathname === CANDIDATE_PILOT_ATTESTATION_PATH
          && ++attestations === 1) {
          f.gateEnv.CF07_PILOT_ACCESS = 'disabled';
        }
        return sourceGate.fetch(req);
      } },
    };
    const result = await f.call(uid, '/v1/sync/commit', {
      body: commitBody('batch000000001992'), env,
    });
    assert.equal(result.response.status, 503);
    assert.equal(attestations, 1, 'pilot must be checked again just before the write');
    assert.equal(f.count('sync_receipts', uid), 0);
    assert.equal(f.count('sync_documents', uid), 0);
    assert.equal(f.sqlite.prepare('SELECT revision FROM sync_state WHERE uid=?').get(uid).revision, 0);
  } finally { f.close(); }
});

void test('pilot revoked after durable D1 CAS suppresses ACK but preserves idempotent receipt recovery', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    enablePilot(f);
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
        f.gateEnv.CF07_PILOT_ACCESS = 'disabled';
      }
      return result;
    };
    const lost = await f.call(uid, '/v1/sync/commit', {
      body: input, env: { ...f.env, DB: bridged },
    });
    assert.equal(committed, true, 'the source D1 commit really completed');
    assert.equal(lost.response.status, 503, 'no ACK after pilot permission is revoked');
    assert.equal(f.count('sync_receipts', uid), 1, 'never erase a durable write on lost response');
    assert.equal(f.count('sync_documents', uid), 1);
    assert.equal(f.sqlite.prepare('SELECT revision FROM sync_state WHERE uid=?').get(uid).revision, 1);
    assert.equal((await f.call(uid, '/v1/sync/receipt', {
      body: { batchId: input.batchId },
    })).response.status, 503, 'no receipt disclosure while pilot permission is disabled');

    f.gateEnv.CF07_PILOT_ACCESS = 'enabled';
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
    enablePilot(f);
    await f.consent(uid);
    assert.equal((await f.call(uid, SYNC)).response.status, 200);
    seedReplica(f);
    const original = f.env.AUTH_GATE;
    let attestations = 0;
    const env = { ...f.env, AUTH_GATE: { fetch: async req => {
      if (new URL(req.url).pathname === CANDIDATE_PILOT_ATTESTATION_PATH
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


void test('pilot quota refusal before the SQL commit preserves all pending ciphertext and receipts', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    enablePilot(f);
    await f.consent(uid);
    assert.equal((await f.call(uid, SYNC)).response.status, 200);
    seedReplica(f);
    let count = 0;
    f.gateEnv.API_RATE_LIMITER = { limit: async () => ({ success: ++count <= 1 }) };
    const input = commitBody('batch000000001995');
    const blocked = await f.call(uid, '/v1/sync/commit', { body: input });
    assert.equal(blocked.response.status, 429);
    assert.deepEqual(blocked.body, { error: 'rate-limited' });
    assert.equal(count, 2, 'initial AuthGate includes pilot; pre-CAS check remains independently charged');
    assert.equal(f.count('sync_receipts', uid), 0);
    assert.equal(f.count('sync_documents', uid), 0);
    f.gateEnv.API_RATE_LIMITER = { limit: async () => ({ success: true }) };
    const recovered = await f.call(uid, '/v1/sync/commit', { body: input });
    assert.equal(recovered.response.status, 200);
    assert.equal(recovered.body.replayed, false);
    assert.equal(f.count('sync_receipts', uid), 1);
  } finally { f.close(); }
});

void test('pilot quota refusal after the SQL commit is not an ACK and cannot trigger an extra recovery loop', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    enablePilot(f);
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

void test('pilot quota on initial consent and key release is fail-closed without losing durable state', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    enablePilot(f);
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


void test('pilot AuthGate budget counts success, replay, and read paths without skipping Recovery', async t => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    enablePilot(f);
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
        assert.match(key, /^sync:[a-f0-9]{64}$/);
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
      assert.equal(rateChecks, expectedRate, label + ': initial pilot and session validation share one charged AuthGate call');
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
    const fresh = await sample('fresh-commit', '/v1/sync/commit', input, 3, 8);
    assert.equal(fresh.body.replayed, false);
    assert.equal(f.count('sync_receipts', uid), 1);

    const replay = await sample('idempotent-replay', '/v1/sync/commit', input, 2, 6);
    assert.equal(replay.body.replayed, true);
    assert.equal(f.count('sync_receipts', uid), 1);

    const control = await sample('control-read', '/v1/sync/control', {}, 2, 6);
    assert.equal(control.body.uid, uid);
  } finally { f.close(); }
});


void test('future pilot gateway budget includes its own admission before private D1 checks', async t => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    enablePilot(f);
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
      // replaced only after the independent private pilot preflight.
      const response = await routePilotAdmittedFirstPartyApi(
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
    const fresh = await sample('gateway-fresh-commit', '/v1/sync/commit', input, 4, 10);
    assert.equal(fresh.replayed, false);
    assert.equal(f.count('sync_receipts', uid), 1);
    const replay = await sample('gateway-idempotent-replay', '/v1/sync/commit', input, 3, 8);
    assert.equal(replay.replayed, true);
    assert.equal(f.count('sync_receipts', uid), 1);
    const control = await sample('gateway-control-read', '/v1/sync/control', {}, 3, 8);
    assert.equal(control.uid, uid);
  } finally { f.close(); }
});


void test('pilot session A-B-A rejects the old in-flight cookie before CAS', async () => {
  const f = await createCloudKeyHttpFixture([uid, other]);
  try {
    enablePilot(f);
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
        if (new URL(req.url).pathname === CANDIDATE_PILOT_ATTESTATION_PATH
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

void test('combined initial pilot requires an explicit AuthGate witness before any D1 sync write', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    enablePilot(f);
    await f.consent(uid);
    assert.equal((await f.call(uid, SYNC)).response.status, 200);
    seedReplica(f);
    const original = f.env.AUTH_GATE;
    let pilotChecks = 0;
    f.env.AUTH_GATE = { fetch: async req => {
      if (new URL(req.url).pathname !== '/__internal/authorize') {
        pilotChecks += 1;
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
    assert.equal(denied.response.status, 503, 'missing initial pilot witness cannot become a grant');
    assert.equal(pilotChecks, 0, 'must stop before any independent pre-CAS attestation');
    assert.equal(f.count('sync_receipts', uid), 0);
    assert.equal(f.count('sync_documents', uid), 0);
  } finally { f.close(); }
});

void test('initial combined admission denies a revoked pilot without a downstream D1 operation', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    enablePilot(f);
    await f.consent(uid);
    assert.equal((await f.call(uid, SYNC)).response.status, 200);
    seedReplica(f);
    const original = f.env.AUTH_GATE;
    let rechecks = 0;
    f.env.AUTH_GATE = { fetch: async req => {
      if (new URL(req.url).pathname === CANDIDATE_PILOT_ATTESTATION_PATH) rechecks += 1;
      return original.fetch(req);
    } };
    f.gateEnv.CF07_PILOT_ACCESS = 'disabled';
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
    enablePilot(f);
    const authorize = (owner, route, pilotHeader) => {
      const session = f.sessions.get(owner);
      const headers = {
        origin: ORIGIN, 'x-original-method': 'POST',
        'x-original-route': route, cookie: session.cookies,
        'x-csrf-token': session.csrf,
      };
      if (pilotHeader !== null) headers['x-logbook-private-initial-pilot'] = pilotHeader;
      return f.env.AUTH_GATE.fetch(new Request('https://auth-gate.internal/__internal/authorize', {
        method: 'POST', headers,
      }));
    };
    const ordinary = await authorize(uid, '/v1/sync/control', null);
    assert.equal(ordinary.status, 200);
    assert.equal((await ordinary.json()).pilotAdmissionConfirmed, undefined,
      'ordinary claims must never imply pilot admission');

    const combined = await authorize(uid, '/v1/sync/control', 'v1');
    assert.equal(combined.status, 200);
    const claims = await combined.json();
    assert.equal(claims.uid, uid);
    assert.equal(claims.pilotAdmissionConfirmed, true,
      'the owner-bound proof is issued by AuthGate and not by the API caller');

    assert.equal((await authorize(uid, '/v1/consent/status', 'v1')).status, 403,
      'identity/rights routes cannot be relabeled as pilot-fitness');
    assert.equal((await authorize(uid, '/v1/sync/control', 'forged')).status, 403,
      'noncanonical private pilot header fails closed');
    assert.equal((await authorize(other, '/v1/sync/control', 'v1')).status, 503,
      'a different authenticated Kinde owner cannot obtain the pilot witness');

    f.registry.exec("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1");
    assert.equal((await authorize(uid, '/v1/sync/control', 'v1')).status, 503,
      'sealed independent Recovery denies the combined witness');
  } finally { f.close(); }
});

void test('pilot turned off between initial proof and sync read cannot disclose control data', async () => {
  const f = await createCloudKeyHttpFixture([uid]);
  try {
    enablePilot(f);
    await f.consent(uid);
    const db = Object.create(f.db);
    const originalSession = f.db.withSession.bind(f.db);
    let revoked = false;
    db.withSession = policy => {
      if (!revoked) {
        revoked = true;
        f.gateEnv.CF07_PILOT_ACCESS = 'disabled';
      }
      return originalSession(policy);
    };
    const denied = await f.call(uid, '/v1/sync/control', {
      body: {}, env: { ...f.env, DB: db },
    });
    assert.equal(revoked, true, 'the revocation happened after the initial AuthGate proof');
    assert.equal(denied.response.status, 503,
      'the post-read pilot check must deny a stale control snapshot');
    assert.ok(!JSON.stringify(denied.body).includes(uid),
      'a failed request must not leak the owner-bound control document');
    f.gateEnv.CF07_PILOT_ACCESS = 'enabled';
    assert.equal((await f.call(uid, '/v1/sync/control', { body: {} })).response.status, 200);
  } finally { f.close(); }
});


// Keep this measurement diagnostic: CI machines and SQLite mocks are not Cloudflare.
// Both sides execute their own production Worker/fixture tree, not copied algorithms.
void test('paired synthetic AuthGate benchmark compares PR against exact main base', async t => {
  const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
  const baseSha = process.env.LOGBOOK_VERSION_BASE_SHA
    ?? execFileSync('git', ['-C', root, 'merge-base', 'HEAD', 'main'], { encoding: 'utf8' }).trim();
  assert.match(baseSha, /^[a-f0-9]{40}$/);
  const headSha = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  assert.match(headSha, /^[a-f0-9]{40}$/);
  assert.notEqual(headSha, baseSha, 'benchmark must compare two different code versions');

  const checkout = mkdtempSync(join(tmpdir(), 'logbook-cf07-base-'));
  rmSync(checkout, { recursive: true });
  let registered = false;
  const cases = [];
  try {
    execFileSync('git', ['-C', root, 'worktree', 'add', '--detach', checkout, baseSha],
      { stdio: 'pipe', timeout: 45_000 });
    registered = true;
    symlinkSync(join(root, 'node_modules'), join(checkout, 'node_modules'), 'dir');
    const oldFixture = await import(pathToFileURL(join(checkout, 'tests/cloudflare/cloud-key-http-fixture.mjs')).href);
    const oldApi = (await import(pathToFileURL(join(checkout, 'cloudflare/api/worker.mjs')).href)).default;
    const oldGateway = (await import(pathToFileURL(join(checkout, 'cloudflare/first-party-api-candidate.mjs')).href))
      .routePilotAdmittedFirstPartyApi;

    const make = async (label, fixture, worker, gateway) => {
      const f = await fixture.createCloudKeyHttpFixture([uid]);
      enablePilot(f);
      await f.consent(uid);
      assert.equal((await f.call(uid, SYNC)).response.status, 200);
      seedReplica(f);
      const counters = { quota: 0, appD1: 0, recoveryD1: 0, d1Service: 0 };
      const appSession = f.db.withSession.bind(f.db);
      const recoverySession = f.recoveryDb.withSession.bind(f.recoveryDb);
      f.gateEnv.API_RATE_LIMITER = { limit: async () => {
        counters.quota += 1;
        return { success: true };
      } };
      f.db.withSession = mode => { counters.appD1 += 1; return appSession(mode); };
      f.recoveryDb.withSession = mode => { counters.recoveryD1 += 1; return recoverySession(mode); };
      const gatewayEnv = {
        APP_ORIGIN: ORIGIN,
        D1_API: { fetch: forwarded => {
          counters.d1Service += 1;
          return worker.fetch(forwarded, f.env);
        } },
      };
      return { label, f, counters, gateway, gatewayEnv, samples: new Map() };
    };

    const baseline = await make('main-base', oldFixture, oldApi, oldGateway);
    cases.push(baseline);
    const candidate = await make('pr-head', { createCloudKeyHttpFixture }, api, routePilotAdmittedFirstPartyApi);
    cases.push(candidate);

    const invoke = async (item, scenario, route, body, useGateway = false) => {
      const before = { ...item.counters };
      const cpuBefore = process.cpuUsage();
      const start = performance.now();
      const outcome = useGateway
        ? await item.gateway(request(item.f, route, body), item.gatewayEnv)
        : await item.f.call(uid, route, { body });
      const status = useGateway ? outcome.status : outcome.response.status;
      const data = useGateway ? await outcome.json() : outcome.body;
      const elapsedMs = performance.now() - start;
      const cpu = process.cpuUsage(cpuBefore);
      assert.equal(status, 200, item.label + ' ' + scenario);
      const metric = {
        elapsedMs, cpuUs: cpu.user + cpu.system,
        quota: item.counters.quota - before.quota,
        appD1: item.counters.appD1 - before.appD1,
        recoveryD1: item.counters.recoveryD1 - before.recoveryD1,
        d1Service: item.counters.d1Service - before.d1Service,
      };
      const samples = item.samples.get(scenario) ?? [];
      samples.push(metric);
      item.samples.set(scenario, samples);
      return data;
    };
    const paired = async (index, scenario, route, body, gateway = false) => {
      const ordered = index % 2 === 0 ? cases : [...cases].reverse();
      for (const item of ordered) await invoke(item, scenario, route, body, gateway);
    };

    // Control warmup exercises both real AuthGate implementations before
    // observing timing, reducing first-call JIT/import asymmetry.
    for (let i = 0; i < 12; i += 1) {
      for (const item of cases) {
        const response = await item.f.call(uid, '/v1/sync/control', { body: {} });
        assert.equal(response.response.status, 200);
      }
    }

    // One sequence per independent database, with identical ciphertext inputs.
    // The primary D1 CAS and receipt/clock constraints are executed for real.
    for (let i = 0; i < 30; i += 1) {
      const batchId = 'batch' + String(800000000000 + i);
      const input = { ...attempt(batchId, i + 1, i, ['']), expectedFenceEpoch: 1 };
      await paired(i, 'fresh-commit', '/v1/sync/commit', input);
    }
    const lastInput = { ...attempt('batch800000000029', 30, 29, ['']), expectedFenceEpoch: 1 };
    for (let i = 0; i < 60; i += 1) {
      await paired(i, 'replay', '/v1/sync/commit', lastInput);
      await paired(i, 'control', '/v1/sync/control', {});
    }
    for (let i = 0; i < 40; i += 1) {
      await paired(i, 'gateway-control', '/v1/sync/control', {}, true);
    }
    // Eight concurrent read/replay calls per batch. Count shared quota/D1
    // adapters once at the batch boundary: per-call deltas would overcount
    // overlapping requests and misrepresent actual quota consumption.
    const concurrentBatch = async (item, scenario, route, body) => {
      const before = { ...item.counters };
      const cpuBefore = process.cpuUsage();
      const responses = await Promise.all(Array.from({ length: 8 }, async () => {
        const start = performance.now();
        const result = await item.f.call(uid, route, { body });
        assert.equal(result.response.status, 200, item.label + ' ' + scenario);
        return { elapsedMs: performance.now() - start };
      }));
      const cpu = process.cpuUsage(cpuBefore);
      const delta = Object.fromEntries(['quota', 'appD1', 'recoveryD1', 'd1Service']
        .map(key => [key, (item.counters[key] - before[key]) / 8]));
      const samples = item.samples.get(scenario) ?? [];
      for (const response of responses) {
        samples.push({ ...response, cpuUs: (cpu.user + cpu.system) / 8, ...delta });
      }
      item.samples.set(scenario, samples);
    };
    // Use 24 paired batches to reduce tail-percentile noise from a small sample.
    for (let i = 0; i < 24; i += 1) {
      for (const item of i % 2 === 0 ? cases : [...cases].reverse()) {
        await concurrentBatch(item, 'concurrent-control', '/v1/sync/control', {});
        await concurrentBatch(item, 'concurrent-replay', '/v1/sync/commit', lastInput);
      }
    }
    const percentile = (values, p) => {
      const sorted = [...values].sort((a, b) => a - b);
      return Number(sorted[Math.floor((sorted.length - 1) * p)].toFixed(3));
    };
    const summary = Object.fromEntries(cases.map(item => [item.label,
      Object.fromEntries([...item.samples.entries()].map(([scenario, samples]) => [
        scenario, {
          count: samples.length,
          p50Ms: percentile(samples.map(x => x.elapsedMs), 0.5),
          p95Ms: percentile(samples.map(x => x.elapsedMs), 0.95),
          meanMs: Number((samples.reduce((n, x) => n + x.elapsedMs, 0) / samples.length).toFixed(3)),
          meanCpuUs: Number((samples.reduce((n, x) => n + x.cpuUs, 0) / samples.length).toFixed(1)),
          perRequest: Object.fromEntries(['quota', 'appD1', 'recoveryD1', 'd1Service']
            .map(key => [key, Number((samples.reduce((n, x) => n + x[key], 0) / samples.length).toFixed(3))])),
        },
      ])),
    ]));
    t.diagnostic('CF07_BENCHMARK ' + JSON.stringify({
      baseSha, headSha,
      environment: 'GitHub Actions Node/SQLite synthetic; not Cloudflare billable usage or p95 production',
      summary,
    }));
  } finally {
    for (const item of cases) item.f.close();
    if (registered) {
      try {
        execFileSync('git', ['-C', root, 'worktree', 'remove', '--force', checkout],
          { stdio: 'pipe', timeout: 45_000 });
      } finally {
        rmSync(checkout, { recursive: true, force: true });
      }
    } else rmSync(checkout, { recursive: true, force: true });
  }
});
