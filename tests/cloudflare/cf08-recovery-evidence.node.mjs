import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { loadExpectedD1Schema } from '../../scripts/cloudflare-d1-baseline-schema.mjs';
import {
  RECOVERY_EVIDENCE_SQL, captureRecoveryEvidence, compareRecoveryEvidence, inspectRecoveryEvidence,
} from '../../scripts/cloudflare-recovery-evidence.mjs';
import {
  decryptRecoveryEvidence, encryptRecoveryEvidence, readPreviousRecoveryEvidence,
  verifyRecoveryEvidenceFile, writeRecoveryEvidenceFile,
} from '../../scripts/capture-cloudflare-recovery-evidence.mjs';

const databaseId = 'b06447f8-47f2-476e-9772-332af43f1c29';
const database = 'thelogbook-prod-recovery-eu-fresh-20261129';
const account = 'a'.repeat(32);
const passphrase = 'synthetic-only archive passphrase 01';
const uid = 'k_' + 'a'.repeat(43);
const expected = loadExpectedD1Schema('recovery/migrations/');

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON');
  for (const [index, name] of expected.migrations.entries()) {
    db.exec(readFileSync(new URL('../../cloudflare/recovery/migrations/' + name, import.meta.url), 'utf8'));
    if (index === 0) db.exec('CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)');
    db.prepare('INSERT INTO d1_migrations(id,name) VALUES (?,?)').run(index + 1, name);
  }
  const calls = [];
  const metadata = { uuid: databaseId, name: database, jurisdiction: 'eu', read_replication: { mode: 'disabled' } };
  const request = async (url, options) => {
    calls.push({ url, options });
    assert.equal(url, 'https://api.cloudflare.com/client/v4/accounts/' + account + '/d1/database/' + databaseId + (options.method === 'POST' ? '/query' : ''));
    assert.equal(options.headers.Authorization, 'Bearer synthetic-read-token');
    assert.equal(options.redirect, 'error');
    if (options.method === 'GET') return Response.json({ success: true, result: metadata });
    const { sql } = JSON.parse(options.body);
    assert.equal(sql, RECOVERY_EVIDENCE_SQL);
    assert.match(sql, /^SELECT /);
    assert.ok(!/[;]|--|\/\*/.test(sql));
    return Response.json({ success: true, result: [{ success: true, results: db.prepare(sql).all() }] });
  };
  const capture = generation => captureRecoveryEvidence({ account, token: 'synthetic-read-token', generation, request });
  return { db, calls, capture, metadata };
}
function openRegistry(db) {
  db.exec("UPDATE recovery_control SET mode='open',generation=2 WHERE singleton=1");
  db.prepare("INSERT INTO recovery_owner_fences VALUES (?,'pending',0,1,0,1)").run(uid);
  db.prepare("UPDATE recovery_owner_fences SET status='active',consent_revision=1,change_seq=2 WHERE uid=?").run(uid);
  db.prepare("INSERT INTO recovery_account_erasure_denials VALUES (?,?)").run(uid, 'a'.repeat(64));
  db.prepare('INSERT INTO recovery_erasure_cutoffs(uid,consent_revision,fence_epoch) VALUES (?,1,1)').run(uid);
  // The value deliberately exceeds JS's safe integer range; loss is unacceptable.
  db.prepare('UPDATE recovery_erasure_cutoffs SET next_check_ms=9223372036854775807 WHERE uid=?').run(uid);
}
function rows(evidence, section) {
  return evidence.rows.filter(row => row.section === section).map(row => JSON.parse(row.payload));
}
function replaceRow(evidence, section, transform) {
  const changed = structuredClone(evidence);
  const row = changed.rows.find(row => row.section === section);
  row.payload = JSON.stringify(transform(JSON.parse(row.payload)));
  return changed;
}
function removeSectionRow(evidence, section) {
  const changed = structuredClone(evidence);
  changed.rows.splice(changed.rows.findIndex(row => row.section === section), 1);
  return replaceRow(changed, 'counts', count => ({ ...count, [section]: String(Number(count[section]) - 1) }));
}

void test('one read-only query on the exact Recovery target captures the real sealed schema and ledger', async t => {
  const { calls, capture } = fixture(t);
  const evidence = await capture('1');
  assert.deepEqual(inspectRecoveryEvidence(evidence, '1'), { generation: '1', mode: 'sealed', owners: 0, cutoffs: 0, denials: 0 });
  assert.equal(calls.length, 2);
  assert.equal(rows(evidence, 'schema').length, expected.schema.length);
  assert.equal(rows(evidence, 'ledger').length, 5);
  await assert.rejects(() => capture('2'), /generation mismatch/);
});

void test('future registry captures all denial/cutoff fields and compares prior durable decisions', async t => {
  const { db, capture } = fixture(t);
  const baseline = await capture('1');
  openRegistry(db);
  const prior = await capture('2');
  assert.deepEqual(inspectRecoveryEvidence(prior, '2'), { generation: '2', mode: 'open', owners: 1, cutoffs: 1, denials: 1 });
  assert.equal(rows(prior, 'recovery_owner_fences')[0].status, 'blocked');
  assert.equal(rows(prior, 'recovery_erasure_cutoffs')[0].next_check_ms, '9223372036854775807');
  compareRecoveryEvidence(baseline, prior, '1', '2');
  db.prepare("UPDATE recovery_owner_fences SET status='withdrawn',consent_revision=2,fence_epoch=2,erased_before_revision=2,change_seq=4 WHERE uid=?").run(uid);
  const later = await capture('2');
  assert.equal(rows(later, 'recovery_erasure_cutoffs')[0].finalized, '1');
  compareRecoveryEvidence(prior, later, '2', '2');
  assert.throws(() => compareRecoveryEvidence(later, prior, '2', '2'), /regressed/);
  for (const section of ['recovery_erasure_cutoffs', 'recovery_account_erasure_denials']) {
    assert.throws(() => compareRecoveryEvidence(later, removeSectionRow(later, section), '2', '2'), /decision missing/);
  }
  assert.throws(() => compareRecoveryEvidence(later, replaceRow(later, 'recovery_account_erasure_denials', row => ({ ...row, intent_digest: 'b'.repeat(64) })), '2', '2'), /denial changed/);
});

void test('missing, duplicate, malformed and changed schema/ledger evidence is rejected', async t => {
  const { db, capture } = fixture(t);
  openRegistry(db);
  const evidence = await capture('2');
  const truncated = structuredClone(evidence);
  truncated.rows.pop();
  assert.throws(() => inspectRecoveryEvidence(truncated, '2'), /incomplete section/);
  const duplicate = structuredClone(evidence);
  duplicate.rows.push(duplicate.rows.find(row => row.section === 'counts'));
  assert.throws(() => inspectRecoveryEvidence(duplicate, '2'), /count witness/);
  assert.throws(() => inspectRecoveryEvidence(replaceRow(evidence, 'recovery_owner_fences', row => ({ ...row, change_seq: 3 })), '2'), /invalid integer/);
  assert.throws(() => inspectRecoveryEvidence(replaceRow(evidence, 'ledger', row => ({ ...row, name: 'wrong.sql' })), '2'), /ledger mismatch/);
  db.exec('CREATE TABLE unexpected_data(value TEXT)');
  await assert.rejects(() => capture('2'), /schema mismatch/);
});

void test('wrong target and unsuccessful provider response cannot produce evidence', async t => {
  const { metadata, calls, capture } = fixture(t);
  metadata.uuid = 'different';
  await assert.rejects(() => capture('1'), /unexpected Recovery target/);
  assert.equal(calls.length, 1);
  await assert.rejects(() => captureRecoveryEvidence({ account, token: 'synthetic-read-token', generation: '1', request: async () => Response.json({ success: false }) }), /D1 read failed/);
});

void test('authenticated encryption rejects changed bytes and wrong passphrase', () => {
  const plain = Buffer.from('synthetic evidence bytes');
  const archive = encryptRecoveryEvidence(plain, passphrase);
  assert.deepEqual(decryptRecoveryEvidence(archive, passphrase), plain);
  assert.notDeepEqual(encryptRecoveryEvidence(plain, passphrase), archive);
  const tampered = Buffer.from(archive);
  tampered[tampered.length - 17] ^= 1;
  assert.throws(() => decryptRecoveryEvidence(tampered, passphrase));
  assert.throws(() => decryptRecoveryEvidence(archive, 'another synthetic passphrase 02'));
  assert.throws(() => decryptRecoveryEvidence(archive.subarray(0, -1), passphrase));
});

void test('encrypted file is verified offline, refuses overwrite and requires prior external digest', async t => {
  const { capture } = fixture(t);
  const evidence = await capture('1');
  const dir = await mkdtemp(join(tmpdir(), 'recovery-evidence-fixture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'witness.enc');
  const first = await writeRecoveryEvidenceFile(path, passphrase, evidence, '1');
  const encrypted = await readFile(path);
  assert.ok(!encrypted.includes(Buffer.from('recovery_owner_fences')));
  assert.deepEqual(await verifyRecoveryEvidenceFile(path, passphrase, '1'), first);
  assert.deepEqual(await readPreviousRecoveryEvidence(path, passphrase, '1', first.sha256), evidence);
  await assert.rejects(() => readPreviousRecoveryEvidence(path, passphrase, '1', '0'.repeat(64)), /digest mismatch/);
  await assert.rejects(() => writeRecoveryEvidenceFile(path, passphrase, evidence, '1'), { code: 'EEXIST' });
  assert.deepEqual(await readFile(path), encrypted);
  const corrupted = Buffer.from(encrypted);
  corrupted[corrupted.length - 1] ^= 1;
  await writeFile(path, corrupted);
  await assert.rejects(() => verifyRecoveryEvidenceFile(path, passphrase, '1'));
});
