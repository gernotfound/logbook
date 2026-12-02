import assert from 'node:assert/strict';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const BASE = new URL('../cloudflare/', import.meta.url);
const MIGRATION_NAME = /^[0-9]{4}_[a-z0-9_]+\.sql$/;

const PROVIDER_TABLES = [
  {
    name: '_cf_KV',
    sql: 'CREATE TABLE _cf_KV (\n        key TEXT PRIMARY KEY,\n        value BLOB\n      ) WITHOUT ROWID',
  },
  {
    name: 'd1_migrations',
    sql: 'CREATE TABLE "d1_migrations"(\n\t\tid         INTEGER PRIMARY KEY AUTOINCREMENT,\n\t\tname       TEXT UNIQUE,\n\t\tapplied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL\n)',
  },
];

function requireGeneration(value) {
  assert.ok(typeof value === 'string' && /^[1-9][0-9]{0,14}$/.test(value)
    && String(Number(value)) === value && Number.isSafeInteger(Number(value)),
  'expected Recovery generation must be independently supplied and canonical');
  return Number(value);
}

function inspectFile(path) {
  assert.ok(typeof path === 'string' && path.length > 0, 'local SQLite path required');
  const filename = resolve(path);
  const stat = lstatSync(filename, { bigint: true });
  assert.ok(stat.isFile() && stat.size > 0n && stat.nlink === 1n,
    'regular unlinked local SQLite file required');
  return { filename, size: stat.size, mtimeNs: stat.mtimeNs,
    ctimeNs: stat.ctimeNs, dev: stat.dev, ino: stat.ino };
}

function requireStableFile(before) {
  const after = inspectFile(before.filename);
  assert.deepEqual(after, before, 'SQLite snapshot file changed during verification');
}

function schemaObjects(db) {
  // LIKE treats '_' as a wildcard and would hide valid unexpected names such
  // as 'sqliteXshadow'. Exclude only SQLite's literal sqlite_ internal prefix.
  return db.prepare(`SELECT type, name, tbl_name AS tableName, sql
    FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'
      AND name NOT IN ('_cf_KV', 'd1_migrations')
    ORDER BY type, name`).all();
}

function loadExpectedSchema(path) {
  const db = new DatabaseSync(':memory:');
  try {
    const directory = new URL(path, BASE);
    const files = readdirSync(fileURLToPath(directory))
      .filter(name => MIGRATION_NAME.test(name)).sort();
    assert.ok(files.length >= 5, 'missing local migration manifest');
    assert.deepEqual(files.map(name => name.slice(0, 4)),
      Array.from({ length: files.length }, (_, i) => String(i + 1).padStart(4, '0')),
    'noncontiguous local migration sequence');
    for (const name of files) db.exec(readFileSync(new URL(name, directory), 'utf8'));
    return { schema: schemaObjects(db), migrations: files };
  } finally { db.close(); }
}

function verifyProviderTables(db, migrations) {
  // D1 creates these two tables outside the application migration directory.
  // Never ignore them indiscriminately: require their observed Production DDL
  // and a one-to-one ordered migration ledger on the reconstructed snapshot.
  const providerTables = db.prepare(`SELECT name, sql FROM sqlite_schema
    WHERE type = 'table' AND name IN ('_cf_KV', 'd1_migrations')
    ORDER BY name`).all().map(row => ({ name: row.name, sql: row.sql }));
  assert.deepEqual(providerTables, PROVIDER_TABLES, 'D1 provider schema missing or unexpected');
  const actual = db.prepare('SELECT id, name FROM d1_migrations ORDER BY id').all()
    .map(row => ({ id: row.id, name: row.name }));
  assert.deepEqual(actual, migrations.map((name, index) => ({ id: index + 1, name })),
    'D1 applied migration ledger differs from local complete manifest');
}

function inspectSqlite(path, expectedSchema) {
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON;');
    const integrity = db.prepare('PRAGMA integrity_check(1)').get();
    assert.equal(integrity?.integrity_check, 'ok', 'SQLite physical integrity check failed');
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined,
      'SQLite foreign key integrity check failed');
    const schema = schemaObjects(db);
    assert.deepEqual(schema, expectedSchema.schema, 'SQLite schema differs from current migrations');
    verifyProviderTables(db, expectedSchema.migrations);
    return { db, schemaCount: schema.length };
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * Read-only inspection of *decrypted, locally reconstructed* SQLite files
 * against the repository's full migrations. This is separate from signed
 * ciphertext verification. It cannot prove a complete D1 export, an atomic
 * cross-D1 snapshot, externally retained history or a safe Production restore.
 */
export function inspectOfflineRecoverySqlitePair({
  applicationPath, recoveryPath, expectedGeneration,
}) {
  const generation = requireGeneration(expectedGeneration);
  const appFile = inspectFile(applicationPath);
  const recoveryFile = inspectFile(recoveryPath);
  assert.notEqual(appFile.filename, recoveryFile.filename, 'distinct D1 files required');
  assert.ok(appFile.dev !== recoveryFile.dev || appFile.ino !== recoveryFile.ino,
    'same underlying file cannot represent both D1 databases');
  const appSchema = loadExpectedSchema('api/migrations/');
  const recoverySchema = loadExpectedSchema('recovery/migrations/');
  const app = inspectSqlite(appFile.filename, appSchema);
  try {
    const recovery = inspectSqlite(recoveryFile.filename, recoverySchema);
    try {
      const row = recovery.db.prepare(
        'SELECT singleton, mode, generation FROM recovery_control',
      ).all();
      assert.equal(row.length, 1, 'Recovery control singleton missing or duplicated');
      assert.equal(row[0].singleton, 1, 'Recovery control invalid singleton');
      assert.equal(row[0].mode, 'sealed', 'Recovery must be sealed to inspect a cold snapshot');
      assert.equal(row[0].generation, generation,
        'Recovery snapshot generation does not match independently supplied expected value');
      requireStableFile(appFile);
      requireStableFile(recoveryFile);
      return {
        result: 'offline-sqlite-physical-and-schema-integrity-only',
        operationalReadiness: 'not-attested',
        recoveryGeneration: String(generation),
        applicationSchemaObjects: app.schemaCount,
        recoverySchemaObjects: recovery.schemaCount,
        limitations: [
          'encrypted-archive-signature-and-source',
          'external-custody-and-key-recovery',
          'cross-D1-snapshot-atomicity',
          'identity-session-document-and-receipt-completeness',
          'post-bookmark-writes-and-replay',
          'RPO-RTO-and-production-restore',
        ],
      };
    } finally { recovery.db.close(); }
  } finally { app.db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [applicationPath, recoveryPath, ...extra] = process.argv.slice(2);
    assert.ok(applicationPath && recoveryPath && extra.length === 0,
      'two offline SQLite file arguments required');
    const outcome = inspectOfflineRecoverySqlitePair({
      applicationPath, recoveryPath,
      expectedGeneration: process.env.LOGBOOK_EXPECTED_RECOVERY_GENERATION,
    });
    console.log(JSON.stringify(outcome));
  } catch {
    // Do not leak data, filesystem paths, SQLite content or schema error details.
    console.error('Recovery SQLite snapshot integrity check failed: STOP; no restore authorized');
    process.exitCode = 1;
  }
}
