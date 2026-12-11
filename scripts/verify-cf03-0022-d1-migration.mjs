import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TARGETS, verifyPinnedMigrationSource } from './verify-cloudflare-freshstart-d1.mjs';
import { MIGRATION as PREVIOUS, readCf06Inventory, verifyCf06MigrationSource } from './verify-cf06-d1-migration.mjs';

export const MIGRATION = '0022_guest_oauth_session_witness.sql';
const MIGRATION_SHA256 = 'a29fac6ba3061a36cabdd89ec316f94d20d4538a7d786de4d71e2314287b24eb';

function sequence(target, names) {
  const historical = verifyPinnedMigrationSource(target);
  if (target === TARGETS.app) {
    const through21 = verifyCf06MigrationSource({ names: [...historical, PREVIOUS] });
    const expected = [...through21, MIGRATION];
    assert.deepEqual(names, expected, '0022 must be the sole migration after pinned 0021');
    const sql = readFileSync(new URL(MIGRATION, target.dir));
    assert.equal(createHash('sha256').update(sql).digest('hex'), MIGRATION_SHA256,
      '0022 SQL is different from the reviewed additive change');
    return expected;
  }
  assert.deepEqual(names, historical, 'Recovery D1 migrations must remain unchanged');
  return historical;
}

/** The historical 0021 verifier must still reject any subsequent migration. */
export function verifyGuestMigrationSource({
  // This verifier is deliberately frozen at the reviewed 0022 boundary.
  // New migrations are checked independently by their own pinned verifier.
  appNames = readdirSync(TARGETS.app.dir).filter(name => name.endsWith('.sql')).sort().slice(0, 22),
  recoveryNames = readdirSync(TARGETS.recovery.dir).filter(name => name.endsWith('.sql')).sort(),
} = {}) {
  const app = sequence(TARGETS.app, appNames);
  const recovery = sequence(TARGETS.recovery, recoveryNames);
  assert.notEqual(TARGETS.app.id, TARGETS.recovery.id, 'app and Recovery databases alias');
  return { app, recovery };
}

function expectedObjects(target, names) {
  const db = new DatabaseSync(':memory:');
  try {
    for (const name of names) db.exec(readFileSync(new URL(name, target.dir), 'utf8'));
    return db.prepare(`SELECT type, name, sql FROM sqlite_master
      WHERE name NOT GLOB 'sqlite_*' AND name NOT IN ('_cf_KV', 'd1_migrations')
      ORDER BY type, name`).all().map(row => ({ type: row.type, name: row.name, sql: row.sql }))
      .sort((a, b) => a.type.localeCompare(b.type, 'en') || a.name.localeCompare(b.name, 'en'));
  } finally { db.close(); }
}

function verifyDatabase(database, target, names, expectedLedger, label) {
  assert.equal(database?.metadata?.uuid, target.id, label + ': wrong D1 UUID');
  assert.equal(database.metadata.name, target.name, label + ': wrong D1 name');
  assert.equal(database.metadata.jurisdiction, 'eu', label + ': unexpected D1 jurisdiction');
  assert.equal(database.metadata.read_replication?.mode, 'disabled', label + ': read replicas enabled');
  assert.ok(typeof database.bookmark === 'string' && database.bookmark.length > 0,
    label + ': PITR bookmark not available');
  assert.deepEqual(database.ledger, expectedLedger.map((name, i) => ({ id: i + 1, name })),
    label + ': migration ledger mismatch');
  assert.ok(Array.isArray(database.objects), label + ': missing schema objects');
  for (const managed of ['_cf_KV', 'd1_migrations']) {
    assert.equal(database.objects.filter(row => row.type === 'table' && row.name === managed).length, 1,
      label + ': missing or duplicate managed D1 table ' + managed);
  }
  const actual = database.objects.filter(row => row.name !== '_cf_KV' && row.name !== 'd1_migrations')
    .map(row => ({ type: row.type, name: row.name, sql: row.sql }))
    .sort((a, b) => a.type.localeCompare(b.type, 'en') || a.name.localeCompare(b.name, 'en'));
  assert.deepEqual(actual, expectedObjects(target, names), label + ': schema DDL changed or incomplete');
}

/**
 * This verifies metadata, full DDL, the ledger and the independent sealed
 * registry. It does NOT apply a migration, authenticate a session or authorize
 * the later Worker deploy. A separate Production approval is required.
 */
export function verifyGuestMigrationSnapshot(snapshot, phase, historicalSources) {
  assert.ok(phase === 'before' || phase === 'after', 'Unrecognized 0022 phase');
  const manifests = verifyGuestMigrationSource(historicalSources);
  const appNames = phase === 'before' ? manifests.app.slice(0, -1) : manifests.app;
  verifyDatabase(snapshot?.app, TARGETS.app, appNames, appNames, 'application');
  verifyDatabase(snapshot?.recovery, TARGETS.recovery,
    manifests.recovery, manifests.recovery, 'Recovery');
  assert.deepEqual(snapshot.recovery.control, [{ mode: 'sealed', generation: 1 }],
    'Recovery must be sealed with independent generation 1');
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
  return { phase, appMigrations: appNames.length, recoveryMigrations: manifests.recovery.length,
    recovery: 'sealed', providerWrites: 0 };
}

export async function inspectGuestMigrationProduction({
  phase, account, token, request = fetch,
}, historicalSources) {
  verifyGuestMigrationSource(historicalSources);
  const snapshot = await readCf06Inventory({ account, token, request });
  return verifyGuestMigrationSnapshot(snapshot, phase, historicalSources);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const phase = process.argv[2];
    assert.ok(['source', 'before', 'after'].includes(phase) && process.argv.length === 3,
      'Expected source, before or after');
    if (phase === 'source') {
      const manifests = verifyGuestMigrationSource();
      console.log(JSON.stringify({ result: 'approved-sql-only', appMigrations: manifests.app.length,
        recoveryMigrations: manifests.recovery.length, providerWrites: 0 }));
    } else {
      console.log(JSON.stringify(await inspectGuestMigrationProduction({
        phase, account: process.env.CLOUDFLARE_ACCOUNT_ID,
        token: process.env.CLOUDFLARE_API_TOKEN,
      })));
    }
  } catch {
    // CLI diagnostics never expose live owner rows, tokens or backend SQL.
    console.error('Guest OAuth 0022 schema verification failed: STOP, no Production write');
    process.exitCode = 1;
  }
}
