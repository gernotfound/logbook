import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { TARGETS } from '../../scripts/verify-cloudflare-freshstart-d1.mjs';
import { verifyCf02ProductionSchema } from '../../scripts/verify-cf02-production-schema.mjs';
import { inspectGuestMigrationProduction, MIGRATION, verifyGuestMigrationSnapshot,
  verifyGuestMigrationSource } from '../../scripts/verify-cf03-0022-d1-migration.mjs';

const historicalSources = { recoveryNames: readdirSync(TARGETS.recovery.dir)
  .filter(name => name.endsWith('.sql')).sort().slice(0, 5) };
const manifests = verifyGuestMigrationSource(historicalSources);
const verifySnapshot = (snapshot, phase) => verifyGuestMigrationSnapshot(snapshot, phase, historicalSources);
const appNames21 = manifests.app.slice(0, -1);

function open(target, names) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const name of names) db.exec(readFileSync(new URL(name, target.dir), 'utf8'));
  return db;
}

function populate21(db) {
  const now = Date.now() - 1500;
  const uid = 'k_' + 'e'.repeat(43);
  const nonce = Buffer.alloc(32, 7).toString('base64url');
  const verifier = Buffer.alloc(32, 8).toString('base64url');
  db.prepare("INSERT INTO auth_principals (uid,status,verified_at_ms,auth_epoch) VALUES (?,'active',?,1)")
    .run(uid, now);
  db.prepare(`INSERT INTO auth_sessions
    (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms)
    VALUES (?, ?, 1, ?, ?, ?, ?)`).run(
    'a'.repeat(64), uid, 'b'.repeat(64), now, now + 60_000, now + 120_000,
  );
  db.prepare(`INSERT INTO auth_oauth_attempts
    (state_hash,browser_hash,code_verifier,nonce,issued_at_ms,expires_at_ms)
    VALUES (?, ?, ?, ?, ?, ?)`).run(
    'c'.repeat(64), 'd'.repeat(64), verifier, nonce, now, now + 600_000,
  );
}

function record(db, table) {
  return db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all();
}

void test('0022 upgrades a populated 21-migration database without touching principal, OAuth or session rows', () => {
  const db = open(TARGETS.app, appNames21);
  try {
    populate21(db);
    const watched = ['auth_principals', 'auth_sessions', 'auth_oauth_attempts'];
    const before = new Map(watched.map(table => [table, record(db, table)]));
    db.exec(readFileSync(new URL(MIGRATION, TARGETS.app.dir), 'utf8'));
    for (const table of watched) {
      const after = record(db, table);
      const old = before.get(table);
      assert.equal(after.length, old.length, table);
      for (const [index, original] of old.entries()) {
        const { guest_transfer_hash: witness, ...existing } = after[index];
        assert.deepEqual(existing, { ...original }, table + ' original columns');
        if (table !== 'auth_principals') assert.equal(witness, null, table + ' initial witness');
      }
    }
    const witness = 'f'.repeat(64);
    db.prepare('UPDATE auth_sessions SET guest_transfer_hash=? WHERE token_hash=?')
      .run(witness, 'a'.repeat(64));
    const uid = 'k_' + 'f'.repeat(43);
    db.prepare("INSERT INTO auth_principals (uid,status,verified_at_ms,auth_epoch) VALUES (?,'active',?,1)")
      .run(uid, Date.now() - 1000);
    const now = Date.now() - 1000;
    assert.throws(() => db.prepare(`INSERT INTO auth_sessions
      (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms,guest_transfer_hash)
      VALUES (?, ?, 1, ?, ?, ?, ?, ?)`).run(
      '1'.repeat(64), uid, '2'.repeat(64), now, now + 60000, now + 120000, witness,
    ), /UNIQUE constraint/);
    assert.throws(() => db.prepare('UPDATE auth_oauth_attempts SET guest_transfer_hash=?')
      .run('Z'.repeat(64)), /CHECK constraint/);
    assert.throws(() => db.exec(readFileSync(new URL(MIGRATION, TARGETS.app.dir), 'utf8')),
      /duplicate column/);
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
  } finally { db.close(); }
});

function snapshot(phase) {
  const appNames = phase === 'before' ? appNames21 : manifests.app;
  function database(target, names) {
    const db = open(target, names);
    try {
      return {
        metadata: { uuid: target.id, name: target.name, jurisdiction: 'eu',
          read_replication: { mode: 'disabled' } },
        bookmark: 'synthetic-bookmark', ledger: names.map((name, i) => ({ id: i + 1, name })),
        objects: [
          { type: 'table', name: '_cf_KV', sql: 'provider-managed' },
          { type: 'table', name: 'd1_migrations', sql: 'provider-managed' },
          ...db.prepare(`SELECT type, name, sql FROM sqlite_master
            WHERE name NOT GLOB 'sqlite_*' ORDER BY name`).all(),
        ],
      };
    } finally { db.close(); }
  }
  return {
    app: { ...database(TARGETS.app, appNames),
      counts: [{ principals: 1, requests: 0, intents: 0, provider_progress: 0,
        completions: 0, targets: 0 }] },
    recovery: { ...database(TARGETS.recovery, manifests.recovery),
      control: [{ mode: 'sealed', generation: 1 }], denials: [{ count: 0 }] },
  };
}

void test('0022 Production verifier requires full DDL, exact 21→22 ledger and unchanged sealed Recovery', () => {
  assert.deepEqual(verifySnapshot(snapshot('before'), 'before'),
    { phase: 'before', appMigrations: 21, recoveryMigrations: 5, recovery: 'sealed', providerWrites: 0 });
  assert.deepEqual(verifySnapshot(snapshot('after'), 'after'),
    { phase: 'after', appMigrations: 22, recoveryMigrations: 5, recovery: 'sealed', providerWrites: 0 });
  const periodic = verifyCf02ProductionSchema(snapshot('after'), { historicalNames: manifests.app });
  assert.equal(periodic.application.migrations, 22);
  assert.equal(periodic.recovery.migrations, 5);
  assert.throws(() => verifySnapshot(snapshot('before'), 'after'), /ledger mismatch/);
  assert.throws(() => verifySnapshot(snapshot('after'), 'before'), /ledger mismatch/);
  for (const mutate of [
    x => { x.app.metadata.uuid = TARGETS.recovery.id; },
    x => { x.app.metadata.read_replication.mode = 'enabled'; },
    x => { x.app.ledger[21].name = '0022_unreviewed.sql'; },
    x => { x.app.objects.find(row => row.name === 'auth_sessions').sql = 'CREATE TABLE auth_sessions (...)'; },
    x => { x.app.objects = x.app.objects.filter(row => row.name !== 'auth_sessions_unique_guest_transfer'); },
    x => { x.app.objects.push({ type: 'table', name: 'sqliteXshadow', sql: 'CREATE TABLE sqliteXshadow(x)' }); },
    x => { x.app.objects.push({ type: 'index', name: 'unexpected', sql: 'CREATE INDEX unexpected ON auth_sessions(uid)' }); },
    x => { x.app.counts[0].targets = 1; },
    x => { x.recovery.control[0].mode = 'open'; },
    x => { x.recovery.ledger.pop(); },
    x => { x.recovery.denials[0].count = 1; },
    x => { x.recovery.metadata.uuid = TARGETS.app.id; },
  ]) {
    const invalid = snapshot('after');
    mutate(invalid);
    assert.throws(() => verifySnapshot(invalid, 'after'));
  }
  assert.throws(() => verifyGuestMigrationSource({
    ...historicalSources, appNames: [...manifests.app, '0023_surprise.sql'],
  }), /sole migration/);
  assert.throws(() => verifyGuestMigrationSource({
    recoveryNames: [...manifests.recovery, '0006_unapproved.sql'],
  }), /unchanged/);
});

void test('0022 verifier uses only finite read-only Cloudflare metadata and SELECT queries', async () => {
  const fixture = snapshot('before');
  const calls = [];
  const request = async (url, opts) => {
    const recovery = url.includes(TARGETS.recovery.id);
    const db = recovery ? fixture.recovery : fixture.app;
    const endpoint = url.split('/d1/database/')[1].split('/').slice(1).join('/');
    const sql = opts.body ? JSON.parse(opts.body).sql : null;
    calls.push({ endpoint, sql, method: opts.method });
    let results;
    if (endpoint === '') results = db.metadata;
    else if (endpoint === 'time_travel/bookmark') results = { bookmark: db.bookmark };
    else if (sql?.includes('sqlite_master')) results = db.objects;
    else if (sql?.includes('d1_migrations')) results = db.ledger;
    else if (sql?.includes('auth_principals')) results = db.counts;
    else if (sql?.includes('recovery_control')) results = db.control;
    else if (sql?.includes('recovery_account_erasure_denials')) results = db.denials;
    else throw new Error('Unapproved provider query');
    return { ok: true, json: async () => ({ success: true, result: sql
      ? [{ success: true, results }] : results }) };
  };
  const result = await inspectGuestMigrationProduction({
    phase: 'before', account: 'a'.repeat(32), token: 'synthetic', request,
  }, historicalSources);
  assert.equal(result.providerWrites, 0);
  assert.equal(calls.length, 11);
  for (const call of calls) {
    assert.equal(call.method, call.sql ? 'POST' : 'GET');
    if (call.sql) assert.match(call.sql, /^\s*SELECT\b/);
  }
  const rejected = async () => ({ ok: false, status: 403 });
  await assert.rejects(inspectGuestMigrationProduction({
    phase: 'before', account: 'a'.repeat(32), token: 'synthetic', request: rejected,
  }, historicalSources));
  assert.throws(() => verifyGuestMigrationSource(), /unchanged/);
});
