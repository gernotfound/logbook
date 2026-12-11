import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TARGETS } from './verify-cloudflare-freshstart-d1.mjs';
import { readCf06Inventory } from './verify-cf06-d1-migration.mjs';
import { verifyGuestMigrationSource } from './verify-cf03-0022-d1-migration.mjs';

export const MIGRATION = '0023_guest_registration_recovery.sql';
const MIGRATION_SHA256 = '47c7c21c979551d44a2dbeb9885b8c72345027accee0a3175438477910fa8c7e';

export function verifyGuestRegistrationRecoverySource({
  appNames = readdirSync(TARGETS.app.dir).filter(name => name.endsWith('.sql')).sort(),
  recoveryNames = readdirSync(TARGETS.recovery.dir).filter(name => name.endsWith('.sql')).sort(),
} = {}) {
  const historical = verifyGuestMigrationSource({
    appNames: appNames.slice(0, 22), recoveryNames,
  });
  const expected = [...historical.app, MIGRATION];
  assert.deepEqual(appNames, expected, '0023 must be the sole new application D1 migration');
  const sql = readFileSync(new URL(MIGRATION, TARGETS.app.dir));
  assert.equal(createHash('sha256').update(sql).digest('hex'), MIGRATION_SHA256,
    'Unreviewed 0023 SQL; refuse schema publication');
  assert.notEqual(TARGETS.app.id, TARGETS.recovery.id, 'app D1 aliases independent Recovery');
  return { app: expected, recovery: historical.recovery };
}

const OBJECTS = `SELECT type, name, sql FROM sqlite_master
  WHERE name NOT LIKE 'sqlite_%' AND name NOT IN ('_cf_KV', 'd1_migrations')
  ORDER BY type, name`;

function expectedObjects(target, names) {
  const db = new DatabaseSync(':memory:');
  try {
    for (const name of names) db.exec(readFileSync(new URL(name, target.dir), 'utf8'));
    return db.prepare(OBJECTS).all().map(row => ({
      type: row.type, name: row.name, sql: row.sql,
    })).sort((a, b) => a.type.localeCompare(b.type, 'en') || a.name.localeCompare(b.name, 'en'));
  } finally { db.close(); }
}

function verifyDatabase(database, target, names) {
  assert.equal(database?.metadata?.uuid, target.id, 'D1 UUID changed');
  assert.equal(database.metadata.name, target.name, 'D1 name changed');
  assert.equal(database.metadata.jurisdiction, 'eu', 'Unexpected jurisdiction');
  assert.equal(database.metadata.read_replication?.mode, 'disabled', 'Unexpected read replication');
  assert.ok(typeof database.bookmark === 'string' && database.bookmark.length > 0,
    'Missing D1 bookmark');
  assert.deepEqual(database.ledger, names.map((name, i) => ({ id: i + 1, name })),
    'D1 ledger not equal to pinned migration chain');
  assert.ok(Array.isArray(database.objects), 'Missing D1 schema inventory');
  for (const managed of ['_cf_KV', 'd1_migrations']) {
    assert.equal(database.objects.filter(x => x.type === 'table' && x.name === managed).length, 1,
      'D1 managed table missing or duplicated: ' + managed);
  }
  const actual = database.objects.filter(x => x.name !== '_cf_KV' && x.name !== 'd1_migrations')
    .map(x => ({ type: x.type, name: x.name, sql: x.sql }))
    .sort((a, b) => a.type.localeCompare(b.type, 'en') || a.name.localeCompare(b.name, 'en'));
  assert.deepEqual(actual, expectedObjects(target, names),
    'Unexpected D1 objects/trigger DDL');
}

export function verifyGuestRegistrationRecoverySnapshot(snapshot, phase, historicalSources) {
  assert.ok(phase === 'before' || phase === 'after', 'Unrecognized 0023 phase');
  const manifest = verifyGuestRegistrationRecoverySource(historicalSources);
  const app = phase === 'before' ? manifest.app.slice(0, -1) : manifest.app;
  verifyDatabase(snapshot?.app, TARGETS.app, app);
  verifyDatabase(snapshot?.recovery, TARGETS.recovery, manifest.recovery);
  assert.deepEqual(snapshot.recovery.control, [{ mode: 'sealed', generation: 1 }],
    'Independent Recovery control must remain sealed at the verified generation');
  assert.deepEqual(snapshot.recovery.denials, [{ count: 0 }],
    'Independent account-denial state changed');
  const counts = snapshot.app.counts;
  assert.ok(Array.isArray(counts) && counts.length === 1,
    'Missing application D1 aggregate census');
  assert.ok(Number.isSafeInteger(counts[0].principals) && counts[0].principals >= 0,
    'Malformed principal census');
  for (const name of ['requests', 'intents', 'provider_progress', 'completions', 'targets']) {
    assert.equal(counts[0][name], 0, 'Pending account deletion: ' + name);
  }
  return { phase, appMigrations: app.length, recoveryMigrations: manifest.recovery.length,
    providerWrites: 0 };
}

export async function inspectGuestRegistrationRecoveryProduction({ phase, account, token, request = fetch }) {
  verifyGuestRegistrationRecoverySource();
  const snapshot = await readCf06Inventory({ account, token, request });
  return verifyGuestRegistrationRecoverySnapshot(snapshot, phase);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const phase = process.argv[2];
    assert.ok(['source', 'before', 'after'].includes(phase) && process.argv.length === 3);
    if (phase === 'source') {
      const manifest = verifyGuestRegistrationRecoverySource();
      console.log(JSON.stringify({ kind: 'pinned-0023-schema', appMigrations: manifest.app.length,
        recoveryMigrations: manifest.recovery.length, providerWrites: 0 }));
    } else {
      console.log(JSON.stringify(await inspectGuestRegistrationRecoveryProduction({
        phase, account: process.env.CLOUDFLARE_ACCOUNT_ID,
        token: process.env.CLOUDFLARE_API_TOKEN,
      })));
    }
  } catch {
    console.error('Guest registration recovery 0023 D1 preflight failed: STOP, no Production write');
    process.exitCode = 1;
  }
}
