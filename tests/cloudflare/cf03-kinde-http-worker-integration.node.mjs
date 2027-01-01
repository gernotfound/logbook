import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import kindeHttpWorker from '../../cloudflare/auth/kinde-http-worker.mjs';
import apiWorker from './retired-document-api-fixture.mjs';
import { routeCandidateFirstPartyApi } from '../../cloudflare/first-party-api-candidate.mjs';
import { PUBLIC_D1_ROUTES, RETIRED_ACCOUNT_SYNC_ROUTES } from '../../cloudflare/public-d1-route-list.mjs';
import { fixture, ORIGIN, ISSUER, SESSION, START, CALLBACK, LOGOUT, cloudCall, acceptance } from './kinde-http-worker-fixture.mjs';

void test('account erasure deny closes Kinde rights key and ciphertext after prior health withdrawal', async () => {
  const f = await fixture();
  try {
    const first = await f.login();
    const uid = (await (await f.handler(f.post(SESSION, first.cookie), f.env)).json()).uid;
    assert.equal((await cloudCall(f, '/v1/consent/initial', first, acceptance)).status, 200);
    assert.equal((await cloudCall(f, '/v1/cloud-key/sync', first)).status, 200);
    assert.equal((await cloudCall(f, '/v1/consent/withdraw', first, {
      action: 'withdraw', expectedRevision: 1, confirmsErasure: true,
    })).status, 200);
    const page = { after: null, expectedRevision: null };
    assert.equal((await cloudCall(f, '/v1/cloud-key/rights-export', first)).status, 200);
    assert.equal((await cloudCall(f, '/v1/rights/scan', first, page)).status, 200);
    const registry = f.env.RECOVERY_DB.sqlite;
    const floor = registry.prepare('SELECT status, consent_revision FROM recovery_owner_fences WHERE uid=?').get(uid);
    assert.equal(floor.status, 'withdrawn');
    assert.equal(floor.consent_revision, 1);
    assert.equal(f.sqlite.prepare("SELECT status FROM auth_principals WHERE uid=?").get(uid).status, 'active');

    // The application D1 still shows a valid session and pending health job,
    // just as a restored snapshot may. The independent account decision wins.
    registry.prepare('INSERT INTO recovery_account_erasure_denials(uid,intent_digest) VALUES (?,?)')
      .run(uid, 'a'.repeat(64));
    const unchanged = registry.prepare(
      'SELECT status, consent_revision FROM recovery_owner_fences WHERE uid=?'
    ).get(uid);
    assert.equal(unchanged.status, floor.status, 'account denial cannot rewrite a withdrawn health floor');
    assert.equal(unchanged.consent_revision, floor.consent_revision);
    assert.equal((await f.handler(f.post(SESSION, first.cookie), f.env)).status, 200,
      'without the separate candidate Kinde opt-in, AuthGate still sees restored app identity');
    assert.equal((await cloudCall(f, '/v1/cloud-key/rights-export', first)).status, 503);
    assert.equal((await cloudCall(f, '/v1/rights/scan', first, page)).status, 503);

    f.setSubject('kp_second_rights_owner');
    const second = await f.login();
    assert.equal((await cloudCall(f, '/v1/consent/initial', second, acceptance)).status, 200);
    assert.equal((await cloudCall(f, '/v1/cloud-key/sync', second)).status, 200);
    assert.equal((await cloudCall(f, '/v1/consent/withdraw', second, {
      action: 'withdraw', expectedRevision: 1, confirmsErasure: true,
    })).status, 200);
    assert.equal((await cloudCall(f, '/v1/cloud-key/rights-export', second)).status, 200);
    assert.equal((await cloudCall(f, '/v1/rights/scan', second, page)).status, 200);
    assert.equal((await cloudCall(f, '/v1/cloud-key/rights-export', first)).status, 503);
  } finally { f.close(); }
});

void test('a new account erasure deny during rights ADK unwrap cannot return the key', async () => {
  const f = await fixture();
  try {
    const login = await f.login();
    const uid = (await (await f.handler(f.post(SESSION, login.cookie), f.env)).json()).uid;
    assert.equal((await cloudCall(f, '/v1/consent/initial', login, acceptance)).status, 200);
    assert.equal((await cloudCall(f, '/v1/cloud-key/sync', login)).status, 200);
    assert.equal((await cloudCall(f, '/v1/consent/withdraw', login, {
      action: 'withdraw', expectedRevision: 1, confirmsErasure: true,
    })).status, 200);
    const recovery = f.env.RECOVERY_DB;
    let rightsProofReads = 0;
    f.env.RECOVERY_DB = {
      withSession(policy) {
        const primary = recovery.withSession(policy);
        return { prepare(sql) {
          const statement = primary.prepare(sql);
          if (!sql.includes('AS account_erasure_denied')) return statement;
          return { bind(...args) {
            const bound = statement.bind(...args);
            return { async first() {
              rightsProofReads += 1;
              if (rightsProofReads === 2) {
                recovery.sqlite.prepare(
                  'INSERT INTO recovery_account_erasure_denials(uid,intent_digest) VALUES (?,?)'
                ).run(uid, 'b'.repeat(64));
              }
              return bound.first();
            } };
          } };
        } };
      },
    };
    assert.equal((await cloudCall(f, '/v1/cloud-key/rights-export', login)).status, 503);
    assert.equal(rightsProofReads, 2, 'a second rights read must observe the post-unwrap denial');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM cloud_account_keys WHERE uid=?').get(uid).n, 1,
      'a rejected rights read never deletes the original encrypted ADK');
  } finally { f.close(); }
});

void test('Kinde callback crosses consent and D1 replica gates only after explicit verified acceptance', async () => {
  const f = await fixture();
  try {
    const login = await f.login();
    const trustedSession = await (await f.handler(f.post(SESSION, login.cookie), f.env)).json();
    assert.deepEqual(await cloudCall(f, '/v1/consent/status', login), {
      status: 200, body: { uid: trustedSession.uid,
        status: 'unregistered', revision: 0, fenceEpoch: 1 },
    });
    assert.equal((await cloudCall(f, '/v1/sync/control', login, {})).status, 401);
    assert.equal((await cloudCall(f, '/v1/consent/initial', login, acceptance, 'invalid-csrf')).status, 403);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_subjects').get().n, 0);

    const accepted = await cloudCall(f, '/v1/consent/initial', login, acceptance);
    assert.equal(accepted.status, 200);
    assert.deepEqual({
      uid: accepted.body.uid, status: accepted.body.status, revision: accepted.body.revision,
      fenceEpoch: accepted.body.fenceEpoch,
    }, { uid: trustedSession.uid, status: 'active', revision: 1, fenceEpoch: 1 });
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM health_consent_acceptances').get().n, 1);
    assert.equal((await cloudCall(f, '/v1/consent/initial', login, acceptance)).status, 409);
    const session = await f.handler(f.post(SESSION, login.cookie), f.env);
    assert.equal((await session.json()).healthConsentRevision, 1);
    assert.deepEqual(await cloudCall(f, '/v1/sync/control', login, {}), {
      status: 200, body: { uid: trustedSession.uid, revision: 0, consentRevision: 1, fenceEpoch: 1, replicas: {} },
    });

    const claim = {
      mutationId: 'kinde-synthetic-claim-0001', expectedRevision: 0,
      expectedFenceEpoch: 1, consentRevision: 1,
      candidateReplicaId: 'kinde-synthetic-device-0001',
      currentReplica: null, checkpointClock: {},
    };
    assert.equal((await cloudCall(f, '/v1/sync/replica/claim', login, claim, 'invalid-csrf')).status, 403);
    // The current D1 triggers refuse membership writes even after valid Kinde
    // and explicit consent until this owner has a durable, wrapped ADK.
    const withoutKey = await cloudCall(f, '/v1/sync/replica/claim', login, claim);
    assert.deepEqual(withoutKey, { status: 428, body: { error: 'cloud-key-required' } });
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_replica_mutations').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_replicas').get().n, 0);
    assert.equal(f.sqlite.prepare('SELECT revision FROM sync_state').get().revision, 0);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_writable_cloud_key').get().n, 0);

    const key = await cloudCall(f, '/v1/cloud-key/sync', login);
    assert.equal(key.status, 200);
    assert.equal(key.body.format, 'thelogbook-account-data-key');
    assert.equal(Buffer.from(key.body.key, 'base64').length, 32);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM cloud_account_keys').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM cloud_key_issuance').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_writable_cloud_key').get().n, 1);
    const registered = await cloudCall(f, '/v1/sync/replica/claim', login, claim);
    assert.equal(registered.status, 200);
    assert.equal(registered.body.action, 'register');
    assert.equal(registered.body.replica.replicaId, claim.candidateReplicaId);
    assert.equal((await cloudCall(f, '/v1/sync/control', login, {})).body.revision, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_replicas').get().n, 1);
  } finally { f.close(); }
});

void test('Kinde consent withdrawal fences replica but permits status and session logout', async () => {
  const f = await fixture();
  try {
    const login = await f.login();
    assert.equal((await cloudCall(f, '/v1/consent/initial', login, acceptance)).status, 200);
    const withdrawn = await cloudCall(f, '/v1/consent/withdraw', login, {
      action: 'withdraw', expectedRevision: 1, confirmsErasure: true,
    });
    assert.deepEqual(withdrawn, { status: 200, body: {
      status: 'withdrawn', revision: 1, fenceEpoch: 1, deletionStatus: 'pending',
    } });
    assert.equal((await cloudCall(f, '/v1/sync/control', login, {})).status, 401);
    assert.equal((await cloudCall(f, '/v1/consent/status', login)).body.status, 'withdrawn');
    assert.equal(f.sqlite.prepare('SELECT status FROM health_erasure_jobs').get().status, 'pending');
    assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 200);
    assert.equal((await f.handler(f.post(LOGOUT, login.cookie, login.csrf), f.env)).status, 200);
    assert.equal((await f.handler(f.post(SESSION, login.cookie), f.env)).status, 401);
    assert.equal((await cloudCall(f, '/v1/consent/status', login)).status, 401);
    assert.equal(f.sqlite.prepare('SELECT status FROM health_erasure_jobs').get().status, 'pending');
  } finally { f.close(); }
});

void test('Kinde signed subjects retain separate D1 consent and replica registers', async () => {
  const f = await fixture();
  try {
    const a = await f.login();
    const principalA = await (await f.handler(f.post(SESSION, a.cookie), f.env)).json();
    assert.equal((await cloudCall(f, '/v1/consent/initial', a, acceptance)).status, 200);
    const claim = {
      mutationId: 'kinde-synthetic-claim-owner-a', expectedRevision: 0,
      expectedFenceEpoch: 1, consentRevision: 1,
      candidateReplicaId: 'kinde-synthetic-device-owner-a',
      currentReplica: null, checkpointClock: {},
    };
    assert.deepEqual(await cloudCall(f, '/v1/sync/replica/claim', a, claim),
      { status: 428, body: { error: 'cloud-key-required' } });
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_replica_mutations').get().n, 0);
    assert.equal((await cloudCall(f, '/v1/cloud-key/sync', a)).status, 200);
    assert.equal((await cloudCall(f, '/v1/sync/replica/claim', a, claim)).status, 200);
    f.setSubject('kp_other_synthetic_user_20261114');
    const b = await f.login();
    const principalB = await (await f.handler(f.post(SESSION, b.cookie), f.env)).json();
    assert.notEqual(principalA.uid, principalB.uid);
    assert.equal((await cloudCall(f, '/v1/sync/control', b, {})).status, 401);
    assert.deepEqual((await cloudCall(f, '/v1/consent/status', b)).body,
      { uid: principalB.uid, status: 'unregistered', revision: 0, fenceEpoch: 1 });
    assert.equal((await cloudCall(f, '/v1/consent/initial', b, acceptance)).status, 200);
    assert.deepEqual((await cloudCall(f, '/v1/sync/control', b, {})).body.replicas, {});
    const claimB = {
      ...claim, mutationId: 'kinde-synthetic-claim-owner-b',
      candidateReplicaId: 'kinde-synthetic-device-owner-b',
    };
    assert.deepEqual(await cloudCall(f, '/v1/sync/replica/claim', b, claimB),
      { status: 428, body: { error: 'cloud-key-required' } });
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_replica_mutations').get().n, 1);
    assert.equal((await cloudCall(f, '/v1/cloud-key/sync', b)).status, 200);
    assert.equal((await cloudCall(f, '/v1/sync/replica/claim', b, claimB)).status, 200);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_replicas').get().n, 2);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM cloud_account_keys').get().n, 2);
    assert.equal(Object.keys((await cloudCall(f, '/v1/sync/control', b, {})).body.replicas).length, 1);
    assert.equal(Object.keys((await cloudCall(f, '/v1/sync/control', a, {})).body.replicas).length, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 2);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM health_consent_acceptances').get().n, 2);
  } finally { f.close(); }
});

void test('A→B→A logins preserve owner identity but never reuse B consent, CSRF or session epoch', async () => {
  const f = await fixture();
  try {
    const a1 = await f.login();
    const ownerA = (await (await f.handler(f.post(SESSION, a1.cookie), f.env)).json()).uid;
    assert.equal((await cloudCall(f, '/v1/consent/initial', a1, acceptance)).status, 200);

    f.setSubject('kp_other_synthetic_user_20261114');
    const b = await f.login();
    const ownerB = (await (await f.handler(f.post(SESSION, b.cookie), f.env)).json()).uid;
    assert.notEqual(ownerA, ownerB);
    assert.equal((await cloudCall(f, '/v1/consent/status', b)).body.status, 'unregistered');
    assert.equal((await cloudCall(f, '/v1/sync/control', b, {})).status, 401);

    f.setSubject('kp_synthetic_user_20261114');
    const a2 = await f.login();
    assert.notEqual(a1.cookie, a2.cookie);
    const statusA2 = await (await f.handler(f.post(SESSION, a2.cookie), f.env)).json();
    assert.equal(statusA2.uid, ownerA);
    assert.equal(statusA2.fenceEpoch, 1);
    assert.equal(statusA2.healthConsentRevision, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 2);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n, 3);

    // A logout initiated from the replaced browser identity must not use
    // another account's CSRF token or revoke one of A's surviving sessions.
    assert.equal((await f.handler(f.post(LOGOUT, b.cookie, a2.csrf), f.env)).status, 403);
    assert.equal((await f.handler(f.post(LOGOUT, b.cookie, b.csrf), f.env)).status, 200);
    assert.equal((await f.handler(f.post(SESSION, b.cookie), f.env)).status, 401);
    assert.equal((await f.handler(f.post(SESSION, a1.cookie), f.env)).status, 401);
    assert.equal((await f.handler(f.post(SESSION, a2.cookie), f.env)).status, 200);

    // An epoch change invalidates every old cookie for A, not B's principal.
    f.sqlite.prepare('UPDATE auth_principals SET auth_epoch = auth_epoch + 1 WHERE uid = ?').run(ownerA);
    assert.equal((await f.handler(f.post(SESSION, a1.cookie), f.env)).status, 401);
    assert.equal((await f.handler(f.post(SESSION, a2.cookie), f.env)).status, 401);
    assert.equal(f.sqlite.prepare('SELECT auth_epoch FROM auth_principals WHERE uid = ?').get(ownerB).auth_epoch, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM health_consent_acceptances').get().n, 1);
  } finally { f.close(); }
});

void test('successive OAuth sessions share owner-scoped D1 data while fencing the superseded session', async () => {
  const f = await fixture();
  try {
    const first = await f.login();
    const firstSession = await (await f.handler(f.post(SESSION, first.cookie), f.env)).json();

    const gateway = {
      APP_ORIGIN: ORIGIN,
      KINDE_HTTP: { fetch: request => f.handler(request, f.env) },
      D1_API: { fetch: request => apiWorker.fetch(request, { ...f.env, API_ORIGIN: ORIGIN }) },
    };
    const send = async (login, path, data) => {
      const headers = { origin: ORIGIN, 'sec-fetch-site': 'same-origin', cookie: login.cookie,
        'x-csrf-token': login.csrf };
      if (data !== undefined) headers['content-type'] = 'application/json';
      const response = await routeCandidateFirstPartyApi(new Request(ORIGIN + path, {
        method: 'POST',
        headers,
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      }), gateway);
      return { status: response.status, body: await response.json() };
    };
    assert.equal((await send(first, '/v1/sync/control', {})).status, 401);
    assert.equal((await send(first, '/v1/consent/initial', acceptance)).status, 200);

    // The replacement session must recover the same owner ADK.
    const keyA = await send(first, '/v1/cloud-key/sync');
    assert.equal(keyA.status, 200);

    const replica = { slot: 's00', replicaId: 'oauth-owner-device-a-0001', generation: 1 };
    const claimA = {
      mutationId: 'oauth-owner-claim-a-0001', expectedRevision: 0,
      expectedFenceEpoch: 1, consentRevision: 1,
      candidateReplicaId: replica.replicaId, currentReplica: null, checkpointClock: {},
    };
    const registered = await send(first, '/v1/sync/replica/claim', claimA);
    assert.equal(registered.status, 200);
    assert.equal(registered.body.replica.slot, replica.slot);
    // This opaque fixture is intentionally not an AEAD oracle: the browser
    // suite independently checks seal/open with the production cipher.
    const document = {
      _schemaVersion: 1,
      _sync: { protocolVersion: 3, clock: { s00: 1 }, fields: {},
        writer: { ...replica, seq: 1, consentRevision: 1 } },
      _sealed: { format: 'thelogbook-cloud-document', version: 1,
        nonce: 'A'.repeat(32), ciphertext: 'B'.repeat(48) },
    };
    const commit = {
      batchId: 'oauth-owner-batch-a-0001', expectedRevision: 1,
      expectedFenceEpoch: 1, consentRevision: 1,
      replica, lastSeq: 1, documents: [{ path: '', document }],
    };
    const committed = await send(first, '/v1/sync/commit', commit);
    assert.equal(committed.status, 200);
    assert.equal(committed.body.revision, 2);
    assert.equal(committed.body.replayed, false);

    assert.equal((await send(first, '/v1/sync/commit', commit)).body.replayed, true);
    const second = await f.login();
    const secondSession = await (await f.handler(f.post(SESSION, second.cookie), f.env)).json();
    assert.equal(firstSession.uid, secondSession.uid);
    assert.notEqual(first.cookie, second.cookie);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_principals').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE revoked_at_ms IS NULL').get().n, 1);
    assert.equal((await f.handler(f.post(SESSION, first.cookie), f.env)).status, 401);
    const keyB = await send(second, '/v1/cloud-key/sync');
    assert.equal(keyB.status, 200);
    assert.equal(keyA.body.key, keyB.body.key);
    const observed = await send(second, '/v1/sync/read', { paths: [''] });
    assert.deepEqual(observed, { status: 200, body: {
      revision: 2, fenceEpoch: 1, consentRevision: 1,
      documents: [{ path: '', revision: 2, document }],
    } });
    const claimB = await send(second, '/v1/sync/replica/claim', {
      mutationId: 'oauth-owner-claim-b-0001', expectedRevision: 2,
      expectedFenceEpoch: 1, consentRevision: 1,
      candidateReplicaId: 'oauth-owner-device-b-0001', currentReplica: null,
      checkpointClock: { s00: 1 },
    });
    assert.equal(claimB.status, 200);
    assert.equal(claimB.body.replica.slot, 's01');
    assert.equal((await send(first, '/v1/sync/commit', commit)).status, 401);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_receipts').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_documents').get().n, 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_replicas').get().n, 2);

    assert.equal((await f.handler(f.post(LOGOUT, first.cookie, first.csrf), f.env)).status, 401);
    assert.equal((await send(first, '/v1/sync/read', { paths: [''] })).status, 401);
    const secondDocument = {
      ...document,
      _sync: { ...document._sync, clock: { s00: 1, s01: 1 },
        writer: { slot: 's01', replicaId: 'oauth-owner-device-b-0001',
          generation: 1, seq: 1, consentRevision: 1 } },
    };
    const secondCommit = await send(second, '/v1/sync/commit', {
      batchId: 'oauth-owner-batch-b-0001', expectedRevision: 3,
      expectedFenceEpoch: 1, consentRevision: 1,
      replica: { slot: 's01', replicaId: 'oauth-owner-device-b-0001', generation: 1 },
      lastSeq: 1, documents: [{ path: '', document: secondDocument }],
    });
    assert.equal(secondCommit.status, 200);
    assert.equal(secondCommit.body.revision, 4);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_receipts').get().n, 2);
    const surviving = await send(second, '/v1/sync/read', { paths: [''] });
    assert.equal(surviving.status, 200);
    assert.equal(surviving.body.revision, 4);
    assert.deepEqual(surviving.body.documents[0].document, secondDocument);
  } finally { f.close(); }
});

void test('first-party gateway completes synthetic Kinde → consent → ADK → D1 → logout with production Workers', async () => {
  const f = await fixture();
  try {
    // Exercise the real HTTP identity handler and private consent boundary
    // Workers and current canonical SQLite schemas behind the gateway.
    // Token signing is synthetic; no request reaches a provider account.
    const gateway = {
      APP_ORIGIN: ORIGIN,
      KINDE_HTTP: { fetch: request => f.handler(request, f.env) },
      D1_API: { fetch: request => apiWorker.fetch(request, { ...f.env, API_ORIGIN: ORIGIN }) },
    };
    const through = request => routeCandidateFirstPartyApi(request, gateway);
    const start = await through(f.post(START));
    assert.equal(start.status, 303);
    const authorize = new URL(start.headers.get('location'));
    assert.equal(authorize.origin, ISSUER);
    f.setNonce(authorize.searchParams.get('nonce'));
    const browserBinding = start.headers.getSetCookie()[0].split(';')[0];
    const returned = await through(new Request(ORIGIN + CALLBACK
      + '?code=short&state=' + authorize.searchParams.get('state'), {
      headers: { cookie: browserBinding, 'sec-fetch-site': 'cross-site' },
    }));
    assert.equal(returned.status, 303);
    assert.equal(returned.headers.get('location'), ORIGIN + '/');
    const claimCookies = returned.headers.getSetCookie();
    assert.equal(claimCookies.length, 2);
    assert.match(claimCookies[0], /^__Host-logbook_oauth_claim=/);
    assert.match(claimCookies[1], /^__Host-logbook_oauth_p[1-9][0-9]*=/);
    const claimed = await through(f.post(SESSION, browserBinding + '; '
      + claimCookies.map(value => value.split(';')[0]).join('; ')));
    assert.equal(claimed.status, 200);
    const issuedCookies = claimed.headers.getSetCookie().filter(value =>
      value.startsWith('__Host-logbook_session=') || value.startsWith('__Host-logbook_csrf='));
    assert.equal(issuedCookies.length, 2);
    const cookie = issuedCookies.map(value => value.split(';')[0]).join('; ');
    const csrf = issuedCookies[1].split(';')[0].split('=')[1];
    const principal = await (await through(f.post(SESSION, cookie))).json();
    assert.equal(principal.authenticated, true);
    assert.equal(principal.emailVerified, true);
    assert.equal(principal.healthConsentRevision, 0);

    const api = async (route, payload, suppliedCsrf = csrf) => {
      const headers = {
        origin: ORIGIN, 'sec-fetch-site': 'same-origin',
        cookie, 'x-csrf-token': suppliedCsrf,
      };
      if (payload !== undefined) headers['content-type'] = 'application/json';
      const response = await through(new Request(ORIGIN + route, {
        method: 'POST', headers,
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      }));
      return { status: response.status, body: await response.json() };
    };
    const streamed = async (route, chunks) => {
      const request = new Request(ORIGIN + route, {
        method: 'POST',
        headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin',
          cookie, 'x-csrf-token': csrf, 'content-length': '0' },
        body: new ReadableStream({
          start(controller) {
            for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
            controller.close();
          },
        }),
        duplex: 'half',
      });
      const response = await through(request);
      return { status: response.status, body: await response.json() };
    };

    assert.deepEqual(await api('/v1/consent/status'), {
      status: 200, body: { uid: principal.uid, status: 'unregistered', revision: 0, fenceEpoch: 1 },
    });
    assert.deepEqual(await streamed('/v1/consent/status', [[], []]), {
      status: 200, body: { uid: principal.uid, status: 'unregistered', revision: 0, fenceEpoch: 1 },
    });
    assert.equal((await streamed('/v1/consent/status', [[32]])).status, 400);
    assert.equal((await api('/v1/sync/control', {})).status, 401);
    assert.equal((await api('/v1/consent/initial', acceptance, 'invalid-csrf')).status, 403);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM health_consent_acceptances').get().n, 0);

    const consent = await api('/v1/consent/initial', acceptance);
    assert.equal(consent.status, 200);
    assert.equal(consent.body.uid, principal.uid);
    assert.equal((await (await through(f.post(SESSION, cookie))).json()).healthConsentRevision, 1);
    const claim = {
      mutationId: 'a'.repeat(20), expectedRevision: 0,
      expectedFenceEpoch: 1, consentRevision: 1,
      candidateReplicaId: 'b'.repeat(20),
      currentReplica: null, checkpointClock: {},
    };
    assert.deepEqual(await api('/v1/sync/replica/claim', claim),
      { status: 428, body: { error: 'cloud-key-required' } });
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_replicas').get().n, 0);
    // A forged empty Content-Length cannot release or provision an ADK.
    assert.equal((await streamed('/v1/cloud-key/sync', [[0]])).status, 403);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM cloud_account_keys').get().n, 0);
    const key = await streamed('/v1/cloud-key/sync', [[], []]);
    assert.equal(key.status, 200);
    const repeatedKey = await api('/v1/cloud-key/sync');
    assert.equal(repeatedKey.status, 200);
    assert.equal(repeatedKey.body.key, key.body.key);
    assert.equal(Buffer.from(key.body.key, 'base64').length, 32);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM cloud_account_keys').get().n, 1);
    assert.equal((await api('/v1/sync/replica/claim', claim)).status, 200);
    assert.equal((await api('/v1/sync/control', {})).body.revision, 1);

    const withdrawal = await api('/v1/consent/withdraw', {
      action: 'withdraw', expectedRevision: 1, confirmsErasure: true,
    });
    assert.equal(withdrawal.status, 200);
    assert.equal(withdrawal.body.status, 'withdrawn');
    assert.equal((await api('/v1/sync/control', {})).status, 401);
    assert.equal(f.sqlite.prepare('SELECT status FROM health_erasure_jobs').get().status, 'pending');
    assert.equal((await through(f.post(LOGOUT, cookie, csrf))).status, 200);
    assert.equal((await through(f.post(SESSION, cookie))).status, 401);
    assert.equal((await api('/v1/consent/status')).status, 401);
  } finally { f.close(); }
});

void test('private Kinde Worker stays unrouted with OAuth paths and a disabled D1 gateway', () => {
  const here = new URL('../../cloudflare/auth/', import.meta.url);
  const read = name => JSON.parse(readFileSync(new URL(name, here), 'utf8'));
  const candidate = read('wrangler.kinde.local.jsonc');
  const gate = read('wrangler.local.jsonc');
  const api = JSON.parse(readFileSync(new URL('../../cloudflare/api/wrangler.local.jsonc', import.meta.url), 'utf8'));
  const publicFrontend = JSON.parse(readFileSync(new URL('../../cloudflare/wrangler.jsonc', import.meta.url), 'utf8'));

  assert.equal(candidate.main, './kinde-http-worker.mjs');
  assert.equal(candidate.workers_dev, false);
  assert.equal(candidate.preview_urls, false);
  assert.equal(candidate.routes, undefined);
  assert.equal(candidate.route, undefined);
  assert.equal(candidate.vars.KINDE_CLIENT_SECRET, undefined);
  assert.equal(candidate.d1_databases[0].database_id, gate.d1_databases[0].database_id);
  assert.equal(candidate.d1_databases[0].database_id, api.d1_databases[0].database_id);
  assert.equal(candidate.d1_databases[0].database_name, gate.d1_databases[0].database_name);
  assert.equal(candidate.services[0].service, gate.name);
  assert.equal(candidate.ratelimits[0].name, 'AUTH_RATE_LIMITER');
  assert.deepEqual(publicFrontend.assets.run_worker_first, ['/api/auth/invite', '/api/auth/kinde/start', '/api/auth/kinde/register', '/api/auth/kinde/callback',
    '/api/auth/kinde/transfer/status', '/api/auth/kinde/deletion/start', '/api/auth/kinde/deletion/callback', '/api/auth/kinde/deletion/status',
    '/api/auth/kinde/deletion/event',
    '/api/auth/session', '/api/auth/logout', ...PUBLIC_D1_ROUTES, ...RETIRED_ACCOUNT_SYNC_ROUTES]);
  assert.equal(publicFrontend.main, './auth-proxy.mjs');
});


void test('module entrypoint is a safe candidate Worker with strict 404 on unsupported paths', async () => {
  const response = await kindeHttpWorker.fetch(new Request(ORIGIN + '/api/auth/unknown'), {});
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

void test('OAuth guest witness status verifies original intent, current session and CSRF', async () => {
  const f = await fixture();
  try {
    const id = 'c'.repeat(32);
    const oldLogin = f.post(START);
    const oldHeaders = new Headers(oldLogin.headers);
    oldHeaders.set('accept', 'application/json');
    oldHeaders.set('x-logbook-guest-transfer-intent', id);
    assert.equal((await f.handler(new Request(oldLogin, { headers: oldHeaders }), f.env)).status, 400);
    const req = f.post('/api/auth/kinde/register');
    const headers = new Headers(req.headers);
    headers.set('accept', 'application/json');
    headers.set('x-logbook-guest-transfer-intent', id);
    const started = await f.handler(new Request(req, { headers }), f.env);
    assert.equal(started.status, 200);
    const auth = new URL((await started.json()).authorizationUrl);
    const callback = f.authorizeBrowser(auth, ORIGIN);
    const oauthCookie = started.headers.getSetCookie()[0].split(';')[0];
    const complete = await f.handler(new Request(callback, { headers: { cookie: oauthCookie } }), f.env);
    assert.equal(complete.status, 303);
    const claimCookies = complete.headers.getSetCookie();
    assert.equal(claimCookies.length, 2);
    const claimed = await f.handler(f.post(SESSION, oauthCookie + '; '
      + claimCookies.map(value => value.split(';')[0]).join('; ')), f.env);
    assert.equal(claimed.status, 200);
    const cookies = claimed.headers.getSetCookie().filter(item =>
      item.startsWith('__Host-logbook_session=') || item.startsWith('__Host-logbook_csrf='));
    assert.equal(cookies.length, 2);
    const cookie = cookies.map(item => item.split(';')[0]).join('; ');
    const csrf = cookies[1].split(';')[0].split('=')[1];
    const ask = (identifier, currentCookie = cookie, currentCsrf = csrf) => {
      const request = f.post('/api/auth/kinde/transfer/status', currentCookie, currentCsrf);
      const h = new Headers(request.headers);
      h.set('x-logbook-guest-transfer-intent', identifier);
      return f.handler(new Request(request, { headers: h }), f.env);
    };
    const matched = await ask(id);
    assert.equal(matched.status, 200);
    const principal = await (await f.handler(f.post(SESSION, cookie), f.env)).json();
    assert.deepEqual(await matched.json(), {
      status: 'matched', uid: principal.uid, fenceEpoch: principal.fenceEpoch,
    });
    assert.equal((await ask('d'.repeat(32))).status, 409);
    assert.equal((await ask(id, cookie, 'A'.repeat(43))).status, 403);
    assert.equal((await ask(id, '')).status, 401);
    assert.equal((await ask('malformed')).status, 400);
    const next = await f.login();
    // Leaving midway does not lose the transfer: the binding, not the session,
    // recognizes the account that this registration created.
    assert.equal((await ask(id, next.cookie, next.csrf)).status, 200);
    assert.equal((await ask('d'.repeat(32), next.cookie, next.csrf)).status, 409);
    assert.equal((await ask(id)).status, 401);
    f.setSubject('kp_synthetic_other_account');
    const other = await f.login();
    assert.equal((await ask(id, other.cookie, other.csrf)).status, 409, 'another account never receives this transfer');
    assert.equal((await ask(id, next.cookie, next.csrf)).status, 200);
    f.sqlite.exec('UPDATE auth_principals SET auth_epoch=2; UPDATE auth_sessions SET auth_epoch=2 WHERE revoked_at_ms IS NULL');
    assert.equal((await ask(id, next.cookie, next.csrf)).status, 409, 'a later authorization epoch cannot resume it');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_documents').get().n, 0);
  } finally { f.close(); }
});
