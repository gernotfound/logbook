import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TARGETS } from './verify-cloudflare-freshstart-d1.mjs';
import { verifyGuestRegistrationRecoverySource } from './verify-cf03-0023-d1-migration.mjs';
import { D1_SCHEMA_OBJECTS_SQL } from './cloudflare-d1-baseline-schema.mjs';

const APP_0025_SHA256 = '248bbcbb75431e640f4e331646563c52d1dff021c98ec3171039ee0811624d49';
const APP_NEW = [
  ['0024_health_consent_generations.sql', '87c5d0dbe7d7fb8fff9f3c92c2d7ec93bc42c930c57a50dd9535d5fc1629c2a5'],
  ['0025_renewed_cloud_key_issuance.sql', APP_0025_SHA256],
  ['0026_stage_health_withdrawal.sql', '60d0bc83a352c52e32f156038550bafc8fa826848264fda59ec570e501fab7a0'],
  ['0027_single_account_session.sql', '60f467b44972684bc8b0d7379ba462c55e4744f525fa00fcbd21060d8be9b9cd'],
  ['0028_inactivity_verified_origin.sql', 'f8bdce40f92908a931f5093d102b79f1770d0a0f170066efa553271cccbe7476'],
  ['0029_online_session_sync.sql', '566246d53d6ea588155b859bf351d3600884bcdb64e7a2f5a783dbea769cb2f7'],
  ['0030_operator_account_erasure.sql', '2aad99e7974215566a7ab2d64e68521cea14fdf0ffa29f8b1b47289ba700823d'],
  ['0031_invite_codes.sql', '9d3b5573367bdf3ae3ed926c7a1469898eec56a582f79a0bfdbcd74c9b852163'],
  ['0032_health_legal_renewals.sql', 'a0c11a323b4ce78c952e40633084b487c2de8f716082142c3f54873efacc1a1b'],
  ['0033_oauth_session_publication.sql', 'fc43e03ecd0536b108b0a1fafae30337152c7a57e376e44fabb1646f7da03ac3'],
];
const RECOVERY_NEW = [
  ['0006_consent_reacceptance_witness.sql', 'ddbecdf662027f7c9e7ccf92219c141aecf4f7de3ae334d15de437133c98b3da'],
];
const PHASES = Object.freeze({ before: [23, 5], recovery: [23, 6], app24: [24, 6],
  after: [25, 6], 'before-withdrawal': [25, 6], 'before-single-session': [26, 6], 'after-single-session': [27, 6],
  'before-inactivity-origin': [27, 6], 'after-inactivity-origin': [28, 6],
  'before-online-session': [28, 6], 'after-online-session': [29, 6],
  'before-operator-erasure': [29, 6], 'after-operator-erasure': [30, 6],
  'before-invite-codes': [30, 6], 'after-invite-codes': [31, 6],
  'before-legal-renewals': [31, 6], 'after-legal-renewals': [32, 6], release: [32, 6] });
const SINGLE_SESSION_PHASES = ['after-single-session', 'before-inactivity-origin', 'after-inactivity-origin',
  'before-online-session', 'after-online-session', 'before-operator-erasure', 'after-operator-erasure',
  'before-invite-codes', 'after-invite-codes', 'before-legal-renewals', 'after-legal-renewals'];
// 0030 rebuilds the erasure decision tables. Every closed account must keep
// its decision, and every deleted account its terminal proof.
const ERASURE_DECISION_PHASES = ['before-operator-erasure', 'after-operator-erasure'];
const LOST_ERASURE_DECISIONS_SQL = `SELECT COUNT(*) AS lostErasureDecisions FROM auth_principals p WHERE
  (p.status != 'active' AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_intents i WHERE i.uid = p.uid))
  OR (p.status = 'deleted' AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_completions c WHERE c.uid = p.uid))`;

function isSec3Transition(phase) {
  return !['release', 'before-withdrawal', 'before-single-session', ...SINGLE_SESSION_PHASES].includes(phase);
}

function list(target) {
  return readdirSync(target.dir).filter(name => name.endsWith('.sql')).sort();
}

export function verifySec3MigrationSource({ appNames = list(TARGETS.app),
  recoveryNames = list(TARGETS.recovery) } = {}) {
  const historical = verifyGuestRegistrationRecoverySource({
    appNames: appNames.slice(0, 23), recoveryNames: recoveryNames.slice(0, 5),
  });
  const expected = { app: [...historical.app, ...APP_NEW.map(x => x[0])],
    recovery: [...historical.recovery, ...RECOVERY_NEW.map(x => x[0])] };
  assert.deepEqual(appNames, expected.app, 'unexpected application migration manifest');
  assert.deepEqual(recoveryNames, expected.recovery, 'unexpected Recovery migration manifest');
  for (const [target, additions] of [[TARGETS.app, APP_NEW], [TARGETS.recovery, RECOVERY_NEW]]) {
    for (const [name, hash] of additions) {
      const sql = readFileSync(new URL(name, target.dir));
      assert.equal(createHash('sha256').update(sql).digest('hex'), hash,
        'unreviewed SEC-3 migration: ' + name);
    }
  }
  return expected;
}

function expectedSchema(target, names) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    for (const name of names) db.exec(readFileSync(new URL(name, target.dir), 'utf8'));
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined);
    return db.prepare(D1_SCHEMA_OBJECTS_SQL).all().map(row => ({ ...row }));
  } finally { db.close(); }
}

function expectedPhase(phase) {
  assert.ok(Object.hasOwn(PHASES, phase), 'unknown SEC-3 migration phase');
  const manifest = verifySec3MigrationSource();
  const [app, recovery] = PHASES[phase];
  return { app: manifest.app.slice(0, app), recovery: manifest.recovery.slice(0, recovery) };
}

function normalizeSchema(rows) {
  assert.ok(Array.isArray(rows), 'missing D1 schema inventory');
  return rows.map(({ type, name, tableName, sql }) => ({ type, name, tableName, sql }))
    .sort((a, b) => a.type.localeCompare(b.type, 'en') || a.name.localeCompare(b.name, 'en'));
}

function verifyDatabase(database, target, names) {
  assert.equal(database?.metadata?.uuid, target.id, 'D1 UUID mismatch');
  assert.equal(database.metadata.name, target.name, 'D1 name mismatch');
  assert.equal(database.metadata.jurisdiction, 'eu', 'D1 jurisdiction mismatch');
  assert.equal(database.metadata.read_replication?.mode, 'disabled', 'unexpected D1 replication');
  assert.ok(typeof database.bookmark === 'string' && database.bookmark.length > 0, 'missing bookmark');
  assert.deepEqual(database.ledger, names.map((name, i) => ({ id: i + 1, name })),
    'D1 ledger differs from exact migration phase');
  const expected = normalizeSchema(expectedSchema(target, names));
  assert.deepEqual(normalizeSchema(database.schema), expected, 'D1 schema differs from reviewed SQL');
  return { migrations: names.length, objects: expected.length,
    sha256: createHash('sha256').update(JSON.stringify(expected)).digest('hex') };
}

const APP_EMPTY = ['health_consent_acceptances', 'cloud_account_keys', 'cloud_key_issuance',
  'sync_subjects', 'sync_state', 'sync_documents', 'sync_replicas', 'sync_receipts',
  'sync_replica_mutations', 'health_erasure_jobs', 'health_erasure_finalizations',
  'kinde_account_erasure_intents', 'kinde_account_erasure_requests', 'kinde_erasure_targets'];
const RECOVERY_EMPTY = ['recovery_owner_fences', 'recovery_erasure_cutoffs',
  'recovery_account_erasure_denials'];

function recoveryTables(phase) {
  return phase === 'before' ? RECOVERY_EMPTY : [...RECOVERY_EMPTY, 'recovery_consent_reacceptances'];
}

function assertEmpty(counts, tables) {
  assert.deepEqual(counts, [Object.fromEntries(tables.map(table => [table, 0]))],
    'SEC-3 empty-health migration precondition changed');
}

export function verifySec3MigrationSnapshot(snapshot, phase) {
  const names = expectedPhase(phase);
  const app = verifyDatabase(snapshot.app, TARGETS.app, names.app);
  const recovery = verifyDatabase(snapshot.recovery, TARGETS.recovery, names.recovery);
  if (isSec3Transition(phase)) {
    assert.deepEqual(snapshot.recovery.control, [{ mode: 'open', generation: 2 }],
      'Recovery pin changed during SEC-3 transition');
    assertEmpty(snapshot.app.counts, APP_EMPTY);
    assertEmpty(snapshot.recovery.counts, recoveryTables(phase));
  }
  if (SINGLE_SESSION_PHASES.includes(phase)) {
    assert.deepEqual(snapshot.app.duplicateOwners, [{ duplicateOwners: 0 }],
      'more than one unrevoked application session per account');
  }
  if (ERASURE_DECISION_PHASES.includes(phase)) {
    assert.deepEqual(snapshot.app.lostErasureDecisions, [{ lostErasureDecisions: 0 }],
      'closed account without its erasure decision or terminal proof');
  }
  // The later withdrawal preflight and release do not assume empty data.
  // The separate signed Recovery gate attests live generation and bindings.
  return { phase, app, recovery, providerWrites: 0 };
}

export async function inspectSec3Migration({ phase, account, token, request = fetch }) {
  expectedPhase(phase);
  assert.match(account ?? '', /^[a-f0-9]{32}$/);
  assert.ok(typeof token === 'string' && token.length > 0, 'missing D1 read credential');
  async function read(target, suffix, sql) {
    const response = await request('https://api.cloudflare.com/client/v4/accounts/'
      + account + '/d1/database/' + target.id + suffix, {
      method: sql ? 'POST' : 'GET', redirect: 'error',
      headers: { Authorization: 'Bearer ' + token,
        ...(sql ? { 'Content-Type': 'application/json' } : {}) },
      ...(sql ? { body: JSON.stringify({ sql }) } : {}), signal: AbortSignal.timeout(12000),
    });
    assert.ok(response.ok, 'D1 readback rejected');
    const data = await response.json();
    assert.equal(data?.success, true);
    if (!sql) return data.result;
    assert.ok(Array.isArray(data.result) && data.result.length === 1
      && data.result[0]?.success === true && Array.isArray(data.result[0]?.results));
    return data.result[0].results;
  }
  const countSql = tables => 'SELECT ' + tables.map(t => '(SELECT count(*) FROM '
    + t + ') AS ' + t).join(', ');
  async function inventory(target, tables) {
    const countsBefore = isSec3Transition(phase) ? await read(target, '/query', countSql(tables)) : null;
    const metadata = await read(target, '');
    const bookmark = (await read(target, '/time_travel/bookmark'))?.bookmark;
    const ledger = await read(target, '/query', 'SELECT id, name FROM d1_migrations ORDER BY id');
    const schema = await read(target, '/query', D1_SCHEMA_OBJECTS_SQL);
    const counts = isSec3Transition(phase) ? await read(target, '/query', countSql(tables)) : null;
    assert.deepEqual(counts, countsBefore, 'D1 census changed during readback');
    return { metadata, bookmark, ledger, schema, counts };
  }
  const controlSql = 'SELECT mode, generation FROM recovery_control WHERE singleton = 1';
  const before = isSec3Transition(phase) ? await read(TARGETS.recovery, '/query', controlSql) : null;
  const app = await inventory(TARGETS.app, APP_EMPTY);
  if (SINGLE_SESSION_PHASES.includes(phase)) {
    app.duplicateOwners = await read(TARGETS.app, '/query',
      'SELECT COUNT(*) AS duplicateOwners FROM (SELECT uid FROM auth_sessions WHERE revoked_at_ms IS NULL GROUP BY uid HAVING COUNT(*) > 1)');
  }
  if (ERASURE_DECISION_PHASES.includes(phase)) {
    app.lostErasureDecisions = await read(TARGETS.app, '/query', LOST_ERASURE_DECISIONS_SQL);
  }
  const recovery = await inventory(TARGETS.recovery, recoveryTables(phase));
  recovery.control = isSec3Transition(phase) ? await read(TARGETS.recovery, '/query', controlSql) : null;
  assert.deepEqual(recovery.control, before, 'Recovery control changed during readback');
  return verifySec3MigrationSnapshot({ app, recovery }, phase);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    assert.equal(process.argv.length, 3);
    const phase = process.argv[2];
    console.log(JSON.stringify(await inspectSec3Migration({ phase,
      account: process.env.CLOUDFLARE_ACCOUNT_ID, token: process.env.CLOUDFLARE_D1_READ_TOKEN })));
  } catch {
    // Do not emit live SQL or account data into CI logs.
    console.error('D1 exact schema readback failed: STOP, no provider write');
    process.exitCode = 1;
  }
}
