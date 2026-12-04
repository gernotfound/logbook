import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import api from '../../cloudflare/api/worker.mjs';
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
          && ++attestations === 2) {
          f.gateEnv.CF07_PILOT_ACCESS = 'disabled';
        }
        return sourceGate.fetch(req);
      } },
    };
    const result = await f.call(uid, '/v1/sync/commit', {
      body: commitBody('batch000000001992'), env,
    });
    assert.equal(result.response.status, 503);
    assert.equal(attestations, 2, 'pilot must be checked again just before the write');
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
        && ++attestations === 2) {
        f.registry.exec("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1");
      }
      return original.fetch(req);
    } } };
    const stopped = await f.call(uid, '/v1/sync/commit', {
      body: commitBody('batch000000001994'), env,
    });
    assert.equal(stopped.response.status, 503);
    assert.equal(attestations, 2);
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
    f.gateEnv.API_RATE_LIMITER = { limit: async () => ({ success: ++count <= 2 }) };
    const input = commitBody('batch000000001995');
    const blocked = await f.call(uid, '/v1/sync/commit', { body: input });
    assert.equal(blocked.response.status, 429);
    assert.deepEqual(blocked.body, { error: 'rate-limited' });
    assert.equal(count, 3, 'one normal AuthGate check and two independent pilot checks');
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
    f.gateEnv.API_RATE_LIMITER = { limit: async () => ({ success: ++count <= 3 }) };
    const input = commitBody('batch000000001996');
    const blocked = await f.call(uid, '/v1/sync/commit', { body: input });
    assert.equal(blocked.response.status, 429);
    assert.deepEqual(blocked.body, { error: 'rate-limited' });
    assert.equal(count, 4, 'do not consume another quota check after a failed post-commit ACK');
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
