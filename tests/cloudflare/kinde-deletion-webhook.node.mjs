import test from 'node:test';
import assert from 'node:assert/strict';
import { errors, generateKeyPair, SignJWT } from 'jose';
import { acceptKindeDeletionWebhook } from '../../cloudflare/auth/kinde-deletion-webhook.mjs';
import { deriveKindeOwnerId } from '../../cloudflare/auth/kinde-owner-id.mjs';

const ISSUER = 'https://synthetic-tenant.kinde.com';
const SUBJECT = 'kp_synthetic0001';
const DAY = 86_400_000;
const { privateKey, publicKey } = await generateKeyPair('RS256');
const uid = await deriveKindeOwnerId(ISSUER, SUBJECT);
const iso = ms => new Date(ms).toISOString();
const claims = (change = {}) => ({
  type: 'user.deleted', event_id: 'event_synthetic_1', data: { user: { id: SUBJECT } },
  timestamp: iso(Date.now() - 1000), event_timestamp: iso(Date.now() - 2000), ...change,
});

/** Records every statement; `first` answers the reads in order. */
function database({ first = [], run = () => ({}) } = {}) {
  const calls = [];
  const statement = sql => ({
    bind: (...args) => ({
      first: async () => { calls.push(['first', args]); return first.shift()?.(args) ?? null; },
      run: async () => { calls.push(['run', args]); return run(sql, args); },
    }),
  });
  return { calls, withSession: mode => { assert.equal(mode, 'first-primary'); return { prepare: statement }; } };
}
async function deliver(db, payload = claims(), { keys = async () => publicKey, issuer = ISSUER, headers = {}, body } = {}) {
  const token = body ?? await new SignJWT(payload).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).sign(privateKey);
  const response = await acceptKindeDeletionWebhook(new Request('https://app.invalid/api/auth/kinde/deletion/event', {
    method: 'POST', headers: { 'Content-Type': 'application/jwt', ...headers }, body: token,
  }), db, issuer, keys);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.status;
}

void test('only a well-formed, recent user.deleted event reaches the database', async () => {
  const now = Date.now();
  for (const [name, change] of [
    ['another event', { type: 'user.updated' }],
    ['missing event id', { event_id: undefined }],
    ['malformed event id', { event_id: 'event_' }],
    ['missing user', { data: {} }],
    ['malformed user', { data: { user: { id: 'someone' } } }],
    ['missing delivery time', { timestamp: undefined }],
    ['non-canonical time', { event_timestamp: '2026-12-24T00:00:00Z' }],
    ['impossible date', { event_timestamp: '2026-02-30T00:00:00.000Z' }],
    ['delivery before the event', { timestamp: iso(now - 5000), event_timestamp: iso(now - 1000) }],
    ['delivery too old', { timestamp: iso(now - 2 * DAY), event_timestamp: iso(now - 2 * DAY) }],
    ['delivery in the future', { timestamp: iso(now + 60_000) }],
  ]) {
    const db = database();
    assert.equal(await deliver(db, claims(change)), 400, name);
    assert.deepEqual(db.calls, [], name);
  }
});

void test('requests with cookies, credentials, another type or a declared oversize are refused unread', async () => {
  const keys = async () => assert.fail('signature must not be checked');
  for (const headers of [{ 'Content-Type': 'application/json' }, { Cookie: 'a=b' }, { Authorization: 'Bearer x' },
    { 'Content-Length': '32769' }, { 'Content-Length': 'many' }]) {
    const db = database();
    assert.equal(await deliver(db, claims(), { headers, keys }), 400, JSON.stringify(headers));
    assert.deepEqual(db.calls, []);
  }
  assert.equal(await deliver(database(), claims(), { keys, body: 'not-a-token' }), 400);
});

void test('a false signature is final, unavailable keys are retried', async () => {
  const other = await generateKeyPair('RS256');
  assert.equal(await deliver(database(), claims(), { keys: async () => other.publicKey }), 400);
  for (const error of [new errors.JWKSTimeout(), new errors.JWKSNoMatchingKey(), new errors.JWKSInvalid(),
    new errors.JWKSMultipleMatchingKeys(), new TypeError('fetch failed')]) {
    const db = database();
    assert.equal(await deliver(db, claims(), { keys: async () => { throw error; } }), 503, error.name);
    assert.deepEqual(db.calls, []);
  }
});

void test('an invalid issuer or missing database is an outage, never an accepted event', async () => {
  for (const issuer of ['http://synthetic-tenant.kinde.com', 'https://synthetic-tenant.kinde.com/', 'https://kinde.invalid', undefined]) {
    assert.equal((await acceptKindeDeletionWebhook(new Request('https://app.invalid/', { method: 'POST', body: 'a.b.c' }),
      database(), issuer)).status, 503, String(issuer));
  }
  assert.equal(await deliver(null), 503);
  assert.equal(await deliver({}), 503);
});

void test('a repeated event is accepted only for the same owner, id and time', async () => {
  const payload = claims();
  const stored = { uid, event_id: payload.event_id, event_at_ms: Date.parse(payload.event_timestamp) };
  for (const [change, status] of [[{}, 200], [{ uid: 'k_other' }, 503], [{ event_id: 'event_other' }, 503], [{ event_at_ms: 1 }, 503]]) {
    const db = database({ first: [() => ({ ...stored, ...change })] });
    assert.equal(await deliver(db, payload), status, JSON.stringify(change));
    assert.equal(db.calls.some(([kind]) => kind === 'run'), false);
  }
});

void test('the event counts only after the exact receipt is read back', async () => {
  const payload = claims();
  const eventAt = Date.parse(payload.event_timestamp);
  let inserted;
  const reads = change => [() => null, () => ({ uid }), () => inserted
    && { uid, event_id: inserted[0], event_at_ms: inserted[1], jwt_sha256: inserted[2], ...change }];
  const attempt = async (change, fail) => {
    inserted = undefined;
    return deliver(database({ first: reads(change), run: (_sql, args) => {
      if (fail !== 'before-commit') inserted = args;
      if (fail) throw new Error('synthetic D1 failure');
    } }), payload);
  };
  assert.equal(await attempt({}), 200);
  assert.deepEqual([inserted[0], inserted[1], inserted[3]], [payload.event_id, eventAt, uid]);
  assert.match(inserted[2], /^[a-f0-9]{64}$/);
  assert.equal(await attempt({}, 'lost-reply'), 200);
  assert.equal(await attempt({}, 'before-commit'), 503);
  for (const change of [{ uid: 'k_other' }, { event_id: 'event_other' }, { event_at_ms: 1 }, { jwt_sha256: 'a'.repeat(64) }]) {
    assert.equal(await attempt(change), 503, JSON.stringify(change));
  }
});

void test('an event for an account that is not being deleted is ignored without writing', async () => {
  const db = database();
  assert.equal(await deliver(db), 200);
  assert.deepEqual(db.calls.map(([kind]) => kind), ['first', 'first']);
});
