import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { hashSessionSecret } from '../../cloudflare/auth/session-gate.mjs';
import { issueVerifiedSession } from '../../cloudflare/auth/session-issuer.mjs';
import { recordKindeAccountErasureIntent } from '../../cloudflare/jobs/kinde-account-erasure-requests.mjs';
import { requireIndependentAccountAccess } from '../../cloudflare/recovery/account-erasure-denials.mjs';
import { maskEmail, parseOperatorRequest } from '../../cloudflare/jobs/kinde-operator-erasure.mjs';
import { d1For } from './cf06-kinde-erasure-fixture.mjs';
import { DAY, HOUR, MINUTE, operatorWorld } from './cf06-operator-erasure-fixture.mjs';

const activeSessions = (world, uid) => world.app.prepare(
  'SELECT COUNT(*) AS n FROM auth_sessions WHERE uid=? AND revoked_at_ms IS NULL').get(uid).n;
const outcomes = world => world.run({ azione: 'registro' }).then(({ ordini }) => ordini.map(row => row.risultato));

/** An ordinary owner request, accepted before Kinde lost the identity. */
async function ownerRequest(world, uid) {
  const { setCookies } = await issueVerifiedSession(world.env.DB.withSession('first-primary'), uid);
  const token = /^__Host-logbook_session=([^;]+)/.exec(setCookies[0])[1];
  return recordKindeAccountErasureIntent(world.env.DB, { uid, authEpoch: 1, sessionHash: await hashSessionSecret(token),
    receiptHash: '9'.repeat(64), authenticatedAtMs: Math.floor(Date.now() / 1000) * 1000 });
}

void test('an erasure requested by the user completes without the seven-day wait and leaves only the register', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('requested');
  const bystander = await world.createAccount('bystander');
  await issueVerifiedSession(world.env.DB.withSession('first-primary'), account.uid);
  const orderedAt = Date.now();
  const result = await world.run(await world.request(account.subject, 'richiesta-utente'));
  assert.equal(result.esito, 'eliminato', JSON.stringify(result));
  assert.ok(Date.now() - orderedAt < DAY);
  assert.deepEqual(world.kinde.deletes, [account.subject]);
  world.assertErased(account);
  world.assertUntouched(bystander);
  const register = await world.run({ azione: 'registro' });
  assert.deepEqual(register.ordini.map(({ utente, motivo, risultato }) => ({ utente, motivo, risultato })),
    [{ utente: account.uid, motivo: 'richiesta-utente', risultato: 'eliminato' }]);
  assert.match(register.ordini[0].ordinatoIl, /28\/12\/26.*ora di Roma/);
  assert.equal((await world.run({ azione: 'controlla', utente: account.uid })).stato, 'eliminato');
  await assert.rejects(issueVerifiedSession(world.env.DB.withSession('first-primary'), account.uid));
});

void test('a violation suspends access at once, waits seven days and then erases', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('violation');
  await issueVerifiedSession(world.env.DB.withSession('first-primary'), account.uid);
  const request = await world.request(account.uid, 'violazione');
  const orderedAt = Date.now();
  let waited = 0;
  const result = await world.run(request, { onSleep: async (_name, ms) => {
    if (Date.now() - orderedAt >= 7 * DAY) return;
    waited += 1;
    assert.ok(ms > 6 * DAY);
    assert.equal(activeSessions(world, account.uid), 0);
    await assert.rejects(issueVerifiedSession(world.env.DB.withSession('first-primary'), account.uid));
    world.assertUntouched(account);
  } });
  assert.equal(waited, 1);
  assert.equal(result.esito, 'eliminato');
  assert.ok(world.order(account.uid).started_at_ms >= orderedAt + 7 * DAY);
  world.assertErased(account);
});

void test('cancelling restores sign-in with data intact and a restarted instance cannot suspend again', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('cancelled');
  const request = await world.request(account.subject, 'altro');
  let cancelled;
  const first = await world.run(request, { instanceId: 'same-instance', onSleep: async () => {
    cancelled ??= await world.run({ azione: 'annulla', utente: account.subject });
  } });
  assert.equal(cancelled.esito, 'annullato');
  assert.equal(first.esito, 'annullato');
  world.assertUntouched(account);
  await issueVerifiedSession(world.env.DB.withSession('first-primary'), account.uid);
  assert.equal((await world.run(request, { instanceId: 'same-instance' })).esito, 'annullato');
  assert.equal(activeSessions(world, account.uid), 1);
  assert.equal((await world.run({ azione: 'annulla', utente: account.uid })).esito, 'niente-da-annullare');
  assert.equal((await world.run({ azione: 'riprendi', utente: account.uid })).esito, 'niente-da-riprendere');
  assert.deepEqual(await outcomes(world), ['annullato']);
  // A cancelled order never blocks a later, separately confirmed one.
  assert.equal((await world.run(await world.request(account.uid, 'richiesta-utente'))).esito, 'eliminato');
  assert.deepEqual(await outcomes(world), ['eliminato', 'annullato']);
});

void test('the safety switch stops new orders but not checks, cancellation or an order already placed', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('switch');
  for (const value of [undefined, '', 'true', 'enabled ']) {
    world.env.CF06_OPERATOR_ERASURE_ENABLED = value;
    assert.equal((await world.run(await world.request(account.uid, 'violazione'))).esito, 'interruttore-spento');
  }
  world.assertUntouched(account);
  assert.equal(world.order(account.uid), undefined);
  world.env.CF06_OPERATOR_ERASURE_ENABLED = 'enabled';
  const request = await world.request(account.uid, 'violazione');
  const result = await world.run(request, { onSleep: async () => { world.env.CF06_OPERATOR_ERASURE_ENABLED = undefined; } });
  assert.equal(result.esito, 'eliminato');
});

void test('confirmation codes expire, are bound to the account and need an explicit reason', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('code');
  const other = await world.createAccount('other');
  const request = await world.request(account.uid, 'violazione');
  const refused = async (payload, expected) => {
    assert.equal((await world.run(payload)).esito, expected);
    assert.equal(world.app.prepare('SELECT COUNT(*) AS n FROM kinde_operator_erasure_orders').get().n, 0);
  };
  await refused({ ...request, utente: other.uid }, 'codice-non-valido');
  await refused({ ...request, codice: request.codice.replace(/.$/, digit => digit === '0' ? '1' : '0') }, 'codice-non-valido');
  await refused({ azione: 'elimina', utente: account.uid, codice: request.codice }, 'motivo-mancante');
  // The reason offered for residual accounts cannot shorten another wait.
  await refused({ ...request, motivo: 'residuo' }, 'motivo-mancante');
  await refused({ ...await world.request(account.uid), utente: account.uid }, 'richiesta-non-valida');
  world.kinde.users.delete(account.subject);
  await refused(request, 'codice-non-valido');
  world.kinde.users.set(account.subject, { id: account.subject });
  world.advance(31 * MINUTE);
  await refused(request, 'codice-non-valido');
  await refused({ ...request, utente: 'kp_synthetic_unknown' }, 'non-trovato');
  world.assertUntouched(account);
  world.assertUntouched(other);
});

void test('one erasure executes at a time while waiting accounts do not block it', async (t) => {
  const world = await operatorWorld(t);
  const waiting = await world.createAccount('waiting');
  const first = await world.createAccount('first');
  const second = await world.createAccount('second');
  const [waitingRequest, firstRequest, secondRequest] = [await world.request(waiting.uid, 'altro'),
    await world.request(first.uid, 'richiesta-utente'), await world.request(second.uid, 'richiesta-utente')];
  await assert.rejects(world.run(waitingRequest, { onSleep: () => 'crash' }), /synthetic instance crash/);
  assert.equal((await world.run({ ...waitingRequest })).esito, 'gia-programmata');
  let duringFirst;
  const result = await world.run(firstRequest, { onSleep: async () => {
    if (duringFirst) return;
    duringFirst = await world.run(secondRequest, { onSleep: () => 'crash' }).catch(error => error.message);
    assert.notEqual(world.order(first.uid).started_at_ms, null);
    assert.equal(world.order(second.uid).started_at_ms, null);
    world.assertUntouched(second);
    assert.throws(() => world.app.prepare(`UPDATE kinde_operator_erasure_orders SET started_at_ms =
      CAST(strftime('%s','now') AS INTEGER) * 1000 + CAST(substr(strftime('%f','now'),4,3) AS INTEGER) WHERE uid=?`)
      .run(second.uid), /kinde-operator-erasure-order-fenced/);
  } });
  assert.equal(result.esito, 'eliminato');
  assert.equal((await world.run({ azione: 'riprendi', utente: second.uid })).esito, 'eliminato');
  world.assertUntouched(waiting);
  assert.deepEqual(world.kinde.deletes, [first.subject, second.subject]);
});

void test('both kinds of residual left by a manual Kinde deletion are found and closed without a DELETE', async (t) => {
  const world = await operatorWorld(t);
  const withData = await world.createAccount('p3-data');
  const alreadyErased = await world.createAccount('p4-stalled');
  const normal = await world.createAccount('normal');
  await ownerRequest(world, alreadyErased.uid);
  world.kinde.users.delete(withData.subject);
  world.kinde.users.delete(alreadyErased.subject);
  await world.engine(120);
  // The automatic engine alone correctly refuses to infer an erasure.
  assert.equal(world.count('kinde_account_erasure_completions', alreadyErased.uid), 0);
  assert.equal(world.principal(alreadyErased.uid).status, 'disabled');
  assert.equal(world.count('sync_documents', alreadyErased.uid), 0);

  const scan = await world.run({ azione: 'residui' });
  assert.deepEqual(scan.residui.map(row => row.utente).sort(), [withData.uid, alreadyErased.uid].sort());
  assert.deepEqual([scan.controllati, scan.nonVerificabili, scan.successivo], [3, 0, null]);
  assert.equal(scan.residui.find(row => row.utente === withData.uid).documentiCifrati, 3);
  for (const { perEliminare } of scan.residui) {
    const orderedAt = Date.now();
    // The code of the scan may have expired while the previous one completed.
    const result = await world.run(await world.request(perEliminare.utente));
    assert.equal(result.esito, 'eliminato', JSON.stringify(result));
    const order = world.order(perEliminare.utente);
    assert.equal(order.reason, 'residual');
    assert.ok(order.absent_confirmed_at_ms - order.absent_first_at_ms >= HOUR);
    assert.ok(order.started_at_ms >= orderedAt + HOUR && Date.now() - orderedAt < DAY);
  }
  world.assertErased(withData);
  world.assertErased(alreadyErased);
  world.assertUntouched(normal);
  assert.deepEqual(world.kinde.deletes, []);
  assert.deepEqual((await world.run({ azione: 'residui' })).residui, []);
});

void test('a residual that reappears on Kinde before the start is cancelled with its data intact', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('returning');
  const profile = world.kinde.users.get(account.subject);
  world.kinde.users.delete(account.subject);
  const result = await world.run(await world.request(account.uid), {
    onSleep: async () => { world.kinde.users.set(account.subject, profile); },
  });
  assert.equal(result.esito, 'annullato');
  assert.match(result.spiegazione, /di nuovo presente/);
  world.assertUntouched(account);
  await issueVerifiedSession(world.env.DB.withSession('first-primary'), account.uid);
});

void test('an identity that reappears after the start is deleted on Kinde, never declared absent', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('late-return');
  const profile = world.kinde.users.get(account.subject);
  world.kinde.users.delete(account.subject);
  let restored = false;
  const result = await world.run(await world.request(account.uid), { onSleep: async () => {
    if (restored || world.order(account.uid).started_at_ms === null) return;
    restored = true;
    world.kinde.users.set(account.subject, profile);
  } });
  assert.equal(restored, true);
  assert.equal(result.esito, 'eliminato');
  assert.deepEqual(world.kinde.deletes, [account.subject]);
  world.assertErased(account);
});

void test('a lost DELETE reply closes only after two absences observed after that DELETE', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('lost-reply');
  world.kinde.deleteFault = 'reply-lost';
  const result = await world.run(await world.request(account.uid, 'richiesta-utente'));
  assert.equal(result.esito, 'eliminato');
  assert.equal(world.kinde.deletes.length, 1);
  const progress = world.app.prepare('SELECT * FROM kinde_account_erasure_provider_progress WHERE uid=?').get(account.uid);
  const order = world.order(account.uid);
  assert.equal(progress.delete_acknowledged_at_ms, null);
  assert.ok(order.absent_first_at_ms >= progress.delete_started_at_ms);
  assert.ok(order.absent_confirmed_at_ms - order.absent_first_at_ms >= HOUR);
  world.assertErased(account);
});

void test('absences older than a lost DELETE are not reused as its proof', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('stale-absence');
  const profile = world.kinde.users.get(account.subject);
  world.kinde.users.delete(account.subject);
  world.kinde.deleteFault = 'reply-lost';
  let restored = false;
  const result = await world.run(await world.request(account.uid), { onSleep: async () => {
    if (restored || world.order(account.uid).started_at_ms === null) return;
    restored = true;
    world.kinde.users.set(account.subject, profile);
  } });
  assert.equal(result.esito, 'eliminato');
  assert.deepEqual(world.kinde.deletes, [account.subject]);
  const order = world.order(account.uid);
  const { delete_started_at_ms: deleteStartedAt } = world.app.prepare(
    'SELECT delete_started_at_ms FROM kinde_account_erasure_provider_progress WHERE uid=?').get(account.uid);
  assert.ok(deleteStartedAt > order.started_at_ms);
  assert.ok(order.absent_first_at_ms >= deleteStartedAt);
  world.assertErased(account);
});

void test('a refused DELETE never becomes an erasure and recovers when Kinde accepts it', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('refused');
  world.kinde.deleteFault = 'refused';
  await assert.rejects(world.run(await world.request(account.uid, 'richiesta-utente'), {
    onSleep: name => name === 'attesa 40' ? 'crash' : undefined,
  }), /synthetic instance crash/);
  assert.ok(world.kinde.deletes.length > 1);
  assert.equal(world.count('kinde_account_erasure_completions', account.uid), 0);
  assert.equal(world.principal(account.uid).status, 'disabled');
  assert.equal((await world.run({ azione: 'annulla', utente: account.uid })).esito, 'non-annullabile');
  assert.equal((await world.run({ azione: 'controlla', utente: account.uid })).stato, 'eliminazione in corso');
  world.kinde.deleteFault = null;
  assert.equal((await world.run({ azione: 'riprendi', utente: account.uid })).esito, 'eliminato');
  world.assertErased(account);
});

void test('a Kinde outage delays the erasure without losing it or inventing an absence', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('outage');
  world.kinde.users.delete(account.subject);
  const result = await world.run(await world.request(account.uid), { onSleep: async name => {
    if (name === 'attesa 1') world.kinde.outage = true;
    if (name === 'attesa 4') {
      assert.equal(world.order(account.uid).absent_confirmed_at_ms, null);
      assert.equal(world.order(account.uid).started_at_ms, null);
      world.kinde.outage = false;
    }
  } });
  assert.equal(result.esito, 'eliminato');
  world.kinde.outage = true;
  const blind = await world.createAccount('blind');
  await assert.rejects(world.run({ azione: 'controlla', utente: blind.uid }), error => {
    assert.equal(error.message, 'Operazione non riuscita: controlla account');
    return true;
  });
});

void test('cancelling a residual order never promises access to an account already being erased', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('already-decided');
  world.app.prepare(`INSERT INTO kinde_account_erasure_intents
    (uid,auth_epoch,receipt_hash,reauthenticated_at_ms,confirmed_at_ms) VALUES (?,1,?,?,?)`)
    .run(account.uid, 'a'.repeat(64), Date.now() - 1000, Date.now());
  world.kinde.users.delete(account.subject);
  await world.engine(40);
  assert.equal(world.principal(account.uid).status, 'disabled');
  let cancelled;
  const result = await world.run(await world.request(account.uid), { onSleep: async () => {
    cancelled ??= await world.run({ azione: 'annulla', utente: account.uid });
  } });
  for (const { esito, spiegazione } of [cancelled, result]) {
    assert.equal(esito, 'annullato');
    assert.match(spiegazione, /resta bloccato/);
  }
});

void test('a paused engine or a changed Recovery generation never starts an irreversible step', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('paused');
  const request = await world.request(account.uid, 'richiesta-utente');
  world.env.CF06_PROVIDER_ERASURE_ENABLED = undefined;
  await assert.rejects(world.run(request, { onSleep: name => {
    assert.equal(world.order(account.uid).started_at_ms, null);
    return name === 'attesa 3' ? 'crash' : undefined;
  } }), /synthetic instance crash/);
  world.assertUntouched(account);
  world.env.CF06_PROVIDER_ERASURE_ENABLED = 'enabled';
  world.recovery.exec("UPDATE recovery_control SET mode='sealed', generation=3");
  await assert.rejects(world.run({ azione: 'riprendi', utente: account.uid }), /Operazione non riuscita/);
  world.assertUntouched(account);
  world.recovery.exec("UPDATE recovery_control SET mode='open', generation=4");
  await assert.rejects(world.run({ azione: 'annulla', utente: account.uid }), /Operazione non riuscita/);
  world.env.CF06_RECOVERY_GENERATION = '4';
  assert.equal((await world.run({ azione: 'annulla', utente: account.uid })).esito, 'annullato');
  for (const pin of [undefined, '', '0', '04', 4]) {
    world.env.CF06_RECOVERY_GENERATION = pin;
    assert.equal((await world.run({ azione: 'residui' })).esito, 'non-configurato');
  }
});

void test('lost D1 replies and crashes at every write repeat neither the order nor the DELETE', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('crash');
  const request = await world.request(account.uid, 'richiesta-utente');
  const seen = new Set();
  const reliable = world.env.DB;
  world.env.DB = d1For(world.app, { afterWrite(sql) {
    // The row is committed, then its first reply is lost.
    if (!sql.includes('operator') || seen.has(sql)) return;
    seen.add(sql);
    throw new Error('synthetic private D1 detail');
  } });
  for (let restart = 0; restart < 3; restart += 1) {
    await assert.rejects(world.run(request, { instanceId: 'crashing', onSleep: () => 'crash' }), /synthetic instance crash/);
  }
  assert.ok(seen.size >= 3, 'order, start and intent replies were lost');
  assert.equal((await world.run(request, { instanceId: 'crashing' })).esito, 'eliminato');
  assert.equal(world.app.prepare('SELECT COUNT(*) AS n FROM kinde_operator_erasure_orders').get().n, 1);
  assert.deepEqual(world.kinde.deletes, [account.subject]);
  world.env.DB = reliable;
  assert.equal((await world.run(request, { instanceId: 'crashing' })).esito, 'eliminato');
  world.assertErased(account);
});

void test('two instances following the same order converge on one erasure', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('twins');
  let twin;
  const result = await world.run(await world.request(account.uid, 'richiesta-utente'), { onSleep: async () => {
    twin ??= await world.run({ azione: 'riprendi', utente: account.uid });
  } });
  assert.deepEqual([result.esito, twin.esito], ['eliminato', 'eliminato']);
  assert.deepEqual(world.kinde.deletes, [account.subject]);
});

void test('the register is immutable and an erased account stays closed when an old application copy returns', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('restored');
  assert.equal(await requireIndependentAccountAccess(world.env.RECOVERY_DB, account.uid), 2);
  assert.equal((await world.run(await world.request(account.uid, 'richiesta-utente'))).esito, 'eliminato');
  const order = world.order(account.uid);
  for (const sql of ['DELETE FROM kinde_operator_erasure_orders', "UPDATE kinde_operator_erasure_orders SET reason='other'",
    'UPDATE kinde_operator_erasure_orders SET cancelled_at_ms=completed_at_ms']) {
    assert.throws(() => world.app.exec(sql), /kinde-operator-erasure-order-(retained|fenced)/);
  }
  assert.deepEqual(world.order(account.uid), order);
  assert.equal((await world.run({ azione: 'annulla', utente: account.uid })).esito, 'non-annullabile');
  // An older application database would show the account active again; every
  // access also asks the independent registry, which is not restored with it.
  await assert.rejects(requireIndependentAccountAccess(world.env.RECOVERY_DB, account.uid),
    /independent-recovery-fence-unavailable/);
});

void test('residual scan is bounded and resumes from the returned position', async (t) => {
  const world = await operatorWorld(t);
  const all = [];
  for (let index = 0; index < 19; index += 1) all.push(await world.createAccount('page' + index, { health: false }));
  for (const { subject } of all) world.kinde.users.delete(subject);
  const first = await world.run({ azione: 'residui' });
  assert.deepEqual([first.controllati, first.residui.length], [16, 16]);
  assert.match(first.spiegazione, /"dopo"/);
  const second = await world.run({ azione: 'residui', dopo: first.successivo });
  assert.deepEqual([second.controllati, second.successivo], [3, null]);
  assert.deepEqual([...first.residui, ...second.residui].map(row => row.utente).sort(), all.map(row => row.uid).sort());
});

void test('dashboard results never contain an email, a Kinde ID or a credential', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('mario-rossi');
  const results = [await world.run({ azione: 'controlla', utente: account.subject })];
  assert.equal(results[0].email, 'm***@e***.test');
  results.push(await world.run(await world.request(account.uid, 'richiesta-utente')), await world.run({ azione: 'registro' }));
  world.kinde.users.delete(account.subject);
  results.push(await world.run({ azione: 'residui' }));
  const text = JSON.stringify(results) + JSON.stringify(world.app.prepare('SELECT * FROM kinde_operator_erasure_orders').all());
  assert.doesNotMatch(text, /mario|rossi|example\.test|kp_|secret|Bearer|synthetic-v1/i);
});

void test('request validation rejects unknown, misspelled and malformed input', () => {
  const uid = 'k_' + 'a'.repeat(43);
  for (const payload of [null, undefined, 'residui', [], {}, { azione: 'toString' }, { azione: 'Residui' },
    { azione: 'controlla' }, { azione: 'controlla', utente: 'nome@example.test' }, { azione: 'controlla', utente: uid, extra: 1 },
    { azione: 'elimina', utente: uid }, { azione: 'elimina', utente: uid, codice: 'x' },
    { azione: 'elimina', utente: uid, codice: 'abcdefgh-' + '0'.repeat(16), motivazione: 'violazione' },
    { azione: 'elimina', utente: uid, codice: 'abcdefgh-' + '0'.repeat(16), motivo: 'constructor' },
    { azione: 'elimina', utente: [uid, uid], codice: 'abcdefgh-' + '0'.repeat(16), motivo: 'altro' },
    { azione: 'residui', dopo: 'kp_abc' }, { azione: 'registro', utente: uid }]) {
    assert.ok('errore' in parseOperatorRequest(payload), JSON.stringify(payload));
  }
  assert.ok(!('errore' in parseOperatorRequest({ azione: 'residui' })));
  for (const value of [undefined, 'no-at', 'a@b', '<x>@y', 'a b@example.test', 'x@' + 'y'.repeat(400) + '.it']) {
    assert.equal(maskEmail(value), null);
  }
  assert.equal(maskEmail('nome.cognome@posta.esempio.it'), 'n***@p***.it');
});
