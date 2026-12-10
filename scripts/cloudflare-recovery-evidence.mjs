import assert from 'node:assert/strict';
import { D1_SCHEMA_OBJECTS_SQL, loadExpectedD1Schema } from './cloudflare-d1-baseline-schema.mjs';

const DATABASE = 'thelogbook-prod-recovery-eu-fresh-20261129';
const DATABASE_ID = 'b06447f8-47f2-476e-9772-332af43f1c29';
export const RECOVERY_EVIDENCE_FORMAT = 'thelogbook-cf08-recovery-evidence-v1';
export const MAX_RECOVERY_EVIDENCE_BYTES = 32 * 1024 * 1024;
const MIGRATIONS = [
  '0001_independent_owner_fences.sql', '0002_block_replace_bypass.sql',
  '0003_withdraw_pending_health_consent.sql', '0004_health_erasure_cutoffs.sql',
  '0005_account_erasure_denials.sql',
];
// All application-owned Recovery tables, not the application database or
// provider-internal state. Cast integers to text to preserve exact int64 values.
const TABLES = {
  recovery_control: { singleton: 'integer', mode: 'text', generation: 'integer' },
  recovery_owner_fences: { uid: 'text', status: 'text', consent_revision: 'integer',
    fence_epoch: 'integer', erased_before_revision: 'integer', change_seq: 'integer' },
  recovery_erasure_cutoffs: { uid: 'text', consent_revision: 'integer',
    fence_epoch: 'integer', next_check_ms: 'integer', finalized: 'integer' },
  recovery_account_erasure_denials: { uid: 'text', intent_digest: 'text' },
};
const SECTIONS = ['schema', 'ledger', ...Object.keys(TABLES)];
const SOURCES = {
  schema: '(' + D1_SCHEMA_OBJECTS_SQL + ')', ledger: 'd1_migrations',
  ...Object.fromEntries(Object.keys(TABLES).map(name => [name, name])),
};
function jsonFields(fields) {
  return Object.entries(fields).map(([name, type]) => "'" + name + "', "
    + (type === 'integer' ? 'CAST(' + name + ' AS TEXT)' : name)).join(', ');
}
function selectSection(name, fields) {
  return "SELECT '" + name + "' AS section, json_object(" + jsonFields(fields)
    + ') AS payload FROM ' + SOURCES[name];
}
// Counts and all rows share one SQLite statement snapshot. Independent per-table
// queries could otherwise miss a concurrent denial or produce a mixed ledger.
const metadataSelects = [
  "SELECT 'counts' AS section, json_object(" + SECTIONS.map(name => "'" + name
    + "', CAST((SELECT COUNT(*) FROM " + SOURCES[name] + ') AS TEXT)').join(', ') + ') AS payload',
  selectSection('schema', { type: 'text', name: 'text', tableName: 'text', sql: 'text' }),
  selectSection('ledger', { id: 'integer', name: 'text', applied_at: 'text' }),
];
const recordSelects = Object.entries(TABLES).map(([name, fields]) => selectSection(name, fields));
assert.ok(metadataSelects.length <= 5 && recordSelects.length <= 5, 'D1 compound SELECT limit');
// D1 permits at most five SELECT terms per compound statement. Group schema
// evidence and records separately without losing the single-statement snapshot.
export const RECOVERY_EVIDENCE_SQL = [metadataSelects, recordSelects]
  .map(selects => 'SELECT section, payload FROM (' + selects.join(' UNION ALL ') + ')')
  .join(' UNION ALL ') + ' ORDER BY section, payload';

function exactKeys(value, keys) {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value), 'invalid evidence record');
  assert.deepEqual(Object.keys(value).sort(), [...keys].sort(), 'unknown or missing evidence field');
}
function decimal(value) {
  assert.ok(typeof value === 'string' && /^(?:0|[1-9][0-9]{0,18})$/.test(value), 'invalid integer');
  const n = BigInt(value);
  assert.ok(n <= 9223372036854775807n, 'integer out of range');
  return n;
}
export function requireExpectedRecoveryGeneration(value) {
  const n = decimal(value);
  assert.ok(n >= 1n && n <= BigInt(Number.MAX_SAFE_INTEGER), 'invalid expected generation');
  return value;
}
function distinct(rows, key) {
  assert.equal(new Set(rows.map(key)).size, rows.length, 'duplicate evidence record');
}
function requireOwner(row) {
  assert.ok(row.uid.length >= 1 && row.uid.length <= 128 && row.uid.trim() === row.uid
    && !row.uid.includes('/'), 'invalid Recovery owner');
}
function orderedSchema(rows) {
  return rows.map(row => ({ ...row })).sort((a, b) => a.type < b.type ? -1 : a.type > b.type ? 1
    : a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}
export function inspectRecoveryEvidence(evidence, generation, expected = loadExpectedD1Schema('recovery/migrations/')) {
  requireExpectedRecoveryGeneration(generation);
  assert.deepEqual(expected.migrations, MIGRATIONS, 'archive reader requires review for new Recovery schema');
  exactKeys(evidence, ['format', 'databaseId', 'capturedAt', 'rows']);
  assert.equal(evidence.format, RECOVERY_EVIDENCE_FORMAT);
  assert.equal(evidence.databaseId, DATABASE_ID);
  assert.ok(typeof evidence.capturedAt === 'string'
    && new Date(evidence.capturedAt).toISOString() === evidence.capturedAt, 'invalid capture time');
  assert.ok(Array.isArray(evidence.rows), 'missing Recovery rows');
  const sections = Object.fromEntries(['counts', ...SECTIONS].map(name => [name, []]));
  for (const row of evidence.rows) {
    exactKeys(row, ['section', 'payload']);
    assert.ok(Object.hasOwn(sections, row.section) && typeof row.payload === 'string', 'unexpected evidence section');
    sections[row.section].push(JSON.parse(row.payload));
  }
  assert.equal(sections.counts.length, 1, 'missing or duplicated count witness');
  const counts = sections.counts[0];
  exactKeys(counts, SECTIONS);
  for (const section of SECTIONS) assert.equal(decimal(counts[section]), BigInt(sections[section].length), 'incomplete section');
  assert.deepEqual(orderedSchema(sections.schema), orderedSchema(expected.schema), 'Recovery schema mismatch');
  const ledger = sections.ledger;
  for (const row of ledger) {
    exactKeys(row, ['id', 'name', 'applied_at']);
    assert.ok(typeof row.applied_at === 'string' && row.applied_at.length > 0, 'missing ledger time');
  }
  assert.deepEqual(ledger.map(row => [row.id, row.name]).sort((a, b) => Number(a[0]) - Number(b[0])),
    MIGRATIONS.map((name, i) => [String(i + 1), name]), 'Recovery ledger mismatch');
  for (const [table, fields] of Object.entries(TABLES)) {
    for (const row of sections[table]) {
      exactKeys(row, Object.keys(fields));
      for (const [name, type] of Object.entries(fields)) {
        if (type === 'integer') decimal(row[name]);
        else assert.equal(typeof row[name], 'string', 'invalid text field');
      }
    }
  }
  const [control] = sections.recovery_control;
  assert.equal(sections.recovery_control.length, 1);
  assert.equal(control.singleton, '1');
  assert.equal(control.generation, generation, 'Recovery generation mismatch');
  assert.ok(['sealed', 'open'].includes(control.mode), 'invalid Recovery mode');
  const owners = sections.recovery_owner_fences;
  const cutoffs = sections.recovery_erasure_cutoffs;
  const denials = sections.recovery_account_erasure_denials;
  if (generation === '1') assert.ok(control.mode === 'sealed' && !owners.length && !cutoffs.length && !denials.length,
    'first baseline must be sealed and empty');
  distinct(owners, row => row.uid);
  distinct(cutoffs, row => JSON.stringify([row.uid, row.consent_revision, row.fence_epoch]));
  distinct(denials, row => row.uid);
  const ownerIds = new Set(owners.map(row => row.uid));
  for (const row of owners) {
    requireOwner(row);
    assert.ok(['pending', 'active', 'blocked', 'withdrawn', 'deleted'].includes(row.status));
    assert.ok(decimal(row.fence_epoch) >= 1n && decimal(row.change_seq) >= 1n
      && decimal(row.erased_before_revision) <= decimal(row.consent_revision));
    if (row.status === 'pending') assert.ok(row.consent_revision === '0' && row.erased_before_revision === '0');
  }
  for (const row of cutoffs) {
    assert.ok(ownerIds.has(row.uid) && decimal(row.consent_revision) >= 1n
      && decimal(row.fence_epoch) >= 1n && ['0', '1'].includes(row.finalized));
  }
  for (const row of denials) assert.ok(/^k_[A-Za-z0-9_-]{43}$/.test(row.uid) && /^[a-f0-9]{64}$/.test(row.intent_digest));
  return { generation, mode: control.mode, owners: owners.length, cutoffs: cutoffs.length, denials: denials.length };
}

// A previous, independently retained witness is evidence of a minimum, not a
// complete event history. An unchanged generation cannot prove no decisions
// disappeared between captures; never use this comparison to reopen access.
export function compareRecoveryEvidence(previous, current, previousGeneration, generation, expected) {
  inspectRecoveryEvidence(previous, previousGeneration, expected);
  inspectRecoveryEvidence(current, generation, expected);
  assert.ok(decimal(generation) >= decimal(previousGeneration), 'Recovery generation regressed');
  const rank = ['pending', 'active', 'blocked', 'withdrawn', 'deleted'];
  function map(evidence, table, key) {
    return new Map(evidence.rows.filter(row => row.section === table)
      .map(row => { const data = JSON.parse(row.payload); return [key(data), data]; }));
  }
  function preserve(table, key, check) {
    const later = map(current, table, key);
    for (const [id, before] of map(previous, table, key)) {
      const after = later.get(id);
      assert.ok(after, 'previous Recovery decision missing');
      check(before, after);
    }
  }
  function nondecreasing(before, after, fields) {
    for (const field of fields) assert.ok(decimal(after[field]) >= decimal(before[field]), 'Recovery floor regressed');
  }
  preserve('recovery_owner_fences', row => row.uid, (before, after) => {
    nondecreasing(before, after, ['consent_revision', 'fence_epoch', 'erased_before_revision', 'change_seq']);
    assert.ok(rank.indexOf(after.status) >= rank.indexOf(before.status), 'Recovery status regressed');
    if (after.change_seq === before.change_seq || (before.status === after.status && before.status !== 'withdrawn')) {
      assert.deepEqual(after, before, 'unchanged or terminal decision changed');
    }
  });
  preserve('recovery_erasure_cutoffs', row => JSON.stringify([row.uid, row.consent_revision, row.fence_epoch]), (before, after) => {
    nondecreasing(before, after, ['next_check_ms', 'finalized']);
    if (before.finalized === '1') assert.deepEqual(after, before, 'terminal cutoff changed');
  });
  preserve('recovery_account_erasure_denials', row => row.uid, (before, after) => assert.deepEqual(after, before, 'account denial changed'));
}

export async function captureRecoveryEvidence({ account, token, generation, request = fetch, expected }) {
  requireExpectedRecoveryGeneration(generation);
  assert.match(account ?? '', /^[a-f0-9]{32}$/);
  assert.ok(typeof token === 'string' && token.length > 0, 'missing D1 Read token');
  const root = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/d1/database/' + DATABASE_ID;
  async function call(suffix, sql) {
    const response = await request(root + suffix, {
      method: sql ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + token, ...(sql ? { 'Content-Type': 'application/json' } : {}) },
      ...(sql ? { body: JSON.stringify({ sql }) } : {}),
    });
    assert.ok(response.ok, 'D1 read rejected');
    const bytes = await response.arrayBuffer();
    assert.ok(bytes.byteLength <= MAX_RECOVERY_EVIDENCE_BYTES, 'Recovery evidence exceeds supported size');
    const body = JSON.parse(Buffer.from(bytes).toString('utf8'));
    assert.equal(body.success, true, 'D1 read failed');
    return body.result;
  }
  const metadata = await call('');
  assert.ok(metadata?.uuid === DATABASE_ID && metadata.name === DATABASE
    && metadata.jurisdiction === 'eu' && metadata.read_replication?.mode === 'disabled', 'unexpected Recovery target');
  const result = await call('/query', RECOVERY_EVIDENCE_SQL);
  assert.ok(Array.isArray(result) && result.length === 1 && result[0]?.success === true);
  const evidence = { format: RECOVERY_EVIDENCE_FORMAT, databaseId: DATABASE_ID, capturedAt: new Date().toISOString(), rows: result[0].results };
  inspectRecoveryEvidence(evidence, generation, expected);
  return evidence;
}
