import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { TARGETS } from '../../scripts/verify-cloudflare-freshstart-d1.mjs';
import { verifySec3MigrationSource, verifySec3MigrationSnapshot } from '../../scripts/verify-sec3-d1-migration.mjs';
import { D1_SCHEMA_OBJECTS_SQL } from '../../scripts/cloudflare-d1-baseline-schema.mjs';
import { verifyCf02ProductionSchema } from '../../scripts/verify-cf02-production-schema.mjs';
import { MIGRATION, verifyGuestRegistrationRecoverySource,
  verifyGuestRegistrationRecoverySnapshot } from '../../scripts/verify-cf03-0023-d1-migration.mjs';

// Exercise the historical operator's exact source set, without granting
// approval for a later candidate migration on the current checkout.
const historicalSources = { appNames: readdirSync(TARGETS.app.dir)
  .filter(name => name.endsWith('.sql')).sort().slice(0, 23),
  recoveryNames: readdirSync(TARGETS.recovery.dir).filter(name => name.endsWith('.sql')).sort().slice(0, 5) };
const manifests = verifyGuestRegistrationRecoverySource(historicalSources);
const verifySnapshot = (snapshot, phase) =>
  verifyGuestRegistrationRecoverySnapshot(snapshot, phase, historicalSources);
const through22 = manifests.app.slice(0, -1);

function open(target, names) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const name of names) db.exec(readFileSync(new URL(name, target.dir), 'utf8'));
  return db;
}

function record(db, table) {
  return db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all();
}

void test('0023 keeps all existing D1 principals, OAuth attempts and sessions byte-equivalent', () => {
  const db = open(TARGETS.app, through22);
  try {
    const uid = 'k_' + 'a'.repeat(43);
    const now = Date.now() - 1500;
    db.prepare("INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?,'active',?,1)")
      .run(uid, now);
    db.prepare(`INSERT INTO auth_sessions
      (token_hash,uid,auth_epoch,csrf_hash,issued_at_ms,idle_expires_at_ms,absolute_expires_at_ms)
      VALUES (?, ?, 1, ?, ?, ?, ?)`).run(
      'a'.repeat(64), uid, 'b'.repeat(64), now, now + 60_000, now + 120_000);
    const nonce = Buffer.alloc(32, 1).toString('base64url');
    db.prepare(`INSERT INTO auth_oauth_attempts
      (state_hash,browser_hash,code_verifier,nonce,issued_at_ms,expires_at_ms,guest_transfer_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run('a'.repeat(64), 'b'.repeat(64), nonce, nonce,
      now, now + 600_000, 'd'.repeat(64));
    const watched = ['auth_principals', 'auth_oauth_attempts', 'auth_sessions'];
    const before = new Map(watched.map(table => [table, record(db, table)]));
    db.exec(readFileSync(new URL(MIGRATION, TARGETS.app.dir), 'utf8'));
    for (const table of watched) assert.deepEqual(record(db, table), before.get(table), table);
    assert.deepEqual(record(db, 'kinde_guest_registration_bindings'), []);
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
    assert.throws(() => db.exec(readFileSync(new URL(MIGRATION, TARGETS.app.dir), 'utf8')),
      /already exists/);
  } finally { db.close(); }
});

void test('0023 witness is single-owner, immutable, constrained and cannot retrofit a principal after epoch rotation', () => {
  const db = open(TARGETS.app, manifests.app);
  try {
    const uid = 'k_' + 'a'.repeat(43);
    const other = 'k_' + 'b'.repeat(43);
    const now = Date.now() - 1000;
    db.prepare("INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?,'active',?,1)")
      .run(uid, now);
    db.prepare("INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?,'active',?,2)")
      .run(other, now);
    assert.throws(() => db.prepare('INSERT INTO kinde_guest_registration_bindings VALUES (?,?)')
      .run(other, 'b'.repeat(64)), /kinde-guest-registration-not-new/);
    const valid = 'a'.repeat(64);
    const newUid = 'k_' + 'c'.repeat(43);
    db.exec('BEGIN IMMEDIATE');
    db.prepare('INSERT INTO kinde_guest_registration_bindings VALUES (?,?)')
      .run(newUid, valid);
    db.prepare("INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?,'active',?,1)")
      .run(newUid, now);
    db.exec('COMMIT');
    assert.throws(() => db.prepare('INSERT INTO kinde_guest_registration_bindings VALUES (?,?)')
      .run(newUid, 'b'.repeat(64)), /kinde-guest-registration-not-new/);
    assert.throws(() => db.prepare('UPDATE kinde_guest_registration_bindings SET guest_transfer_hash=? WHERE uid=?')
      .run('b'.repeat(64), newUid), /kinde-guest-registration-immutable/);
    assert.throws(() => db.prepare('DELETE FROM kinde_guest_registration_bindings WHERE uid=?')
      .run(newUid), /kinde-guest-registration-retained/);
    for (const [index, bad] of ['AB'.repeat(32), 'a'.repeat(63), 'z'.repeat(64)].entries()) {
      // Absent principal tests the SQL CHECK, not the independent retroactive-bind guard.
      const candidate = 'k_' + String(index + 3).repeat(43);
      assert.throws(() => db.prepare('INSERT INTO kinde_guest_registration_bindings VALUES (?,?)')
        .run(candidate, bad), /CHECK constraint/);
    }
    db.prepare("UPDATE auth_principals SET status='disabled', auth_epoch=auth_epoch+1 WHERE uid=?")
      .run(newUid);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM kinde_guest_registration_bindings').get().n, 1);
    db.prepare("UPDATE auth_principals SET status='deleted' WHERE uid=?").run(newUid);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM kinde_guest_registration_bindings').get().n, 0,
      'terminal deletion must remove the pseudonymous guest intent');
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
  } finally { db.close(); }
});

function snapshot(phase) {
  const names = phase === 'before' ? through22 : manifests.app;
  function database(target, list) {
    const db = open(target, list);
    try {
      return {
        metadata: { uuid: target.id, name: target.name, jurisdiction: 'eu',
          read_replication: { mode: 'disabled' } },
        bookmark: 'synthetic-bookmark', ledger: list.map((name, i) => ({ id: i + 1, name })),
        objects: [
          { type: 'table', name: '_cf_KV', sql: 'provider-managed' },
          { type: 'table', name: 'd1_migrations', sql: 'provider-managed' },
          ...db.prepare(`SELECT type, name, sql FROM sqlite_master
            WHERE name NOT GLOB 'sqlite_*' ORDER BY name`).all(),
        ],
      };
    } finally { db.close(); }
  }
  return { app: {
    ...database(TARGETS.app, names),
    counts: [{ principals: 1, requests: 0, intents: 0, provider_progress: 0,
      completions: 0, targets: 0 }],
  }, recovery: {
    ...database(TARGETS.recovery, manifests.recovery),
    control: [{ mode: 'sealed', generation: 1 }], denials: [{ count: 0 }],
  } };
}

void test('0023 Production preflight pins 22→23, Recovery 5 and rejects modified or unknown DDL', () => {
  assert.deepEqual(verifySnapshot(snapshot('before'), 'before'),
    { phase: 'before', appMigrations: 22, recoveryMigrations: 5, providerWrites: 0 });
  assert.deepEqual(verifySnapshot(snapshot('after'), 'after'),
    { phase: 'after', appMigrations: 23, recoveryMigrations: 5, providerWrites: 0 });
  assert.equal(verifyCf02ProductionSchema(snapshot('after'), { historicalNames: manifests.app }).application.migrations, 23);
  assert.throws(() => verifyCf02ProductionSchema(snapshot('before'), { historicalNames: manifests.app }), /migration ledger differs/);
  assert.throws(() => verifyGuestRegistrationRecoverySource(), /unchanged/);
  assert.throws(() => verifyCf02ProductionSchema(snapshot('after')), /unchanged/);
  assert.equal(verifyCf02ProductionSchema(snapshot('before'),
    { historicalNames: through22 }).application.migrations, 22);
  assert.throws(() => verifySnapshot(snapshot('before'), 'after'));
  assert.throws(() => verifySnapshot(snapshot('after'), 'before'));
  for (const mutate of [
    x => { x.app.metadata.uuid = TARGETS.recovery.id; },
    x => { x.app.ledger[22].name = '0023_other.sql'; },
    x => { x.app.objects.pop(); },
    x => { x.app.objects = x.app.objects.filter(r => r.name !== 'd1_migrations'); },
    x => { x.app.objects.find(r => r.name === 'kinde_guest_registration_bindings').sql = 'CREATE TABLE replacement'; },
    x => { x.app.counts[0].targets = 1; },
    x => { x.app.counts[0].principals = -1; },
    x => { x.recovery.denials[0].count = 1; },
    x => { x.recovery.control[0].mode = 'open'; },
    x => { x.recovery.ledger.pop(); },
    x => { x.recovery.metadata.uuid = TARGETS.app.id; },
  ]) {
    const broken = snapshot('after');
    mutate(broken);
    assert.throws(() => verifySnapshot(broken, 'after'));
  }
  assert.throws(() => verifyGuestRegistrationRecoverySource({
    ...historicalSources, appNames: [...manifests.app, '0024_unapproved.sql'],
  }), /sole new application/);
  assert.throws(() => verifyGuestRegistrationRecoverySource({
    recoveryNames: [...manifests.recovery, '0006_unapproved.sql'],
  }));
});

void test('SEC-3 schema gate pins reviewed SQL and every intermediate migration state', () => {
  const manifest = verifySec3MigrationSource();
  assert.throws(() => verifySec3MigrationSource({
    appNames: [...manifest.app, '0032_unreviewed.sql'], recoveryNames: manifest.recovery,
  }));
  function evidence(appCount, recoveryCount) {
    function database(target, names) {
      const db = open(target, names);
      try {
        return {
          metadata: { uuid: target.id, name: target.name, jurisdiction: 'eu',
            read_replication: { mode: 'disabled' } },
          bookmark: 'synthetic-bookmark', ledger: names.map((name, i) => ({ id: i + 1, name })),
          schema: db.prepare(D1_SCHEMA_OBJECTS_SQL).all().map(row => ({ ...row })),
          counts: [Object.fromEntries(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'")
            .all().filter(row => target === TARGETS.app
              ? ['health_consent_acceptances', 'cloud_account_keys', 'cloud_key_issuance',
                'sync_subjects', 'sync_state', 'sync_documents', 'sync_replicas', 'sync_receipts',
                'sync_replica_mutations', 'health_erasure_jobs', 'health_erasure_finalizations',
                'kinde_account_erasure_intents', 'kinde_account_erasure_requests',
                'kinde_erasure_targets'].includes(row.name)
              : row.name.startsWith('recovery_') && row.name !== 'recovery_control')
            .map(row => [row.name, db.prepare('SELECT count(*) AS n FROM ' + row.name).get().n]))],
        };
      } finally { db.close(); }
    }
    const app = database(TARGETS.app, manifest.app.slice(0, appCount));
    const recovery = database(TARGETS.recovery, manifest.recovery.slice(0, recoveryCount));
    recovery.control = [{ mode: 'open', generation: 2 }];
    return { app, recovery };
  }
  for (const [phase, a, r] of [['before', 23, 5], ['recovery', 23, 6],
    ['app24', 24, 6], ['after', 25, 6]]) {
    const sample = evidence(a, r);
    const proof = verifySec3MigrationSnapshot(sample, phase);
    assert.equal(proof.app.migrations, a);
    assert.equal(proof.recovery.migrations, r);
    console.log('SEC-3 reviewed synthetic schema fingerprint ' + JSON.stringify(proof));
    for (const mutate of [
      x => { x.app.metadata.uuid = TARGETS.recovery.id; },
      x => { x.recovery.ledger.pop(); },
      x => { x.app.schema[0].sql += ' -- altered'; },
      x => { x.app.counts[0].sync_subjects = 1; },
      x => { x.recovery.control[0].generation++; },
      x => { x.recovery.counts[0].recovery_owner_fences = 1; },
    ]) {
      const bad = structuredClone(sample);
      mutate(bad);
      assert.throws(() => verifySec3MigrationSnapshot(bad, phase));
    }
    assert.throws(() => verifySec3MigrationSnapshot(sample, 'release'));
  }
  const active = evidence(25, 6);
  active.app.counts[0].sync_subjects = 1;
  active.recovery.control[0].generation = 3;
  assert.equal(verifySec3MigrationSnapshot(active, 'before-withdrawal').app.migrations, 25);
  const beforeSingle = evidence(26, 6);
  assert.equal(verifySec3MigrationSnapshot(beforeSingle, 'before-single-session').app.migrations, 26);
  assert.throws(() => verifySec3MigrationSnapshot(beforeSingle, 'release'));
  const upgraded = evidence(27, 6);
  upgraded.app.counts[0].sync_subjects = 1;
  upgraded.recovery.control[0].generation = 3;
  assert.throws(() => verifySec3MigrationSnapshot(upgraded, 'release'));
  upgraded.app.duplicateOwners = [{ duplicateOwners: 0 }];
  assert.equal(verifySec3MigrationSnapshot(upgraded, 'after-single-session').app.migrations, 27);
  assert.equal(verifySec3MigrationSnapshot(upgraded, 'before-inactivity-origin').app.migrations, 27);
  const inactivity = evidence(28, 6);
  inactivity.app.duplicateOwners = [{ duplicateOwners: 0 }];
  inactivity.app.counts[0].sync_subjects = 1;
  assert.equal(verifySec3MigrationSnapshot(inactivity, 'after-inactivity-origin').app.migrations, 28);
  assert.equal(verifySec3MigrationSnapshot(inactivity, 'before-online-session').app.migrations, 28);
  assert.throws(() => verifySec3MigrationSnapshot(inactivity, 'release'));
  const online = evidence(29, 6);
  online.app.duplicateOwners = [{ duplicateOwners: 0 }];
  assert.equal(verifySec3MigrationSnapshot(online, 'after-online-session').app.migrations, 29);
  assert.throws(() => verifySec3MigrationSnapshot(online, 'release'));
  assert.throws(() => verifySec3MigrationSnapshot(online, 'before-operator-erasure'), /erasure decision/);
  online.app.lostErasureDecisions = [{ lostErasureDecisions: 0 }];
  assert.equal(verifySec3MigrationSnapshot(online, 'before-operator-erasure').app.migrations, 29);
  const operator = evidence(30, 6);
  operator.app.duplicateOwners = [{ duplicateOwners: 0 }];
  operator.app.lostErasureDecisions = [{ lostErasureDecisions: 0 }];
  assert.equal(verifySec3MigrationSnapshot(operator, 'after-operator-erasure').app.migrations, 30);
  assert.throws(() => verifySec3MigrationSnapshot(operator, 'release'));
  assert.equal(verifySec3MigrationSnapshot(operator, 'before-invite-codes').app.migrations, 30);
  const invites = evidence(31, 6);
  invites.app.duplicateOwners = [{ duplicateOwners: 0 }];
  assert.equal(verifySec3MigrationSnapshot(invites, 'after-invite-codes').app.migrations, 31);
  assert.throws(() => verifySec3MigrationSnapshot(invites, 'release'));
  assert.equal(verifySec3MigrationSnapshot(invites, 'before-legal-renewals').app.migrations, 31);
  const renewals = evidence(32, 6);
  renewals.app.duplicateOwners = [{ duplicateOwners: 0 }];
  assert.equal(verifySec3MigrationSnapshot(renewals, 'after-legal-renewals').app.migrations, 32);
  assert.equal(verifySec3MigrationSnapshot(renewals, 'release').app.migrations, 32);
  operator.app.lostErasureDecisions = [{ lostErasureDecisions: 1 }];
  assert.throws(() => verifySec3MigrationSnapshot(operator, 'after-operator-erasure'), /erasure decision/);
  assert.throws(() => verifySec3MigrationSnapshot(online, 'before-online-session'));
  const badOnline = structuredClone(renewals);
  badOnline.app.schema.find(row => row.name === 'online_sync_account_completion_residue_fence').sql += ' -- altered';
  assert.throws(() => verifySec3MigrationSnapshot(badOnline, 'release'));
  assert.throws(() => verifySec3MigrationSnapshot(inactivity, 'before-inactivity-origin'));
  inactivity.app.schema.find(row => row.name === 'kinde_inactivity_intent_fence').sql += ' -- altered';
  assert.throws(() => verifySec3MigrationSnapshot(inactivity, 'before-online-session'));
  upgraded.app.duplicateOwners = [{ duplicateOwners: 1 }];
  assert.throws(() => verifySec3MigrationSnapshot(upgraded, 'after-single-session'), /one unrevoked/);
  assert.throws(() => verifySec3MigrationSnapshot(upgraded, 'before-inactivity-origin'), /one unrevoked/);
  assert.throws(() => verifySec3MigrationSnapshot(upgraded, 'before-withdrawal'));
  upgraded.app.schema.find(row => row.name === 'health_erasure_queue_withdraw').sql += ' -- altered';
  assert.throws(() => verifySec3MigrationSnapshot(upgraded, 'release'));
});
