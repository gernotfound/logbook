import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TARGETS, verifyPinnedMigrationSource } from './verify-cloudflare-freshstart-d1.mjs';
import { readCf06Inventory, verifyCf06MigrationSource } from './verify-cf06-d1-migration.mjs';
import { verifyGuestMigrationSource } from './verify-cf03-0022-d1-migration.mjs';
import { verifyGuestRegistrationRecoverySource } from './verify-cf03-0023-d1-migration.mjs';

// D1 owns these two tables; compare every application-owned object, including
// the complete SQL of same-named triggers, against the pinned migration chain.
const APPLICATION_OBJECTS = `SELECT type, name, sql FROM sqlite_master
  WHERE name NOT LIKE 'sqlite_%' AND name NOT IN ('_cf_KV', 'd1_migrations')
  ORDER BY type, name`;

function migrationNames(target, historicalNames) {
  if (target !== TARGETS.app) return verifyPinnedMigrationSource(TARGETS.recovery);
  if (historicalNames === null) return verifyGuestRegistrationRecoverySource().app;
  // Historical ledgers are allowed only for explicitly-scoped preflight/tests;
  // the default live attestation always requires the complete current schema.
  if (historicalNames.length === 23) {
    return verifyGuestRegistrationRecoverySource({ appNames: historicalNames,
      recoveryNames: verifyPinnedMigrationSource(TARGETS.recovery) }).app;
  }
  if (historicalNames.length === 22) {
    return verifyGuestMigrationSource({ appNames: historicalNames,
      recoveryNames: verifyPinnedMigrationSource(TARGETS.recovery) }).app;
  }
  return verifyCf06MigrationSource({ names: historicalNames });
}

function expectedObjects(target, names) {
  const sqlite = new DatabaseSync(':memory:');
  try {
    for (const name of names) {
      sqlite.exec(readFileSync(new URL(name, target.dir), 'utf8'));
    }
    return sqlite.prepare(APPLICATION_OBJECTS).all()
      .map(({ type, name, sql }) => ({ type, name, sql }));
  } finally {
    sqlite.close();
  }
}

function validateObjects(actual, expected, label) {
  assert.ok(Array.isArray(actual), label + ': missing schema inventory');
  const rows = actual.filter(({ name }) => name !== '_cf_KV' && name !== 'd1_migrations')
    .map(({ type, name, sql }) => ({ type, name, sql }))
    .sort((a, b) => a.type.localeCompare(b.type, 'en') || a.name.localeCompare(b.name, 'en'));
  assert.deepEqual(rows, expected, label + ': schema DDL differs from pinned migrations');
  return rows.length;
}

function verifyDatabase(snapshot, target, label, historicalNames) {
  assert.equal(snapshot?.metadata?.uuid, target.id, label + ': unexpected database ID');
  assert.equal(snapshot.metadata.name, target.name, label + ': unexpected database name');
  assert.equal(snapshot.metadata.jurisdiction, 'eu', label + ': non-EU D1');
  assert.equal(snapshot.metadata.read_replication?.mode, 'disabled', label + ': replica enabled');
  assert.ok(typeof snapshot.bookmark === 'string' && snapshot.bookmark.length > 0,
    label + ': D1 recovery bookmark missing');
  const names = migrationNames(target, historicalNames);
  assert.deepEqual(snapshot.ledger, names.map((name, index) => ({ id: index + 1, name })),
    label + ': migration ledger differs from pinned chain');
  return { migrations: names.length, schemaObjects: validateObjects(
    snapshot.objects, expectedObjects(target, names), label) };
}

export function verifyCf02ProductionSchema({ app, recovery }, {
  requireSealed = true, historicalNames = null,
} = {}) {
  // A test may inspect the original 0021 readback independently. The operator
  // CLI has no historical override and refuses pending unapproved migrations.
  const verifiedApp = verifyDatabase(app, TARGETS.app, 'application', historicalNames);
  const verifiedRecovery = verifyDatabase(recovery, TARGETS.recovery, 'Recovery');
  assert.ok(Array.isArray(recovery.control) && recovery.control.length === 1,
    'Recovery control must have exactly one row');
  const { mode, generation } = recovery.control[0];
  assert.ok(['sealed', 'open'].includes(mode) && Number.isSafeInteger(generation) && generation >= 1,
    'Recovery control is malformed');
  if (requireSealed) assert.deepEqual(recovery.control, [{ mode: 'sealed', generation: 1 }],
    'Recovery is not sealed at generation 1; Production fitness GO is still pending');
  return { application: verifiedApp, recovery: verifiedRecovery,
    recoveryControl: { mode, generation }, providerWrites: 0 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    verifyGuestRegistrationRecoverySource();
    const snapshot = await readCf06Inventory({
      account: process.env.CLOUDFLARE_ACCOUNT_ID,
      token: process.env.CLOUDFLARE_API_TOKEN });
    console.log(JSON.stringify(verifyCf02ProductionSchema(snapshot)));
  } catch (error) {
    console.error('CF-02 read-only Production schema attestation stopped: ' + error.message);
    process.exitCode = 1;
  }
}
