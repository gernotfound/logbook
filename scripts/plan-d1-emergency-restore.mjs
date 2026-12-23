// Offline planner for the emergency restore of the application D1 (CF-08).
// It never contacts Cloudflare: the operator supplies the two readbacks and
// applies the printed SQL. The Recovery D1 is never restored: it is the only
// store that still knows the withdrawals and erasures made after the restore point.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const MIGRATIONS = new URL('../cloudflare/api/migrations/', import.meta.url);
const UID = /^k_[A-Za-z0-9_-]{43}$/;

export const APP_OWNERS_SQL = `SELECT p.uid, s.status, s.consent_revision AS revision,
  s.fence_epoch AS epoch, s.erased_before_revision AS erased,
  EXISTS (SELECT 1 FROM kinde_account_erasure_intents i WHERE i.uid=p.uid) AS intent
  FROM auth_principals p LEFT JOIN sync_subjects s ON s.uid=p.uid ORDER BY p.uid`;
export const RECOVERY_OWNERS_SQL = `SELECT o.uid, f.status, f.consent_revision AS revision,
  f.fence_epoch AS epoch, f.erased_before_revision AS erased,
  EXISTS (SELECT 1 FROM recovery_account_erasure_denials d WHERE d.uid=o.uid) AS denied
  FROM (SELECT uid FROM recovery_owner_fences UNION SELECT uid FROM recovery_account_erasure_denials) o
  LEFT JOIN recovery_owner_fences f ON f.uid=o.uid ORDER BY o.uid`;

function byOwner(rows, flag) {
  assert.ok(Array.isArray(rows), 'missing owner readback');
  const owners = new Map();
  for (const row of rows) {
    assert.ok(UID.test(row?.uid) && !owners.has(row.uid) && [0, 1].includes(row[flag]),
      'invalid owner readback');
    owners.set(row.uid, row);
  }
  return owners;
}

function sameHealthState(app, recovery) {
  if (app.status === null || !recovery || recovery.status === null) {
    // A Recovery enrollment still waiting for its first consent grants nothing.
    return app.status === null && (!recovery || recovery.status === null || recovery.status === 'pending');
  }
  const status = app.status === recovery.status
    || (app.status === 'withdrawn' && recovery.status === 'blocked');
  return status && app.revision === recovery.revision && app.epoch === recovery.epoch
    && app.erased === recovery.erased;
}

/**
 * keep: both stores agree. resume: the restored app still holds the erasure
 * decision, so the ordinary runner finishes it. purge: Recovery knows a later
 * decision that the restored app has lost. unknown: registered after the
 * restore point, nothing to purge but its Kinde identity must be removed too.
 */
export function classifyOwners({ app, recovery }) {
  const appOwners = byOwner(app, 'intent');
  const recoveryOwners = byOwner(recovery, 'denied');
  const plan = { keep: [], resume: [], purge: [], unknown: [] };
  for (const [uid, row] of appOwners) {
    const floor = recoveryOwners.get(uid);
    if (row.intent) plan.resume.push(uid);
    else plan[!floor?.denied && sameHealthState(row, floor) ? 'keep' : 'purge'].push(uid);
  }
  for (const uid of recoveryOwners.keys()) if (!appOwners.has(uid)) plan.unknown.push(uid);
  return plan;
}

function currentSchema() {
  const db = new DatabaseSync(':memory:');
  try {
    for (const name of readdirSync(MIGRATIONS).filter(file => file.endsWith('.sql')).sort()) {
      db.exec(readFileSync(new URL(name, MIGRATIONS), 'utf8'));
    }
    const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' ORDER BY rowid").all();
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all().map(row => row.name)
      .filter(name => db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get(name, 'uid'));
    const parents = new Map(tables.map(name => [name, new Set(
      db.prepare('SELECT "table" AS parent FROM pragma_foreign_key_list(?)').all(name)
        .map(row => row.parent).filter(parent => parent !== name && tables.includes(parent)))]));
    // Children first: ON DELETE RESTRICT is immediate even with deferred keys.
    const ordered = [];
    while (parents.size) {
      const leaves = [...parents.keys()].filter(name => ![...parents.values()].some(set => set.has(name)));
      assert.ok(leaves.length, 'cyclic owner tables');
      for (const name of leaves) { ordered.push(name); parents.delete(name); }
    }
    return { triggers, ordered };
  } finally { db.close(); }
}

/** SQL for the restored app D1 only, with the complete current schema applied. */
export function reconciliationSql(plan) {
  const { triggers, ordered } = currentSchema();
  const now = "CAST(strftime('%s','now') AS INTEGER) * 1000";
  const sql = [
    `UPDATE auth_sessions SET revoked_at_ms=MAX(issued_at_ms, ${now}) WHERE revoked_at_ms IS NULL;`,
    'DELETE FROM auth_oauth_attempts;',
    'DELETE FROM kinde_deletion_oauth_attempts;',
    // A code revoked or spent after the restore point would work again.
    `UPDATE invite_codes SET revoked_at_ms=MAX(created_at_ms, ${now}) WHERE uid IS NULL AND revoked_at_ms IS NULL;`,
  ];
  if (plan.purge.length) {
    for (const uid of plan.purge) assert.match(uid, UID, 'invalid owner');
    const owners = '(' + plan.purge.map(uid => `'${uid}'`).join(',') + ')';
    sql.push(...triggers.map(({ name }) => `DROP TRIGGER ${name};`));
    // Keep a spent code spent, without the owner it admitted.
    sql.push(`UPDATE invite_codes SET uid=NULL, linked_at_ms=NULL, revoked_at_ms=MAX(created_at_ms, ${now}) WHERE uid IN ${owners};`);
    sql.push(...ordered.filter(name => name !== 'invite_codes')
      .map(name => `DELETE FROM ${name} WHERE uid IN ${owners};`));
    sql.push(...triggers.map(({ sql: body }) => body + ';'));
  }
  return sql.join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [command, file] = process.argv.slice(2);
  if (command === 'queries' && !file) {
    console.log(`-- app D1\n${APP_OWNERS_SQL};\n\n-- Recovery D1\n${RECOVERY_OWNERS_SQL};`);
  } else if (command === 'plan' && file) {
    const plan = classifyOwners(JSON.parse(readFileSync(file, 'utf8')));
    console.error(JSON.stringify(Object.fromEntries(Object.entries(plan).map(([key, uids]) => [key, uids.length]))));
    process.stdout.write(reconciliationSql(plan));
  } else {
    console.error('usage: plan-d1-emergency-restore.mjs queries | plan <readbacks.json>');
    process.exitCode = 1;
  }
}
