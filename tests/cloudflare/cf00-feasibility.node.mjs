import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { commitSyntheticBatch, prepareFixture, readReceipt, readSyntheticState } from '../../cloudflare/cf00/contract.mjs';
import worker, { PasswordProbe } from '../../cloudflare/cf00/probe-worker.mjs';
import { calculateCapacity, formatCapacityTable, FREE_LIMITS_2026_12_01, estimateMonthlyAccountFlows, estimateFullScanSensitivity } from '../../scripts/cf00-capacity-model.mjs';
import { applyCurrentD1Schema } from './current-d1-schema.mjs';
import { readDocumentPage, readReplicaControl, readReceipt as readProductionReceipt } from '../../cloudflare/api/d1-document-store.mjs';
import { readReplicaMutationReceipt, readPublicCheckpointClock } from '../../cloudflare/api/replica-maintenance.mjs';

class LocalD1Statement {
  constructor(db, sql, bindings = []) { this.db = db; this.sql = sql; this.bindings = bindings; }
  bind(...values) { return new LocalD1Statement(this.db, this.sql, values); }
  run() { return this.db.prepare(this.sql).run(...this.bindings); }
  async first() { return this.db.prepare(this.sql).get(...this.bindings) ?? null; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.bindings) }; }
}

class LocalD1ContractAdapter {
  constructor(file) { this.sqlite = new DatabaseSync(file); this.sqlite.exec('PRAGMA busy_timeout=3000;'); }
  prepare(sql) { return new LocalD1Statement(this.sqlite, sql); }
  async batch(statements) {
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const outcomes = statements.map(s => s.run());
      this.sqlite.exec('COMMIT');
      return outcomes;
    } catch (error) {
      this.sqlite.exec('ROLLBACK');
      throw error;
    }
  }
  close() { this.sqlite.close(); }
}

function withDb(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'thelogbook-cf00-'));
  const file = join(dir, 'only-synthetic.sqlite3');
  const a = new LocalD1ContractAdapter(file);
  const b = new LocalD1ContractAdapter(file);
  return Promise.resolve().then(() => fn(a, b)).finally(() => {
    a.close(); b.close(); rmSync(dir, { recursive: true, force: true });
  });
}

const attempt = (writer, batchId, expectedRev = 0, consentEpoch = 7) => ({
  writer, batchId, expectedRev, consentEpoch,
});

void test('two writers using the same snapshot have one commit and one rollback (serial adapter)', () => withDb(async (a, b) => {
  await prepareFixture(a);
  const outcomes = await Promise.allSettled([
    commitSyntheticBatch(a, attempt('writer-a', 'batch000000000001-a')),
    commitSyntheticBatch(b, attempt('writer-b', 'batch000000000001-b')),
  ]);
  assert.deepEqual(outcomes.map(x => x.status).sort(), ['fulfilled', 'rejected']);
  const state = await readSyntheticState(a);
  assert.equal(state.control.revision, 1);
  assert.equal(state.control.consent_epoch, 7);
  assert.equal(state.docs.length, 1);
  const winner = outcomes[0].status === 'fulfilled' ? 'a' : 'b';
  const receipt = await readReceipt(a, `batch000000000001-${winner}`);
  assert.equal(receipt.committed_rev, 1);
  assert.equal(await readReceipt(a, `batch000000000001-${winner === 'a' ? 'b' : 'a'}`), null);
}));

void test('stale consent and failed late statement never persist receipt or document', () => withDb(async (a) => {
  await prepareFixture(a);
  await assert.rejects(commitSyntheticBatch(a, attempt('writer-a', 'batch000000000002-a', 0, 6)), /stale/i);
  assert.equal((await readSyntheticState(a)).control.revision, 0);
  await assert.rejects(a.batch([
    a.prepare('INSERT INTO cf00_receipt VALUES (?, ?, ?, ?, ?, ?)').bind('cf00-synthetic-owner', 'batch000000000002-b', 'writer-a', 0, 7, 1),
    a.prepare('INSERT INTO cf00_document VALUES (?, ?, ?, ?)').bind('cf00-synthetic-owner', 'writer-a', 'synthetic', 1),
    a.prepare('INSERT INTO cf00_receipt VALUES (?, ?, ?, ?, ?, ?)').bind('cf00-synthetic-owner', 'batch000000000002-b', 'writer-a', 0, 7, 1),
  ]), /UNIQUE/i);
  assert.equal((await readSyntheticState(a)).docs.length, 0);
  assert.equal(await readReceipt(a, 'batch000000000002-b'), null);
}));

void test('duplicate batch cannot produce a second commit; receipt permits lost-ACK recovery', () => withDb(async (a) => {
  await prepareFixture(a);
  const write = attempt('writer-a', 'batch000000000003-a');
  await commitSyntheticBatch(a, write);
  await assert.rejects(commitSyntheticBatch(a, write));
  // Reusing the same batch ID with a different write must not masquerade as its ACK.
  await assert.rejects(commitSyntheticBatch(a, attempt('writer-b', write.batchId)));
  const state = await readSyntheticState(a);
  assert.equal(state.control.revision, 1);
  assert.deepEqual(state.docs.map(doc => doc.path), ['writer-a']);
  assert.deepEqual({ ...(await readReceipt(a, write.batchId)) }, {
    writer: 'writer-a', expected_rev: 0, consent_epoch: 7, committed_rev: 1,
  });
}));

void test('SQLite adapter does not claim D1 provider metering', () => withDb(async (db) => {
  const secret = 'q'.repeat(48);
  const env = { DB: db, CF00_PROBE_ENABLED: 'true', CF00_PROBE_SECRET: secret };
  const headers = { 'x-cf00-secret': secret };
  const init = await worker.fetch(new Request('https://cf00.invalid/__cf00/init', { method: 'POST', headers }), env);
  assert.equal(init.status, 200);
  const response = await worker.fetch(new Request('https://cf00.invalid/__cf00/write', {
    method: 'POST',
    headers,
    body: JSON.stringify(attempt('writer-a', 'batch000000000004-a')),
  }), env);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.queryMetrics, null);
  const health = await worker.fetch(new Request('https://cf00.invalid/__cf00/health', {
    method: 'POST', headers,
  }), env);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ready: true, durableObjectBinding: false, d1Binding: true });
  const plan = await worker.fetch(new Request('https://cf00.invalid/__cf00/plan', {
    method: 'POST', headers,
  }), env);
  assert.equal(plan.status, 200);
  const evidence = await plan.json();
  assert.deepEqual(evidence.plans.map(item => item.name), ['control', 'receipt', 'document']);
  for (const item of evidence.plans) {
    assert.ok(item.detail.some(text => /USING (?:COVERING )?INDEX/.test(text)));
    assert.equal(item.queryMetrics, null);
  }
}));

void test('synthetic password credential round-trip rejects wrong, altered and malformed records', async () => {
  const probe = new PasswordProbe();
  const response = await probe.fetch(new Request('https://cf00.invalid/?algorithm=scrypt-lifecycle', {
    method: 'POST',
  }));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result, {
    algorithm: 'scrypt', N: 16384, r: 8, p: 5, saltBytes: 16, outputBits: 256,
    matchingPasswordAccepted: true,
    wrongPasswordRejected: true,
    tamperedDigestRejected: true,
    malformedCredentialRejected: true,
    freshSaltPerCredential: true,
  });
  for (const key of ['hash', 'salt', 'stored', 'password', 'credential']) assert.ok(!(key in result));
});

void test('authorized D1 routes reject a missing binding without touching data', async () => {
  const secret = 't'.repeat(48);
  const env = { CF00_PROBE_ENABLED: 'true', CF00_PROBE_SECRET: secret };
  for (const path of ['/__cf00/init', '/__cf00/write', '/__cf00/state',
    '/__cf00/receipt', '/__cf00/plan']) {
    const response = await worker.fetch(new Request('https://cf00.invalid' + path, {
      method: 'POST', headers: { 'x-cf00-secret': secret },
    }), env);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'd1-binding-unavailable' });
  }
});

void test('probe defaults to unavailable and requires a secret even when enabled', async () => {
  const url = 'https://cf00.invalid/__cf00/init';
  const missing = await worker.fetch(new Request(url, { method: 'POST' }), {});
  assert.equal(missing.status, 404);
  const invalid = await worker.fetch(new Request(url, { method: 'POST', headers: { 'x-cf00-secret': 'wrong' } }), {
    CF00_PROBE_ENABLED: 'true', CF00_PROBE_SECRET: 'a'.repeat(48),
  });
  assert.equal(invalid.status, 404);
});

void test('work factor probes use synthetic data and do not expose hash output', async () => {
  const probe = new PasswordProbe();
  const r = await probe.fetch(new Request('https://cf00.invalid/?algorithm=pbkdf2', { method: 'POST' }));
  const p = await r.json();
  assert.equal(r.status, 200);
  assert.equal(p.algorithm, 'pbkdf2-sha256');
  assert.equal(p.workFactor, 600000);
  assert.equal(p.outputBits, 256);
  assert.ok(p.wallMs > 0);
  assert.ok(!('hash' in p));
  const q = await probe.fetch(new Request('https://cf00.invalid/?algorithm=scrypt', { method: 'POST' }));
  const s = await q.json();
  assert.equal(q.status, 200);
  assert.equal(s.algorithm, 'scrypt');
  assert.deepEqual([s.N, s.r, s.p], [16384, 8, 5]);
  assert.ok(s.wallMs > 0);
  assert.ok(!('hash' in s));
});


void test('CF-00 Free synthetic capacity keeps a shared-account planning reserve separate from hard quota', () => {
  const x = calculateCapacity(1000, 'typical');
  assert.equal(x.quotas.workerRequestsPerDay.used, 30_000);
  assert.equal(x.quotas.d1RowsReadPerDay.used, 600_000);
  assert.equal(x.quotas.d1RowsWrittenPerDay.used, 55_000);
  assert.equal(x.quotas.d1RowsWrittenPerDay.planningBudget, 80_000);
  assert.equal(x.quotas.d1RowsWrittenPerDay.limit, FREE_LIMITS_2026_12_01.d1RowsWrittenPerDay);
  assert.equal(x.illustrativeFirstMonthAuthEmails, 1100);
  const heavy = calculateCapacity(1000, 'heavy');
  assert.equal(heavy.quotas.d1RowsWrittenPerDay.state, 'EXCEEDS_FREE');
  assert.equal(heavy.quotas.d1BytesPerDatabase.state, 'EXCEEDS_FREE');
  assert.equal(heavy.quotas.workerRequestsPerDay.state, 'WITHIN_PLANNING_BUDGET');
  assert.equal(calculateCapacity(1000, 'typical', { years: 1 }).quotas.d1BytesPerDatabase.used, 353_894_400);
  assert.equal(calculateCapacity(1000, 'typical', { years: 2 }).quotas.d1BytesPerDatabase.used, 530_841_600);
  assert.equal(calculateCapacity(500, 'typical', { years: 5 }).quotas.d1BytesPerDatabase.used, 530_841_600);
  assert.equal(calculateCapacity(1000, 'typical', { years: 2 }).quotas.d1BytesPerDatabase.state, 'EXCEEDS_FREE');
  assert.equal(calculateCapacity(500, 'typical', { years: 5 }).quotas.d1BytesPerDatabase.state, 'EXCEEDS_FREE');
  assert.equal(calculateCapacity(1000, 'typical', { years: 5 }).quotas.d1RowsWrittenPerDay.used, 55_000);
  assert.equal(calculateCapacity(1, 'light', { storageMultiplier: 1.000001 }).quotas.d1BytesPerDatabase.used, 131073);
  assert.equal(calculateCapacity(1, 'light', { storageMultiplier: 1 }).quotas.d1BytesPerDatabase.used, 131072);
  assert.ok(calculateCapacity(1000, 'typical').quotas.d1RowsWrittenPerDay.used >
    calculateCapacity(500, 'typical').quotas.d1RowsWrittenPerDay.used);
  assert.match(formatCapacityTable(), /1000 \| heavy/);
  assert.throws(() => calculateCapacity(-1), RangeError);
  assert.throws(() => calculateCapacity(100, 'unknown'), RangeError);
  assert.throws(() => calculateCapacity(100, 'light', { reserve: 1 }), RangeError);
  assert.throws(() => calculateCapacity(100, 'light', { years: 0 }), RangeError);
  assert.throws(() => calculateCapacity(100, 'light', { years: 31 }), RangeError);
  assert.throws(() => calculateCapacity(Number.MAX_SAFE_INTEGER, 'heavy'), RangeError);
});

void test('CF-00 isolates Kinde M2M erasure tokens from auth mail and identifies token ceiling', () => {
  const cases = [100, 500, 1000].map(users => estimateMonthlyAccountFlows(users));
  assert.deepEqual(cases.map(x => x.authEmails), [110, 550, 1100]);
  assert.deepEqual(cases.map(x => x.m2mTokens), [1, 5, 10]);
  assert.deepEqual(cases.map(x => x.m2mWithinFree), [true, true, true]);
  const retried = estimateMonthlyAccountFlows(1000, { providerAttemptsPerErasure: 5 });
  assert.equal(retried.m2mTokens, 50);
  assert.equal(retried.authEmails, 1100);
  assert.equal(estimateMonthlyAccountFlows(1000, { signupPercent: 0,
    resetPercent: 0, erasurePercent: 0 }).authEmails, 0);
  assert.equal(estimateMonthlyAccountFlows(100, { passwordlessEmailLoginsPerUser: 3 }).authEmails, 410);
  assert.equal(estimateMonthlyAccountFlows(10000, { providerAttemptsPerErasure: 30 }).m2mWithinFree, false);
  assert.throws(() => estimateMonthlyAccountFlows(-1), RangeError);
  assert.throws(() => estimateMonthlyAccountFlows(100, { resetPercent: 101 }), RangeError);
  assert.throws(() => estimateMonthlyAccountFlows(100, { providerAttemptsPerErasure: 0 }), RangeError);
});

void test('CF-00 shares daily Workers/D1 quotas with other apps, not database size or Kinde MAU', () => {
  const withOtherApps = calculateCapacity(1000, 'typical', {
    sharedAccountDailyUsage: { workerRequestsPerDay: 40_000, d1RowsWrittenPerDay: 26_000 },
  });
  assert.equal(withOtherApps.quotas.workerRequestsPerDay.used, 30_000);
  assert.equal(withOtherApps.quotas.workerRequestsPerDay.totalAccountUsed, 70_000);
  assert.equal(withOtherApps.quotas.d1RowsWrittenPerDay.used, 55_000);
  assert.equal(withOtherApps.quotas.d1RowsWrittenPerDay.sharedAccountUsed, 26_000);
  assert.equal(withOtherApps.quotas.d1RowsWrittenPerDay.totalAccountUsed, 81_000);
  assert.equal(withOtherApps.quotas.d1RowsWrittenPerDay.remainingBudget, -1_000);
  assert.equal(withOtherApps.quotas.d1RowsWrittenPerDay.state, 'BUFFER_EXCEEDED');
  assert.equal(withOtherApps.quotas.d1BytesPerDatabase.totalAccountUsed, 353_894_400);
  assert.equal(withOtherApps.quotas.d1BytesPerDatabase.sharedAccountUsed, 0);
  assert.equal(withOtherApps.quotas.kindeMonthlyActiveUsers.totalAccountUsed, 1_000);
  const hardLimit = calculateCapacity(1000, 'typical', {
    sharedAccountDailyUsage: { d1RowsWrittenPerDay: 46_000 },
  });
  assert.equal(hardLimit.quotas.d1RowsWrittenPerDay.state, 'EXCEEDS_FREE');
  assert.equal(hardLimit.quotas.d1RowsWrittenPerDay.remainingLimit, -1_000);
  assert.equal(calculateCapacity(0, 'light', {
    sharedAccountDailyUsage: { workerRequestsPerDay: 100_001 },
  }).quotas.workerRequestsPerDay.state, 'EXCEEDS_FREE');
  assert.throws(() => calculateCapacity(100, 'typical', { sharedAccountDailyUsage: null }), RangeError);
  assert.throws(() => calculateCapacity(100, 'typical', { sharedAccountDailyUsage: [] }), RangeError);
  assert.throws(() => calculateCapacity(100, 'typical', {
    sharedAccountDailyUsage: { d1BytesPerDatabase: 1 },
  }), RangeError);
  assert.throws(() => calculateCapacity(100, 'typical', {
    sharedAccountDailyUsage: { d1RowsWrittenPerDay: -1 },
  }), RangeError);
  assert.throws(() => calculateCapacity(100, 'typical', {
    sharedAccountDailyUsage: { d1RowsReadPerDay: 1.5 },
  }), RangeError);
  assert.throws(() => calculateCapacity(1, 'light', {
    sharedAccountDailyUsage: { workerRequestsPerDay: Number.MAX_SAFE_INTEGER },
  }), RangeError);
});

void test('CF-00 multi-year monthly shard scans account for 8-document pages and up to 5 devices', () => {
  const normal = estimateFullScanSensitivity(1000);
  assert.deepEqual([normal.documentsPerOwner, normal.pagesPerFullScan,
    normal.ownersScanningPerDay, normal.pageRequestsPerDay,
    normal.pageSqlStatementsPerDay], [25, 4, 200, 800, 1600]);
  const fiveYears = estimateFullScanSensitivity(1000, { years: 5 });
  assert.deepEqual([fiveYears.documentsPerOwner, fiveYears.pagesPerFullScan,
    fiveYears.pageRequestsPerDay, fiveYears.pageSqlStatementsPerDay], [121, 16, 3200, 6400]);
  assert.equal(estimateFullScanSensitivity(1000,
    { years: 5, activeDevicesPerUser: 5 }).pageRequestsPerDay, 16000);
  assert.equal(estimateFullScanSensitivity(100, { dailyScanPercent: 0 }).pageRequestsPerDay, 0);
  assert.throws(() => estimateFullScanSensitivity(100, { activeDevicesPerUser: 6 }), RangeError);
  assert.throws(() => estimateFullScanSensitivity(100, { dailyScanPercent: 101 }), RangeError);
  assert.throws(() => estimateFullScanSensitivity(Number.MAX_SAFE_INTEGER,
    { years: 30, activeDevicesPerUser: 5 }), RangeError);
});

void test('CF-00 production SQL query plans use owner-scoped indexes under the complete D1 schema', async () => {
  // Capture real production SQL with a no-op transport; only EXPLAIN is run
  // on a fresh in-memory SQLite DB with all current migrations. It is not
  // an estimate of rows_read, D1 latency, or Cloudflare CPU.
  const queries = [];
  const capture = {
    withSession() { return this; },
    prepare(sql) {
      return { bind(...args) {
        queries.push({ sql, args });
        return { first: async () => null };
      } };
    },
    async batch(statements) { return statements.map(() => ({ results: [] })); },
  };
  const uid = 'cf00-synthetic-owner', session = 'a'.repeat(64);
  await readDocumentPage(capture, uid, 1, 1, null, null, session);
  await readDocumentPage(capture, uid, 1, 1, 'history_months/2026-01', 0, session);
  await readReplicaControl(capture, uid, 1, 1, session);
  await readProductionReceipt(capture, uid, 1, 1, 'cf00batch000000001', session);
  await readReplicaMutationReceipt(capture, uid, 1, 1, 'cf00mutation000000001', session);
  await assert.rejects(readPublicCheckpointClock(capture, uid, 1, session), /invalid-cloud-clock/);
  const sqlite = new DatabaseSync(':memory:');
  try {
    applyCurrentD1Schema(sqlite);
    const planFor = sqlFragment => {
      const row = queries.find(q => q.sql.includes(sqlFragment));
      assert.ok(row, 'missing production query ' + sqlFragment);
      return sqlite.prepare('EXPLAIN QUERY PLAN ' + row.sql).all(...row.args)
        .map(part => part.detail).join('; ');
    };
    for (const [fragment, table] of [
      ['FROM sync_documents WHERE uid = ? ORDER BY path LIMIT 9', 'sync_documents'],
      ['FROM sync_documents WHERE uid = ? AND path > ? ORDER BY path LIMIT 9', 'sync_documents'],
      ['FROM sync_replicas WHERE uid = ? ORDER BY slot LIMIT 17', 'sync_replicas'],
      ['FROM sync_receipts r', 'sync_receipts'],
      ['FROM sync_replica_mutations e', 'sync_replica_mutations'],
    ]) {
      const plan = planFor(fragment);
      assert.match(plan, new RegExp('SEARCH (?:\\w+ )?(?:' + table + '|[a-z]) USING (?:COVERING )?INDEX', 'i'),
        fragment + ': ' + plan);
    }
    const clock = planFor("json_each(d.envelope_json, '$._sync.clock')");
    assert.match(clock, /VIRTUAL TABLE/i);
    assert.match(clock, /SEARCH d USING (?:COVERING )?INDEX/i);
  } finally { sqlite.close(); }
});
