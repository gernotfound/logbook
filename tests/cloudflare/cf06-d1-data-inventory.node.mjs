import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { ACCOUNT_AUTH_CLEANUP_TABLES, HEALTH_CHILD_TABLES, HEALTH_DATA_CLEANUP_TABLES } from '../../cloudflare/jobs/erasure-tables.mjs';
import { applyCurrentD1Schema, applyCurrentD1RecoverySchema } from './current-d1-schema.mjs';

const inventory = JSON.parse(readFileSync(new URL('../../docs/operations/cloudflare-d1-data-inventory.json', import.meta.url), 'utf8'));

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all().map(row => row.name);
}

const ROOT_OWNER_TABLES = Object.freeze({
  application: ['auth_principals', 'sync_subjects'],
  recovery: ['recovery_owner_fences', 'recovery_account_erasure_denials'],
});

function verifyClassification(db, entries, reviewedColumns, ownerLinks, scope) {
  assert.deepEqual(tableNames(db), Object.keys(entries).sort(), 'every D1 table needs an explicit classification');
  assert.ok(ROOT_OWNER_TABLES[scope], 'unknown D1 scope');
  // Schema-declared owner links do not protect rows if FK enforcement is disabled.
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1,
    'foreign-key enforcement must be enabled for owner inventory checks');
  const linkedOwnerTables = Object.entries(entries).filter(([name, entry]) =>
    entry[0] === 'uid' && !ROOT_OWNER_TABLES[scope].includes(name)).map(([name]) => name).sort();
  assert.deepEqual(Object.keys(ownerLinks).sort(), linkedOwnerTables,
    'every non-root personal owner must have a reviewed foreign-key chain');
  assert.deepEqual(Object.keys(reviewedColumns).sort(), Object.keys(entries).sort(),
    'every classified D1 table needs a reviewed column inventory');
  for (const [name, [owner, dataClass, health, account, purpose, restore]] of Object.entries(entries)) {
    assert.ok([dataClass, health, account, purpose, restore].every(field => typeof field === 'string' && field.length > 0), name);
    // table_info omits generated columns; xinfo includes all stored and virtual fields.
    const columns = db.prepare('SELECT name FROM pragma_table_xinfo(?)').all(name).map(row => row.name);
    const expectedColumns = reviewedColumns[name];
    assert.ok(Array.isArray(expectedColumns) && expectedColumns.length > 0, name + ' missing reviewed columns');
    assert.equal(new Set(expectedColumns).size, expectedColumns.length, name + ' duplicated reviewed column');
    assert.deepEqual(columns.sort(), [...expectedColumns].sort(), name + ' columns require inventory review');
    if (owner === 'none') assert.ok(!columns.includes('uid') && !columns.includes('cursor_uid'), name);
    else assert.ok(columns.includes(owner), name + ' owner column missing');
    if (owner === 'uid') assert.ok(columns.includes('uid'), name);
    if (owner === 'cursor_uid') assert.equal(account, 'control', name);
    // node:sqlite returns null-prototype rows; normalize for strict comparisons.
    const actualLinks = db.prepare(`
      SELECT "table" AS parent, "from" AS childColumn, "to" AS parentColumn,
        on_delete AS onDelete FROM pragma_foreign_key_list(?)
    `).all(name).map(({ parent, childColumn, parentColumn, onDelete }) =>
      ({ parent, childColumn, parentColumn, onDelete }));
    if (owner === 'uid' && !ROOT_OWNER_TABLES[scope].includes(name)) {
      const expected = ownerLinks[name];
      assert.ok(Array.isArray(expected) && expected.length === 2, name + ' missing owner link review');
      const [parent, onDelete] = expected;
      assert.equal(entries[parent]?.[0], 'uid', name + ' owner parent must be classified');
      assert.deepEqual(actualLinks, [{ parent, childColumn: 'uid', parentColumn: 'uid', onDelete }],
        name + ' owner reference must be enforced by SQLite');
      let current = name;
      const visited = new Set();
      while (!ROOT_OWNER_TABLES[scope].includes(current)) {
        assert.ok(!visited.has(current), name + ' cyclic owner chain');
        visited.add(current);
        current = ownerLinks[current]?.[0];
        assert.equal(entries[current]?.[0], 'uid', name + ' missing owner chain');
      }
    } else {
      assert.deepEqual(actualLinks, [], name + ' unexpected owner references');
    }
  }
}

void test('the full actual application and recovery schemas have classified tables', (t) => {
  const app = new DatabaseSync(':memory:');
  const recovery = new DatabaseSync(':memory:');
  t.after(() => { app.close(); recovery.close(); });
  app.exec('PRAGMA foreign_keys = ON');
  recovery.exec('PRAGMA foreign_keys = ON');
  applyCurrentD1Schema(app);
  applyCurrentD1RecoverySchema(recovery);
  assert.equal(inventory.schemaVersion, 4);
  verifyClassification(app, inventory.application, inventory.reviewedSchemaColumns.application,
    inventory.reviewedOwnerLinks.application, 'application');
  verifyClassification(recovery, inventory.recovery, inventory.reviewedSchemaColumns.recovery,
    inventory.reviewedOwnerLinks.recovery, 'recovery');
  // A new table cannot silently inherit a policy or authorize a deletion.
  app.exec('CREATE TABLE unclassified_example (uid TEXT)');
  assert.throws(() => verifyClassification(app, inventory.application, inventory.reviewedSchemaColumns.application,
    inventory.reviewedOwnerLinks.application, 'application'), /explicit classification/);
  app.exec('DROP TABLE unclassified_example');
  app.exec('ALTER TABLE auth_principals ADD COLUMN future_personal_field TEXT');
  assert.throws(() => verifyClassification(app, inventory.application, inventory.reviewedSchemaColumns.application,
    inventory.reviewedOwnerLinks.application, 'application'), /auth_principals columns require inventory review/);
  recovery.exec('ALTER TABLE recovery_account_erasure_denials ADD COLUMN future_subject TEXT');
  assert.throws(() => verifyClassification(recovery, inventory.recovery, inventory.reviewedSchemaColumns.recovery,
    inventory.reviewedOwnerLinks.recovery, 'recovery'),
    /recovery_account_erasure_denials columns require inventory review/);
});


void test('computed personal columns and unlinked owner tables cannot silently inherit a policy', (t) => {
  const app = new DatabaseSync(':memory:');
  t.after(() => app.close());
  app.exec('PRAGMA foreign_keys = ON');
  applyCurrentD1Schema(app);
  app.exec('ALTER TABLE auth_principals ADD COLUMN future_computed_field TEXT GENERATED ALWAYS AS (status) VIRTUAL');
  assert.throws(() => verifyClassification(app, inventory.application, inventory.reviewedSchemaColumns.application,
    inventory.reviewedOwnerLinks.application, 'application'), /auth_principals columns require inventory review/);
  const fresh = new DatabaseSync(':memory:');
  t.after(() => fresh.close());
  fresh.exec('PRAGMA foreign_keys = ON');
  applyCurrentD1Schema(fresh);
  fresh.exec('CREATE TABLE future_personal_child (uid TEXT PRIMARY KEY)');
  const entries = { ...inventory.application, future_personal_child: [
    'uid', 'identity', 'not-applicable', 'retain-proof', 'Synthetic owner regression', 'Reject missing owner FK',
  ] };
  const reviewedColumns = { ...inventory.reviewedSchemaColumns.application, future_personal_child: ['uid'] };
  const reviewedLinks = { ...inventory.reviewedOwnerLinks.application,
    future_personal_child: ['auth_principals', 'RESTRICT'] };
  assert.throws(() => verifyClassification(fresh, entries, reviewedColumns, reviewedLinks, 'application'),
    /future_personal_child owner reference must be enforced by SQLite/);
  fresh.exec('DROP TABLE future_personal_child');
  fresh.exec('CREATE TABLE future_personal_child (uid TEXT PRIMARY KEY REFERENCES auth_principals(uid) ON DELETE CASCADE)');
  assert.throws(() => verifyClassification(fresh, entries, reviewedColumns, reviewedLinks, 'application'),
    /future_personal_child owner reference must be enforced by SQLite/);
  fresh.exec('PRAGMA foreign_keys = OFF');
  assert.throws(() => verifyClassification(fresh, entries, reviewedColumns, reviewedLinks, 'application'),
    /foreign-key enforcement must be enabled/);
});

void test('terminal account completion cannot omit a physical erasure category', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys = ON');
  applyCurrentD1Schema(db);
  const terminalGuards = db.prepare(
    "SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' " +
    "AND tbl_name = 'kinde_account_erasure_completions' " +
    "AND name IN ('kinde_account_erasure_completion_fence', 'kinde_account_erasure_activity_terminal_fence', 'online_sync_account_completion_residue_fence')"
  ).all();
  assert.deepEqual(terminalGuards.map(row => row.name).sort(),
    ['kinde_account_erasure_activity_terminal_fence', 'kinde_account_erasure_completion_fence', 'online_sync_account_completion_residue_fence']);
  const sql = terminalGuards.map(row => row.sql).join('\n');
  const requiredEmpty = Object.entries(inventory.application)
    .filter(([, entry]) => ['account-chunk', 'health-chunk', 'health-terminal'].includes(entry[3]))
    .map(([name]) => name);
  assert.equal(requiredEmpty.length, 11, 'review the physical erasure categories if policy changes');
  for (const name of requiredEmpty) {
    // Match a positive EXISTS inside the BEFORE INSERT fence, not a mere
    // table name or a NOT EXISTS in unrelated trigger code.
    const exists = new RegExp('\\b(?:WHEN|OR)\\s+EXISTS\\s*\\(\\s*SELECT\\s+1\\s+FROM\\s+' + name + '\\b', 'i');
    assert.match(sql, exists, name + ' needs a terminal residue fence');
  }
  assert.doesNotMatch(sql.replace('FROM auth_sessions', 'FROM removed_session_guard'),
    /\b(?:WHEN|OR)\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+auth_sessions\b/i);
});

void test('explicit runtime cleanup allowlists and orphan-health proof agree with the inventory', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys = ON');
  applyCurrentD1Schema(db);
  const policy = Object.entries(inventory.application);
  const byAccount = action => policy.filter(([, entry]) => entry[3] === action).map(([name]) => name).sort();
  const names = tables => tables.map(row => row.name).sort();
  assert.deepEqual(names(ACCOUNT_AUTH_CLEANUP_TABLES), byAccount('account-chunk'));
  assert.deepEqual(names(HEALTH_DATA_CLEANUP_TABLES), byAccount('health-chunk'));
  assert.deepEqual(names(HEALTH_DATA_CLEANUP_TABLES),
    policy.filter(([, entry]) => entry[2] === 'health-chunk').map(([name]) => name).sort());
  assert.deepEqual(byAccount('health-terminal'), ['cloud_account_keys']);
  assert.deepEqual(byAccount('account-terminal'), ['kinde_erasure_targets']);
  for (const { name, key } of [...ACCOUNT_AUTH_CLEANUP_TABLES, ...HEALTH_DATA_CLEANUP_TABLES]) {
    const keyColumns = db.prepare('SELECT name FROM pragma_table_info(?) WHERE pk > 0').all(name).map(row => row.name);
    assert.ok(keyColumns.includes(key), name + ' bounded deletion key must be a primary key column');
  }
  // Derive the independent expectation from actual FK edges, not from the
  // runner's list of names. A newly added health child must be reviewed.
  const healthChildren = tableNames(db).filter(name =>
    db.prepare('SELECT "table" AS parent FROM pragma_foreign_key_list(?)').all(name)
      .some(row => row.parent === 'sync_subjects'));
  assert.deepEqual([...HEALTH_CHILD_TABLES].sort(), healthChildren);
  // A new grandchild may not bypass orphan-health checks by referencing a
  // child table instead of sync_subjects directly.
  const healthDescendants = Object.keys(inventory.reviewedOwnerLinks.application).filter(name => {
    let current = name;
    while (inventory.reviewedOwnerLinks.application[current]) {
      current = inventory.reviewedOwnerLinks.application[current][0];
      if (current === 'sync_subjects') return true;
    }
    return false;
  });
  assert.deepEqual([...HEALTH_CHILD_TABLES].sort(), healthDescendants.sort(),
    'every health owner descendant must be included in the orphan proof');
});
