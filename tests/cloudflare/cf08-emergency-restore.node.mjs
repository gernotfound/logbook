import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { unwrapCloudAccountDataKey } from '../../cloudflare/api/cloud-key-crypto.mjs';
import { issueVerifiedSession } from '../../cloudflare/auth/session-issuer.mjs';
import { requireIndependentAccountAccess } from '../../cloudflare/recovery/account-erasure-denials.mjs';
import { APP_OWNERS_SQL, classifyOwners, RECOVERY_OWNERS_SQL, reconciliationSql }
  from '../../scripts/plan-d1-emergency-restore.mjs';
import { d1For } from './cf06-kinde-erasure-fixture.mjs';
import { followDate, operatorWorld } from './cf06-operator-erasure-fixture.mjs';

const KEK = Buffer.alloc(32, 71).toString('base64');
const schema = db => db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name').all().map(row => ({ ...row }));
const ownerTables = db => db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name)
  .filter(name => db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name='uid'").get(name));
const code = (db, id, uid = null) => db.prepare(`INSERT INTO invite_codes
  (invite_id,code_hash,code_suffix,created_at_ms,uid,linked_at_ms) VALUES (?,?,'ABCD',1,?,?)`)
  .run(id, String(id).repeat(64), uid, uid && 2);

/** Time Travel rewinds the application D1 alone; Recovery stays current. */
function timeTravel(t, world) {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-cf08-emergency-'));
  const file = join(dir, 'restore-point.sqlite');
  world.app.prepare('VACUUM INTO ?').run(file);
  return () => {
    const restored = new DatabaseSync(file);
    t.after(() => { restored.close(); rmSync(dir, { recursive: true, force: true }); });
    restored.exec('PRAGMA foreign_keys = ON');
    followDate(t, restored);
    world.env.DB = d1For(restored);
    return restored;
  };
}
const planFor = (world, restored) => classifyOwners({
  app: restored.prepare(APP_OWNERS_SQL).all(), recovery: world.recovery.prepare(RECOVERY_OWNERS_SQL).all(),
});

void test('an emergency restore recovers diaries and erases again whoever left after the restore point', async (t) => {
  const world = await operatorWorld(t);
  const kept = await world.createAccount('kept');
  const erased = await world.createAccount('erased');
  const withdrawn = await world.createAccount('withdrawn');
  const identityOnly = await world.createAccount('identity-only', { health: false });
  const { setCookies } = await issueVerifiedSession(world.env.DB.withSession('first-primary'), kept.uid);
  assert.ok(setCookies.length);
  code(world.app, 1, erased.uid);
  code(world.app, 2);
  const restore = timeTravel(t, world);

  // After the restore point: one erasure, one withdrawal, one registration, one corruption.
  assert.equal((await world.run(await world.request(erased.subject, 'richiesta-utente'))).esito, 'eliminato');
  world.assertErased(erased);
  world.recovery.prepare("UPDATE recovery_owner_fences SET status='blocked', change_seq=change_seq+1 WHERE uid=?")
    .run(withdrawn.uid);
  const late = await world.createAccount('late');
  world.app.exec('DROP TRIGGER online_sync_document_update_fence');
  world.app.prepare("UPDATE sync_documents SET envelope_json='{}' WHERE uid=?").run(kept.uid);

  const restored = restore();
  const n = (table, uid) => restored.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE uid=?`).get(uid).n;
  assert.equal(n('sync_documents', erased.uid), 3, 'the raw restore brings erased data back');
  await assert.rejects(requireIndependentAccountAccess(world.env.RECOVERY_DB, erased.uid));

  const plan = planFor(world, restored);
  assert.deepEqual(plan.keep.toSorted(), [kept.uid, identityOnly.uid].toSorted());
  assert.deepEqual(plan.purge.toSorted(), [erased.uid, withdrawn.uid].toSorted());
  assert.deepEqual([plan.resume, plan.unknown], [[], [late.uid]]);

  const before = schema(restored);
  restored.exec(reconciliationSql(plan));
  assert.deepEqual(schema(restored), before, 'every fence is back');
  assert.deepEqual(restored.prepare('PRAGMA foreign_key_check').all(), []);
  for (const { uid } of [erased, withdrawn]) {
    for (const table of ownerTables(restored)) assert.equal(n(table, uid), 0, table);
  }
  assert.equal(restored.prepare('SELECT COUNT(*) AS n FROM auth_sessions WHERE revoked_at_ms IS NULL').get().n, 0);
  assert.equal(restored.prepare('SELECT COUNT(*) AS n FROM invite_codes WHERE revoked_at_ms IS NULL').get().n, 0);

  // The survivor signs in again and the independently kept KEK opens the diary key.
  assert.deepEqual([n('sync_documents', kept.uid), n('auth_principals', identityOnly.uid)], [3, 1]);
  assert.equal(restored.prepare("SELECT envelope_json AS e FROM sync_documents WHERE uid=? AND path=''").get(kept.uid).e,
    '{"_sealed":"ciphertext-only"}');
  await requireIndependentAccountAccess(world.env.RECOVERY_DB, kept.uid);
  assert.ok((await issueVerifiedSession(world.env.DB.withSession('first-primary'), kept.uid)).setCookies.length);
  const key = { ...restored.prepare(`SELECT uid, format, version, key_version AS keyVersion, iv, ciphertext, tag
    FROM cloud_account_keys WHERE uid=?`).get(kept.uid) };
  assert.deepEqual(await unwrapCloudAccountDataKey(kept.uid, key, KEK), new Uint8Array(32).fill(9));
  await assert.rejects(unwrapCloudAccountDataKey(kept.uid, key, Buffer.alloc(32, 72).toString('base64')));

  // Reapplying after a lost reply changes nothing.
  const again = planFor(world, restored);
  assert.deepEqual(again.purge, []);
  assert.deepEqual(again.unknown.toSorted(), [erased.uid, late.uid, withdrawn.uid].toSorted());
});

const decide = (world, uid) => world.app.prepare(`INSERT INTO kinde_account_erasure_intents
  (uid,auth_epoch,receipt_hash,reauthenticated_at_ms,confirmed_at_ms) VALUES (?,1,?,?,?)`)
  .run(uid, 'a'.repeat(64), Date.now() - 1000, Date.now());

void test('no moment of an erasure leaves data behind once it is restored', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('in-progress');
  const { app } = world;
  const progress = () => JSON.stringify(ownerTables(app).map(name =>
    app.prepare(`SELECT * FROM ${name} WHERE uid=?`).all(account.uid)));
  decide(world, account.uid);
  const moments = [];
  let last;
  for (let tick = 0; tick < 30; tick += 1) {
    if (progress() !== last) { last = progress(); moments.push(timeTravel(t, world)); }
    await world.engine();
  }
  world.assertErased(account);
  assert.ok(moments.length >= 6, 'restore points inside the erasure');
  for (const [index, restore] of moments.entries()) {
    const restored = restore();
    const plan = planFor(world, restored);
    const closed = index === moments.length - 1;
    assert.deepEqual(plan, { keep: closed ? [account.uid] : [], resume: [], purge: closed ? [] : [account.uid], unknown: [] });
    restored.exec(reconciliationSql(plan));
    for (const table of ['auth_sessions', 'sync_documents', 'cloud_account_keys', 'kinde_erasure_targets']) {
      assert.equal(restored.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE uid=?`).get(account.uid).n, 0, table);
    }
    await assert.rejects(requireIndependentAccountAccess(world.env.RECOVERY_DB, account.uid));
  }
});

void test('a decision Recovery has not armed yet is finished by the ordinary runner', async (t) => {
  const world = await operatorWorld(t);
  const account = await world.createAccount('decided');
  decide(world, account.uid);
  const restored = timeTravel(t, world)();
  const plan = planFor(world, restored);
  assert.deepEqual(plan, { keep: [], resume: [account.uid], purge: [], unknown: [] });
  restored.exec(reconciliationSql(plan));
  await world.engine(60);
  assert.equal(restored.prepare('SELECT status FROM auth_principals WHERE uid=?').get(account.uid).status, 'deleted');
  assert.equal(world.kinde.users.has(account.subject), false);
});

void test('the planner refuses malformed readbacks', () => {
  for (const app of [undefined, [{ uid: "k_x' OR 1=1", intent: 0 }], [{ uid: 'k_' + 'a'.repeat(43) }]]) {
    assert.throws(() => classifyOwners({ app, recovery: [] }));
  }
  assert.throws(() => reconciliationSql({ purge: ["x'"] }));
});
