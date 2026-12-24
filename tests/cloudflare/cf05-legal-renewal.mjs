import assert from 'node:assert/strict';
import { test } from 'node:test';
import apiWorker from '../../cloudflare/api/worker.mjs';
import { releaseCloudAccountDataKey } from '../../cloudflare/api/cloud-key-store.mjs';
import { finishOnlineConversion } from '../../cloudflare/api/online-conversion-store.mjs';
import { commitOnlineSessionBatch, readOnlineSessionPage } from '../../cloudflare/api/online-session-store.mjs';
import sessionGate, { hashSessionSecret } from '../../cloudflare/auth/session-gate.mjs';
import { ORIGIN, acceptance, withdrawal, fixture, call, count } from './cf05-consent-fixture.mjs';

const NEXT = { privacyVersion: '3.0.0', termsVersion: '3.1.0' };
const renewal = {
  action: 'accept-legal-update', expectedRevision: 1,
  acceptance: { ...acceptance.acceptance, ...NEXT },
};
const publish = (f, { privacyVersion, termsVersion }) => Object.assign(f.env, {
  CONSENT_PRIVACY_VERSION: privacyVersion, CONSENT_TERMS_VERSION: termsVersion,
});
const authorize = async (f, { privacyVersion, termsVersion }) => (await sessionGate.fetch(
  new Request('https://auth-gate.internal/__internal/authorize', {
    method: 'POST', headers: { origin: ORIGIN, cookie: f.cookie,
      'x-original-method': 'POST', 'x-original-route': '/v1/sync/control' },
  }), {
    DB: f.db, API_ORIGIN: ORIGIN, CONSENT_PRIVACY_VERSION: privacyVersion, CONSENT_TERMS_VERSION: termsVersion,
    API_RATE_LIMITER: { limit: async () => ({ success: true }) },
  })).status;
const rows = f => f.sqlite.prepare('SELECT * FROM health_legal_renewals').all().map(row => ({ ...row }));
const firstAcceptance = f => ({ ...f.sqlite.prepare('SELECT * FROM health_consent_acceptances').get() });

/** An account that accepted the first texts, then the texts changed. */
async function outdated(run) {
  const f = await fixture();
  try {
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 200);
    publish(f, NEXT);
    await run(f);
  } finally { f.close(); }
}

void test('accepting the new texts restores access and leaves the first acceptance and the session untouched', () => outdated(async f => {
  const before = firstAcceptance(f);
  const session = { ...f.sqlite.prepare('SELECT * FROM auth_sessions').get() };
  const old = await call(f, '/v1/consent/status');
  assert.equal(old.body.status, 'active');
  assert.equal('legalRenewal' in old.body, false);
  assert.equal(await authorize(f, NEXT), 401);

  const renewed = await call(f, '/v1/consent/renew', { body: renewal });
  assert.equal(renewed.status, 200);
  const [row] = rows(f);
  assert.deepEqual(row, { uid: f.uid, consent_revision: 1, privacy_version: '3.0.0', terms_version: '3.1.0',
    accepted_at_ms: row.accepted_at_ms, over_18_confirmed: 1 });
  const expected = { ...NEXT, acceptedAt: new Date(row.accepted_at_ms).toISOString() };
  const status = await apiWorker.fetch(new Request(ORIGIN + '/v1/consent/status', {
    method: 'POST', headers: { origin: ORIGIN, cookie: f.cookie, 'x-csrf-token': f.csrf },
  }), f.env);
  assert.match(status.headers.get('X-Logbook-Session-Expires-At-Ms'), /^[1-9]\d*$/);
  for (const body of [renewed.body, await status.json()]) {
    assert.deepEqual(body.legalRenewal, expected);
    // The encrypted archive carries this first acceptance.
    assert.equal(body.privacyVersion, acceptance.acceptance.privacyVersion);
    assert.equal(body.termsVersion, acceptance.acceptance.termsVersion);
    assert.equal(body.acceptedAt, new Date(before.accepted_at_ms).toISOString());
    assert.equal(body.revision, 1);
  }
  assert.equal(await authorize(f, NEXT), 200);
  // Only a pair that was accepted as a whole authorizes.
  assert.equal(await authorize(f, { ...NEXT, termsVersion: '2.5.0' }), 401);
  assert.equal(await authorize(f, { ...NEXT, privacyVersion: '2.5.0' }), 401);
  assert.equal(await authorize(f, { privacyVersion: '4.0.0', termsVersion: '4.0.0' }), 401);
  assert.deepEqual(firstAcceptance(f), before);
  assert.deepEqual({ ...f.sqlite.prepare('SELECT * FROM auth_sessions').get() }, session);

  // A repeated confirmation keeps the first proof.
  const again = await call(f, '/v1/consent/renew', { body: renewal });
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.legalRenewal, expected);
  assert.deepEqual(rows(f), [row]);
}));

void test('the diary, its key and its saves work under the renewed texts and stop without them', () => outdated(async f => {
  f.env.CLOUD_ACCOUNT_KEK_V1 = Buffer.alloc(32, 91).toString('base64');
  const sessionHash = await hashSessionSecret(f.cookie.split(';')[0].split('=')[1]);
  const witness = await hashSessionSecret(f.csrf);
  const claims = { uid: f.uid, authenticated: true, emailVerified: true, csrfVerified: true, rateGatePassed: true,
    sessionHash, fenceEpoch: 1, healthConsentRevision: 1 };
  const key = async () => Buffer.from(await releaseCloudAccountDataKey(f.db, f.env, claims)).toString('hex');
  const scope = { sessionWitness: witness, expectedFenceEpoch: 1, consentRevision: 1, expectedRecoveryGeneration: 2 };
  const batch = { ...scope, batchId: 'renewal-batch-0001', expectedRevision: 1, documents: [{ path: '', document: {
    _schemaVersion: 1, _sync: { protocolVersion: 4, revision: 2, consentRevision: 1 },
    _sealed: { format: 'thelogbook-cloud-document', version: 2, nonce: 'A'.repeat(32), ciphertext: 'B'.repeat(48) },
  } }] };
  const page = () => readOnlineSessionPage(f.env, claims, { after: null, expectedRevision: null, expectedRecoveryGeneration: 2 });

  publish(f, acceptance.acceptance);
  const original = await key();
  await finishOnlineConversion(f.env, claims, { ...scope, conversionId: 'renewal-empty-0001', expectedRevision: 0, documentCount: 0 });
  publish(f, NEXT);
  await assert.rejects(key());
  await assert.rejects(page());
  await assert.rejects(commitOnlineSessionBatch(f.env, claims, batch));
  assert.equal(count(f.sqlite, 'sync_documents'), 0);

  assert.equal((await call(f, '/v1/consent/renew', { body: renewal })).status, 200);
  assert.equal(await key(), original, 'the same archive key must stay in use');
  assert.equal((await commitOnlineSessionBatch(f.env, claims, batch)).outcome, 'committed');
  assert.equal((await page()).documents.length, 1);
}));

void test('a lost answer is settled by the readback, a lost write is not', () => outdated(async f => {
  const { prepare } = f.db;
  const failing = commits => {
    f.db.prepare = sql => {
      const statement = prepare.call(f.db, sql);
      if (!sql.includes('INSERT INTO health_legal_renewals')) return statement;
      return { bind: (...args) => ({ run: async () => {
        if (commits) await statement.bind(...args).run();
        throw new Error('lost');
      } }) };
    };
  };
  failing(false);
  assert.equal((await call(f, '/v1/consent/renew', { body: renewal })).status, 503);
  assert.equal(rows(f).length, 0);
  failing(true);
  assert.equal((await call(f, '/v1/consent/renew', { body: renewal })).status, 200);
  assert.equal(rows(f).length, 1);
}));

void test('an interrupted first acceptance can be renewed after the texts change', async () => {
  const f = await fixture();
  try {
    f.registry.exec(`CREATE TRIGGER synthetic_no_promote BEFORE UPDATE ON recovery_owner_fences
      WHEN NEW.status='active' BEGIN SELECT RAISE(ABORT, 'unavailable'); END`);
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 503);
    assert.equal(f.registry.prepare('SELECT status FROM recovery_owner_fences').get().status, 'pending');
    f.registry.exec('DROP TRIGGER synthetic_no_promote');
    publish(f, NEXT);
    const old = await call(f, '/v1/consent/status');
    assert.equal(old.status, 200);
    assert.equal(old.body.privacyVersion, acceptance.acceptance.privacyVersion);
    assert.equal(await authorize(f, NEXT), 401, 'the earlier texts still grant nothing');
    assert.equal((await call(f, '/v1/consent/renew', { body: renewal })).status, 200);
    assert.equal(await authorize(f, NEXT), 200);
  } finally { f.close(); }
});

void test('incomplete, outdated or foreign confirmations never renew', () => outdated(async f => {
  const change = patch => ({ ...renewal, acceptance: { ...renewal.acceptance, ...patch } });
  for (const body of [
    change({ acceptedTerms: false }), change({ acceptedHealthData: false }), change({ confirmsOver18: false }),
    change({ privacyVersion: '2.5.0' }), change({ termsVersion: '2.5.0' }), change({ extra: true }),
    { ...renewal, expectedRevision: 0 }, { ...renewal, expectedRevision: 2 }, { ...renewal, action: 'accept-initial' },
  ]) assert.equal((await call(f, '/v1/consent/renew', { body })).status, 400);
  assert.equal((await call(f, '/v1/consent/renew', { body: { ...renewal, expectedRevision: 3 } })).status, 409);
  assert.equal((await call(f, '/v1/consent/renew', { body: renewal, csrf: '' })).status, 403);
  f.sqlite.exec("UPDATE auth_principals SET status='disabled'");
  assert.equal((await call(f, '/v1/consent/renew', { body: renewal })).status, 401);
  assert.equal(rows(f).length, 0);
}));

void test('an account without consent uses the first acceptance, not a renewal', async () => {
  const f = await fixture();
  try {
    publish(f, NEXT);
    assert.equal((await call(f, '/v1/consent/renew', { body: renewal })).status, 409);
    assert.equal(rows(f).length, 0);
  } finally { f.close(); }
});

void test('a withdrawal wins over a renewal, before and after it', async () => {
  await outdated(async f => {
    // Armed only in the independent registry: the application still says active.
    f.registry.exec(`UPDATE recovery_owner_fences SET status='blocked',
      change_seq=change_seq+1`);
    assert.equal(f.registry.prepare('SELECT status FROM recovery_owner_fences').get().status, 'blocked');
    assert.equal(f.sqlite.prepare('SELECT status FROM sync_subjects').get().status, 'active');
    assert.equal((await call(f, '/v1/consent/renew', { body: renewal })).status, 503);
    assert.equal(rows(f).length, 0);
  });
  await outdated(async f => {
    assert.equal((await call(f, '/v1/consent/withdraw', { body: withdrawal })).status, 200);
    assert.equal((await call(f, '/v1/consent/renew', { body: renewal })).status, 409);
    assert.equal(rows(f).length, 0);
  });
  await outdated(async f => {
    assert.equal((await call(f, '/v1/consent/renew', { body: renewal })).status, 200);
    assert.equal((await call(f, '/v1/consent/withdraw', { body: withdrawal })).status, 200);
    assert.equal(await authorize(f, NEXT), 401);
    assert.equal((await call(f, '/v1/consent/status')).body.status, 'withdrawn');
    assert.equal(rows(f).length, 1, 'the proof is kept');
  });
});

void test('the database alone refuses altered, backdated or unnecessary renewals', () => outdated(async f => {
  const now = "(CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
  const insert = ({ verb = 'INSERT', revision = 1, privacy = '3.0.0', terms = '3.1.0', at = now } = {}) => f.sqlite.exec(
    `${verb} INTO health_legal_renewals VALUES ('${f.uid}',${revision},'${privacy}','${terms}',${at},1)`);
  assert.throws(() => insert({ at: now + '-1000' }), /legal-renewal-fenced/);
  assert.throws(() => insert({ revision: 3 }), /legal-renewal-fenced/);
  assert.throws(() => insert({ privacy: '2.5.0', terms: '2.5.0' }), /legal-renewal-fenced/);
  insert();
  assert.throws(() => insert({ verb: 'INSERT OR REPLACE' }), /legal-renewal-immutable/);
  assert.throws(() => f.sqlite.exec('UPDATE health_legal_renewals SET accepted_at_ms = 1'), /legal-renewal-immutable/);
  assert.equal(rows(f).length, 1);
  f.sqlite.exec("UPDATE auth_principals SET status='disabled'");
  assert.throws(() => insert({ privacy: '4.0.0' }), /legal-renewal-fenced/);
}));
