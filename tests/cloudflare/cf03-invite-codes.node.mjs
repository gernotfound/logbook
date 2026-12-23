import assert from 'node:assert/strict';
import { test } from 'node:test';
import { INVITE_COOKIE, normalizeInviteCode } from '../../cloudflare/auth/invite-codes.mjs';
import { routePublicFitnessFirstPartyApi } from '../../cloudflare/first-party-api-candidate.mjs';
import { runInviteCodes } from '../../cloudflare/jobs/invite-codes-operator.mjs';
import { CALLBACK, fixture, ORIGIN, START } from './kinde-http-worker-fixture.mjs';

const REGISTER = '/api/auth/kinde/register';
const INVITE = '/api/auth/invite';
const step = { do: (_name, _config, callback) => callback() };

async function world(t) {
  const f = await fixture();
  t.after(() => f.close());
  const count = table => f.sqlite.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n;
  const operator = payload => runInviteCodes({ payload }, step, f.env);
  const enter = code => {
    const request = f.post(INVITE);
    request.headers.set('x-logbook-invite-code', code);
    return f.rawHandler(request, f.env);
  };
  const cookieFor = async code => (await enter(code)).headers.get('set-cookie').split(';')[0];
  const begin = async (invite, path = REGISTER) => {
    const started = await f.rawHandler(f.post(path, invite), f.env);
    assert.equal(started.status, 303);
    const url = new URL(started.headers.get('location'));
    if (url.origin === ORIGIN) return { refused: url.search };
    f.setNonce(url.searchParams.get('nonce'));
    return { state: url.searchParams.get('state'), nonce: url.searchParams.get('nonce'), cookie: started.headers.getSetCookie()[0].split(';')[0] };
  };
  const finish = (attempt, invite) => f.rawHandler(new Request(ORIGIN + CALLBACK
    + '?code=synthetic&scope=openid%20email%20profile&state=' + attempt.state,
  { headers: { cookie: attempt.cookie + '; ' + invite } }), f.env);
  const login = async (invite, path) => finish(await begin(invite, path), invite);
  return { f, count, operator, enter, cookieFor, begin, finish, login };
}

void test('an operator creates, lists and revokes codes without storing a usable code', async t => {
  const { f, operator, enter } = await world(t);
  const created = await operator({ azione: 'crea', quanti: 2 });
  assert.deepEqual(created.codici.map(item => item.numero), [1, 2]);
  const [first, second] = created.codici;
  assert.match(first.codice, /^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){2}$/);
  assert.notEqual(first.codice, second.codice);
  const stored = JSON.stringify(f.sqlite.prepare('SELECT * FROM invite_codes').all());
  assert.ok(!stored.includes(normalizeInviteCode(first.codice)));

  assert.equal((await enter(second.codice)).status, 204);
  assert.deepEqual((await operator({ azione: 'elenco' })).codici.map(item => [item.numero, item.finisceCon, item.stato]), [
    [2, second.codice.slice(-4), 'inserito, nessun account creato'], [1, first.codice.slice(-4), 'mai usato'],
  ]);
  assert.equal((await operator({ azione: 'revoca', numero: 1 })).esito, 'revocato');
  assert.equal((await operator({ azione: 'revoca', numero: 1 })).esito, 'revocato', 'a retry reports the same result');
  assert.equal((await enter(first.codice)).status, 403);
  assert.equal((await operator({ azione: 'revoca', numero: 9 })).esito, 'non-trovato');
  for (const payload of [null, [], {}, { azione: 'toString' }, { azione: 'crea', quanti: 0 }, { azione: 'crea', quanti: 21 },
    { azione: 'crea', quanti: '2' }, { azione: 'revoca' }, { azione: 'elenco', numero: 1 }]) {
    assert.equal((await operator(payload)).esito, 'richiesta-non-valida', JSON.stringify(payload));
  }
});

void test('a database failure never leaves a valid code that was not shown', async t => {
  const { f, count } = await world(t);
  const stored = new Map();
  let fail = true;
  const db = f.env.DB;
  const env = { DB: { withSession: mode => ({ prepare(sql) {
    if (fail && sql.includes('SELECT invite_id')) { fail = false; throw new Error('reply lost'); }
    return db.withSession(mode).prepare(sql);
  } }) } };
  // Workflows keep the result of a completed step and retry only the failed one.
  const durable = { async do(name, _config, callback) {
    if (!stored.has(name)) {
      try { stored.set(name, await callback()); }
      catch { stored.set(name, await callback()); }
    }
    return stored.get(name);
  } };
  const created = await runInviteCodes({ payload: { azione: 'crea' } }, durable, env);
  assert.equal(created.codici.length, 1);
  assert.equal(count('invite_codes'), 1);
});

void test('sign-in and registration are refused without a valid code, before Kinde is involved', async t => {
  const { f, count, begin, enter, operator } = await world(t);
  for (const cookie of ['', INVITE_COOKIE + '=ZZZZZZZZZZZZ', INVITE_COOKIE + '=short',
    INVITE_COOKIE + '=ZZZZZZZZZZZZ; ' + INVITE_COOKIE + '=ZZZZZZZZZZZY']) {
    for (const path of [START, REGISTER]) assert.deepEqual(await begin(cookie, path), { refused: '?invito=richiesto' });
  }
  assert.equal(count('auth_oauth_attempts'), 0);
  for (const code of ['', 'ZZZZ-ZZZZ-ZZZZ', 'x'.repeat(41), "' OR 1=1 --"]) {
    const response = await enter(code);
    assert.equal(response.status, 403);
    assert.equal(response.headers.has('set-cookie'), false);
  }
  const transfer = f.post(REGISTER);
  transfer.headers.set('accept', 'application/json');
  transfer.headers.set('x-logbook-guest-transfer-intent', 'a'.repeat(32));
  assert.equal((await f.rawHandler(transfer, f.env)).status, 403);
  f.setRate(false);
  const [{ codice }] = (await operator({ azione: 'crea' })).codici;
  assert.equal((await enter(codice)).status, 429, 'guessing shares the network budget');
});

void test('one code admits one account, which can come back from another device', async t => {
  const { f, count, operator, enter, cookieFor, login } = await world(t);
  const [{ codice }, { codice: other }] = (await operator({ azione: 'crea', quanti: 2 })).codici;
  const opened = await enter(' ' + codice.toLowerCase().replaceAll('-', ' ') + ' ');
  assert.equal(opened.status, 204);
  assert.match(opened.headers.get('set-cookie'),
    /^__Host-logbook_invite=[0-9A-Z]{12}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=34560000$/);
  const invite = await cookieFor(codice);
  assert.equal((await login(invite)).headers.get('location'), ORIGIN + '/');
  const owner = f.sqlite.prepare('SELECT uid FROM invite_codes WHERE invite_id = 1').get().uid;
  assert.match(owner, /^k_/);
  assert.equal((await operator({ azione: 'revoca', numero: 1 })).esito, 'non-revocabile');

  // Same person, second device: the same code opens the page again.
  assert.equal((await login(await cookieFor(codice), START)).headers.get('location'), ORIGIN + '/');

  f.setSubject('kp_somebody_else_12345');
  const refused = await login(invite);
  assert.equal(refused.headers.get('location'), ORIGIN + '/?invito=non-associato');
  assert.equal(refused.headers.getSetCookie().length, 0);
  assert.equal(count('auth_principals'), 1);

  // The admitted owner signing in on a device opened with a free code does not spend it.
  f.setSubject('kp_synthetic_user_20261114');
  assert.equal((await login(await cookieFor(other), START)).headers.get('location'), ORIGIN + '/');
  assert.equal(f.sqlite.prepare('SELECT uid FROM invite_codes WHERE invite_id = 2').get().uid, null);
  f.setSubject('kp_somebody_else_12345');
  assert.equal((await login(await cookieFor(other))).headers.get('location'), ORIGIN + '/');
  assert.equal(count('auth_principals'), 2);
});

void test('knowing the credentials of an account is not enough without a code that may open it', async t => {
  const { f, count, operator, cookieFor, begin, finish, login } = await world(t);
  const { codici } = await operator({ azione: 'crea', quanti: 3 });
  const [mine, theirs, free] = await Promise.all(codici.map(item => cookieFor(item.codice)));
  const home = ORIGIN + '/';
  assert.equal((await login(mine)).headers.get('location'), home);
  f.setSubject('kp_somebody_else_12345');
  assert.equal((await login(theirs)).headers.get('location'), home);
  const sessions = count('auth_sessions');

  // The other person authenticates at Kinde as the first account.
  f.setSubject('kp_synthetic_user_20261114');
  const refusedWith = async (attempt, invite) => {
    const refused = await finish(attempt, invite);
    assert.equal(refused.headers.get('location'), ORIGIN + '/?invito=non-associato');
    assert.equal(refused.headers.getSetCookie().length, 0);
    assert.equal(count('auth_sessions'), sessions);
  };
  await refusedWith(await begin(theirs, START), theirs);
  await refusedWith(await begin(mine, START), '');
  const attempt = await begin(free, START);
  assert.equal((await operator({ azione: 'revoca', numero: 3 })).esito, 'revocato');
  await refusedWith(attempt, free);
  assert.equal((await login(mine, START)).headers.get('location'), home);
});

void test('two people finishing a registration with the same code get one account', async t => {
  const { f, count, operator, cookieFor, begin, finish } = await world(t);
  const [{ codice }] = (await operator({ azione: 'crea' })).codici;
  const invite = await cookieFor(codice);
  const [first, second] = [await begin(invite), await begin(invite)];
  f.setNonce(first.nonce);
  assert.equal((await finish(first, invite)).headers.get('location'), ORIGIN + '/');
  f.setNonce(second.nonce);
  f.setSubject('kp_somebody_else_12345');
  assert.equal((await finish(second, invite)).headers.get('location'), ORIGIN + '/?invito=non-associato');
  assert.equal(count('auth_principals'), 1);
  assert.equal(count('auth_sessions'), 1);
});

void test('a revocation during the hosted login still prevents the account', async t => {
  const { count, operator, cookieFor, begin, finish } = await world(t);
  const [{ codice, numero }] = (await operator({ azione: 'crea' })).codici;
  const invite = await cookieFor(codice);
  const attempt = await begin(invite);
  assert.equal((await operator({ azione: 'revoca', numero })).esito, 'revocato');
  const refused = await finish(attempt, invite);
  assert.equal(refused.headers.get('location'), ORIGIN + '/?invito=non-associato');
  assert.equal(count('auth_principals'), 0);
  assert.equal(count('auth_sessions'), 0);
  assert.deepEqual(await begin(invite, START), { refused: '?invito=richiesto' });
});

void test('the code of a deleted account stays spent', async t => {
  const { f, operator, cookieFor, enter, login } = await world(t);
  const [{ codice }] = (await operator({ azione: 'crea' })).codici;
  assert.equal((await login(await cookieFor(codice))).headers.get('location'), ORIGIN + '/');
  f.sqlite.exec("UPDATE auth_principals SET status = 'deleted'");
  assert.equal((await enter(codice)).status, 403);
});

void test('SQL keeps revocation and link final and exclusive', async t => {
  const { f, operator, cookieFor, login } = await world(t);
  const { codici } = await operator({ azione: 'crea', quanti: 2 });
  await login(await cookieFor(codici[0].codice));
  await operator({ azione: 'revoca', numero: 2 });
  for (const sql of [
    'UPDATE invite_codes SET revoked_at_ms = NULL WHERE invite_id = 2',
    'UPDATE invite_codes SET uid = NULL, linked_at_ms = NULL WHERE invite_id = 1',
    'UPDATE invite_codes SET revoked_at_ms = created_at_ms WHERE invite_id = 1',
    'UPDATE invite_codes SET first_entered_at_ms = NULL WHERE invite_id = 1',
    'DELETE FROM invite_codes WHERE invite_id = 2',
  ]) assert.throws(() => f.sqlite.exec(sql), /invite-code|CHECK/, sql);
});

void test('the gateway forwards the typed code only to the invite route', async () => {
  const seen = [];
  const env = { APP_ORIGIN: ORIGIN, D1_API: {}, KINDE_HTTP: { async fetch(request) {
    seen.push([new URL(request.url).pathname, request.headers.get('x-logbook-invite-code')]);
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  } } };
  for (const path of [INVITE, START]) {
    const response = await routePublicFitnessFirstPartyApi(new Request(ORIGIN + path, { method: 'POST',
      headers: { origin: ORIGIN, 'x-logbook-invite-code': 'TEST' } }), env);
    assert.equal(response.status, 204);
  }
  assert.deepEqual(seen, [[INVITE, 'TEST'], [START, null]]);
  assert.equal((await routePublicFitnessFirstPartyApi(new Request(ORIGIN + INVITE, { method: 'POST',
    headers: { origin: 'https://evil.example' } }), env)).status, 403);
});
