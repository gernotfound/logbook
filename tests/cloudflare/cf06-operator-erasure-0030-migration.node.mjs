import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { D1_NOW_MS } from '../../cloudflare/sql/d1-time.mjs';
import { controlSchedulerClock } from './cf06-kinde-erasure-fixture.mjs';

const directory = new URL('../../cloudflare/api/migrations/', import.meta.url);
const MIGRATION = '0030_operator_account_erasure.sql';
const source = name => readFileSync(new URL(name, directory), 'utf8');
const previous = readdirSync(directory).filter(name => name.endsWith('.sql') && name < MIGRATION).sort();
const REBUILT = ['kinde_account_erasure_intents', 'kinde_account_erasure_requests',
  'kinde_account_erasure_provider_progress', 'kinde_account_erasure_provider_events',
  'kinde_account_erasure_completions', 'kinde_account_erasure_retries'];
const owner = letter => 'k_' + letter.repeat(43);
const hash = digit => digit.repeat(64);

function schema29(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys = ON');
  for (const name of previous) db.exec(source(name));
  return db;
}
const now = db => db.prepare(`SELECT ${D1_NOW_MS} AS n`).get().n;
const rows = (db, table) => db.prepare('SELECT * FROM ' + table + ' ORDER BY uid').all().map(row => ({ ...row }));

/** One account in every state the engine can leave behind. */
function seedEveryState(t, db) {
  const advance = controlSchedulerClock(t, db);
  const start = now(db);
  const seconds = Math.floor(start / 1000) * 1000;
  for (const letter of ['a', 'b', 'c', 'd', 'e', 'f']) {
    db.prepare("INSERT INTO auth_principals VALUES (?, 'active', ?, 1)").run(owner(letter), start - 1000);
    db.prepare("INSERT INTO kinde_erasure_targets(uid,format_version,key_id,iv,ciphertext) VALUES (?,1,'v1',?,?)")
      .run(owner(letter), 'A'.repeat(16), 'B'.repeat(40));
  }
  const intent = (letter, digit) => db.prepare(`INSERT INTO kinde_account_erasure_intents
    (uid,auth_epoch,receipt_hash,reauthenticated_at_ms,confirmed_at_ms) VALUES (?,1,?,?,?)`)
    .run(owner(letter), hash(digit), seconds, start);
  const request = (letter, digit) => db.prepare(`INSERT INTO kinde_account_erasure_requests
    (uid,prior_auth_epoch,receipt_hash,reauthenticated_at_ms,requested_at_ms) VALUES (?,1,?,?,?)`)
    .run(owner(letter), hash(digit), seconds, start);
  const progress = (letter, fields) => {
    db.prepare('INSERT INTO kinde_account_erasure_provider_progress (uid) VALUES (?)').run(owner(letter));
    db.prepare(`UPDATE kinde_account_erasure_provider_progress SET lease_epoch=1, lease_token=?, lease_until_ms=?,
      present_at_ms=?, delete_started_at_ms=?, delete_acknowledged_at_ms=? WHERE uid=?`)
      .run(hash('4'), start + 60_000, ...fields, owner(letter));
  };
  intent('a', '1');
  intent('b', '2'); request('b', '2');
  intent('c', '3'); request('c', '3'); progress('c', [start, start, null]);
  db.prepare(`INSERT INTO kinde_account_erasure_provider_events VALUES (?, 'event_synthetic', ?, ?, ${D1_NOW_MS})`)
    .run(owner('c'), start, hash('5'));
  intent('d', '6'); request('d', '6'); progress('d', [start, start, start]);
  db.prepare(`INSERT INTO kinde_account_erasure_completions SELECT ?, ${D1_NOW_MS}, 1, ?`).run(owner('d'), hash('4'));
  db.prepare('INSERT INTO kinde_account_erasure_retries VALUES (?, 3, ?)').run(owner('b'), start + 240_000);
  // Inactivity: advance beyond the full calendar deadline of account e.
  db.exec("UPDATE kinde_inactivity_control SET mode='enabled', generation=2");
  advance(500 * 86_400_000);
  db.prepare(`INSERT INTO kinde_account_erasure_intents (uid,auth_epoch,receipt_hash,confirmed_at_ms,
    inactivity_generation,inactivity_recorded_at_ms,inactivity_eligible_at_ms) SELECT ?,1,?,${D1_NOW_MS},2,?,?`)
    .run(owner('e'), hash('7'), start - 1000, start - 1000 + 400 * 86_400_000);
}

void test('0030 rebuild keeps every decision, proof and retry and leaves no staging table', t => {
  const db = schema29(t);
  seedEveryState(t, db);
  const watched = [...REBUILT, 'auth_principals', 'kinde_erasure_targets', 'health_erasure_jobs'];
  const before = new Map(watched.map(table => [table, rows(db, table)]));
  assert.deepEqual(REBUILT.map(table => before.get(table).length), [5, 3, 2, 1, 1, 1]);
  assert.deepEqual(before.get('auth_principals').map(row => row.status),
    ['active', 'disabled', 'disabled', 'deleted', 'disabled', 'active']);
  db.exec(source(MIGRATION));
  for (const table of watched) {
    const expected = before.get(table).map(row =>
      table === 'kinde_account_erasure_intents' ? { ...row, operator_order_hash: null } : row);
    assert.deepEqual(rows(db, table), expected, table);
  }
  assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.deepEqual(rows(db, 'kinde_operator_erasure_orders'), []);
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name LIKE 'stage%'").get().n, 0);
  assert.throws(() => db.exec(source(MIGRATION)), /already exists/);
  // Historical decisions stay as immutable as before.
  for (const table of ['intents', 'requests', 'provider_events', 'completions']) {
    assert.throws(() => db.exec('UPDATE kinde_account_erasure_' + table + ' SET uid=uid'), /immutable/, table);
  }
  assert.throws(() => db.exec('UPDATE kinde_account_erasure_provider_progress SET delete_started_at_ms=NULL'), /fenced/);
});

void test('0030 changes only the three declared fences and adds only the operator objects', t => {
  const db = schema29(t);
  const objects = () => new Map(db.prepare("SELECT name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL")
    .all().map(row => [row.name, row.sql.replace(/\s+/g, ' ')]));
  const before = objects();
  db.exec(source(MIGRATION));
  const after = objects();
  assert.deepEqual([...before.keys()].filter(name => !after.has(name)), []);
  assert.deepEqual([...before.keys()].filter(name => after.get(name) !== before.get(name)).sort(), [
    'kinde_account_erasure_completion_fence', 'kinde_account_erasure_intents',
    'kinde_inactivity_intent_fence', 'kinde_inactivity_intent_freeze',
  ]);
  assert.deepEqual([...after.keys()].filter(name => !before.has(name)).sort(), [
    'auth_session_operator_erasure_insert_fence', 'auth_session_operator_erasure_update_fence',
    'kinde_operator_erasure_order_complete', 'kinde_operator_erasure_order_fence',
    'kinde_operator_erasure_order_monotone', 'kinde_operator_erasure_order_no_delete',
    'kinde_operator_erasure_order_suspend', 'kinde_operator_erasure_orders',
    'kinde_operator_erasure_orders_open_owner', 'kinde_operator_intent_fence', 'kinde_operator_intent_freeze',
  ]);
});

void test('0030 SQL alone refuses forged orders, early starts, unproven absences and operator intents', t => {
  const db = schema29(t);
  db.exec(source(MIGRATION));
  const advance = controlSchedulerClock(t, db);
  const uid = owner('a');
  const other = owner('b');
  for (const id of [uid, other]) {
    db.prepare("INSERT INTO auth_principals VALUES (?, 'active', ?, 1)").run(id, now(db) - 1000);
    db.prepare("INSERT INTO kinde_erasure_targets(uid,format_version,key_id,iv,ciphertext) VALUES (?,1,'v1',?,?)")
      .run(id, 'A'.repeat(16), 'B'.repeat(40));
  }
  const order = (digit, id, reason, delay, at = now(db)) => db.prepare(`INSERT INTO kinde_operator_erasure_orders
    (order_hash,uid,reason,ordered_at_ms,execute_after_ms) VALUES (?,?,?,?,?)`).run(hash(digit), id, reason, at, at + delay);
  const set = (digit, assignment) => db.exec(`UPDATE kinde_operator_erasure_orders SET ${assignment} WHERE order_hash='${hash(digit)}'`);
  const intent = (digit, id) => db.prepare(`INSERT INTO kinde_account_erasure_intents
    (uid,auth_epoch,receipt_hash,confirmed_at_ms,operator_order_hash) SELECT ?,1,?,${D1_NOW_MS},?`).run(id, hash('9'), hash(digit));
  const fenced = /fenced|CHECK constraint/;

  assert.throws(() => order('1', uid, 'terms-violation', 0), fenced);
  assert.throws(() => order('1', uid, 'user-request', 0, now(db) - 8 * 86_400_000), fenced);
  assert.throws(() => order('1', uid, 'free text', 604_800_000), fenced);
  assert.throws(() => order('1', owner('z'), 'user-request', 0), fenced);
  order('1', uid, 'residual', 3_600_000);
  assert.throws(() => order('2', uid, 'user-request', 0), /UNIQUE/);
  assert.throws(() => intent('1', uid), fenced);
  advance(3_600_000);
  assert.throws(() => set('1', `started_at_ms=${D1_NOW_MS}`), fenced, 'no absence');
  assert.throws(() => set('1', `absent_first_at_ms=${D1_NOW_MS} - 3600000, absent_confirmed_at_ms=${D1_NOW_MS}`), fenced);
  set('1', `absent_first_at_ms=${D1_NOW_MS}`);
  assert.throws(() => set('1', `absent_confirmed_at_ms=${D1_NOW_MS}`), fenced, 'two absences too close');
  assert.throws(() => set('1', `completed_at_ms=${D1_NOW_MS}`), fenced, 'completion without the terminal proof');
  advance(3_600_000);
  set('1', `absent_confirmed_at_ms=${D1_NOW_MS}`);
  set('1', `started_at_ms=${D1_NOW_MS}`);
  assert.throws(() => set('1', `cancelled_at_ms=${D1_NOW_MS}`), fenced);
  order('3', other, 'user-request', 0);
  assert.throws(() => set('3', `started_at_ms=${D1_NOW_MS}`), fenced, 'one at a time');
  assert.throws(() => intent('1', other), fenced, 'order of another account');
  intent('1', uid);
  assert.equal(db.prepare('SELECT status FROM auth_principals WHERE uid=?').get(uid).status, 'disabled');
  assert.throws(() => db.exec('UPDATE kinde_account_erasure_intents SET operator_order_hash=NULL'), /immutable/);
});
