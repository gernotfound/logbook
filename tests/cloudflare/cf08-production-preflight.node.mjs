import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { applyCurrentD1RecoverySchema, applyCurrentD1Schema } from './current-d1-schema.mjs';
import {
  verifySealedProductionRecoveryInventory, inspectSealedProductionRecovery,
} from '../../scripts/verify-cloudflare-production-recovery-preflight.mjs';

function fixture() {
  const app = new DatabaseSync(':memory:');
  const recovery = new DatabaseSync(':memory:');
  try {
    applyCurrentD1Schema(app);
    applyCurrentD1RecoverySchema(recovery);
    const config = JSON.parse(readFileSync(new URL(
      '../../cloudflare/api/wrangler.isolated.jsonc', import.meta.url), 'utf8'));
    const [mainDb, recoveryDb] = config.d1_databases;
    const metadata = binding => ({
      uuid: binding.database_id, name: binding.database_name,
      jurisdiction: 'eu', read_replication: { mode: 'disabled' },
    });
    const migrations = dir => readdirSync(new URL(dir, import.meta.url))
      .filter(name => name.endsWith('.sql')).sort()
      .map((name, i) => ({ id: i + 1, name }));
    const sql = 'SELECT singleton,mode,generation, '
      + '(SELECT COUNT(*) FROM recovery_owner_fences) AS owners, '
      + '(SELECT COUNT(*) FROM recovery_erasure_cutoffs) AS cutoffs, '
      + '(SELECT COUNT(*) FROM recovery_account_erasure_denials) AS denials, '
      + '(SELECT COUNT(*) FROM recovery_erasure_cutoffs WHERE finalized=0) AS pendingCutoffs '
      + 'FROM recovery_control';
    const schema = db => db.prepare(
      'SELECT type, name, tbl_name AS tableName, sql FROM sqlite_master ORDER BY type, name',
    ).all().filter(row => !row.name.startsWith('sqlite_'));
    const control = recovery.prepare(sql).all();
    const evidence = {
      appMetadata: metadata(mainDb), recoveryMetadata: metadata(recoveryDb),
      appBookmark: 'synthetic-app', recoveryBookmark: 'synthetic-recovery',
      appLedger: migrations('../../cloudflare/api/migrations/'),
      recoveryLedger: migrations('../../cloudflare/recovery/migrations/'),
      controlBefore: control,
      appSchema: schema(app), recoverySchema: schema(recovery),
      appStats: [{ wrappedKeys: 0, issuances: 0, principals: 1,
        syncDocuments: 0, syncReceipts: 0, syncStateRevisions: 0 }],
      appStatsAfter: [{ wrappedKeys: 0, issuances: 0, principals: 1,
        syncDocuments: 0, syncReceipts: 0, syncStateRevisions: 0 }],
      controlAfter: structuredClone(control),
    };
    return { evidence, mainDb, recoveryDb };
  } finally { app.close(); recovery.close(); }
}

void test('sealed Production inventory attests schema while operational readiness remains open', () => {
  const { evidence } = fixture();
  const result = verifySealedProductionRecoveryInventory(evidence);
  assert.equal(result.result, 'consistent-sealed-inventory-only');
  assert.equal(result.operationalReadiness, 'not-attested');
  assert.deepEqual(result.counts, { wrappedKeys: 0, issuances: 0, principals: 1,
    syncDocuments: 0, syncReceipts: 0, syncStateRevisions: 0 });
  assert.ok(result.limitations.includes('KEK-cold-restore'));
  assert.ok(result.limitations.includes('external-generation-pin'));
});

void test('sealed Production inventory rejects substitution, drift, opening and concurrent changes', () => {
  const { evidence } = fixture();
  const cases = [
    { appMetadata: { ...evidence.appMetadata, uuid: evidence.recoveryMetadata.uuid } },
    { recoveryMetadata: { ...evidence.recoveryMetadata, jurisdiction: 'us' } },
    { recoveryMetadata: { ...evidence.recoveryMetadata, read_replication: { mode: 'auto' } } },
    { appBookmark: '' },
    { recoveryBookmark: null },
    { appLedger: evidence.appLedger.slice(1) },
    { recoveryLedger: evidence.recoveryLedger.map((x, i) => i === 4 ? { ...x, name: 'untrusted.sql' } : x) },
    { controlBefore: [{ ...evidence.controlBefore[0], mode: 'open' }] },
    { controlBefore: [{ ...evidence.controlBefore[0], generation: 2 }] },
    { controlBefore: [{ ...evidence.controlBefore[0], owners: 1 }] },
    { controlBefore: [{ ...evidence.controlBefore[0], denials: 1 }] },
    { controlBefore: [{ ...evidence.controlBefore[0], pendingCutoffs: 1 }] },
    { controlAfter: [{ ...evidence.controlBefore[0], cutoffs: 1 }] },
    { appSchema: evidence.appSchema.slice(1) },
    { appSchema: evidence.appSchema.map(x =>
      x.name === 'kinde_guest_registration_bindings' ? { ...x, sql: x.sql + ' ' } : x) },
    { recoverySchema: evidence.recoverySchema.filter(x => x.name !== 'recovery_owner_no_replace') },
    { recoverySchema: [...evidence.recoverySchema, {
      name: 'sqliteXshadow', type: 'table', tableName: 'sqliteXshadow',
      sql: 'CREATE TABLE sqliteXshadow (id INTEGER PRIMARY KEY)',
    }] },
    { recoverySchema: evidence.recoverySchema.map(x =>
      x.name === 'recovery_control_monotone'
        ? { ...x, sql: x.sql.replace('NEW.generation <= OLD.generation', 'NEW.generation < OLD.generation') } : x) },
    // The operator must detect drift even when the previous guard text survives.
    { recoverySchema: evidence.recoverySchema.map(x =>
      x.name === 'recovery_account_erasure_block_fitness'
        ? { ...x, sql: x.sql.replace('BEGIN', 'WHEN 1\nBEGIN') } : x) },
    { appStats: [{ ...evidence.appStats[0], issuances: -1 }] },
    { appStatsAfter: [{ ...evidence.appStatsAfter[0], syncDocuments: 1 }] },
    { appStatsAfter: [{ ...evidence.appStatsAfter[0], syncReceipts: 1 }] },
    { appStatsAfter: [{ ...evidence.appStatsAfter[0], syncStateRevisions: 1 }] },
    { appStatsAfter: [{ ...evidence.appStatsAfter[0], syncStateRevisions: -1 }] },
    { appStatsAfter: [{ ...evidence.appStatsAfter[0], syncStateRevisions: '0' }] },
    { appStatsAfter: undefined },
  ];
  for (const change of cases) assert.throws(
    () => verifySealedProductionRecoveryInventory({ ...evidence, ...change }),
    undefined, 'must block: ' + Object.keys(change).join(','),
  );
});

void test('operator Production inspector submits only read-only SELECT queries and never grants rollout', async () => {
  const { evidence, mainDb, recoveryDb } = fixture();
  const seen = [];
  let controls = 0;
  let appStatsReads = 0;
  let injectAppWrite = false;
  let committedDuringSchemaScan = false;
  const request = async (url, options) => {
    const path = new URL(url).pathname;
    assert.ok(path.includes(mainDb.database_id) || path.includes(recoveryDb.database_id),
      'operator must only request the two pinned Production D1 identifiers');
    const app = path.includes(mainDb.database_id);
    const base = app ? evidence.appMetadata : evidence.recoveryMetadata;
    let payload;
    if (path.endsWith('/time_travel/bookmark')) {
      assert.equal(options.method, 'GET');
      payload = { success: true, result: { bookmark: app ? evidence.appBookmark : evidence.recoveryBookmark } };
    } else if (path.endsWith('/query')) {
      assert.equal(options.method, 'POST');
      const sql = JSON.parse(options.body).sql;
      assert.match(sql, /^SELECT\b/);
      assert.doesNotMatch(sql, /;|--|\/\*/);
      seen.push(sql);
      let result;
      if (sql.includes('sqlite_schema')) {
        // A concurrent application commit occurs after the first witness,
        // during the DDL inventory, with the same number of rows.
        if (app && injectAppWrite) committedDuringSchemaScan = true;
        result = app ? evidence.appSchema : evidence.recoverySchema;
      }
      else if (sql.includes('d1_migrations')) result = app ? evidence.appLedger : evidence.recoveryLedger;
      else if (sql.includes('cloud_account_keys')) {
        appStatsReads++;
        if (appStatsReads === 1) {
          // Execute the actual preflight SELECT against the current migrations,
          // rather than relying solely on a hand-written mock result.
          const sqlite = new DatabaseSync(':memory:');
          try {
            applyCurrentD1Schema(sqlite);
            const observed = sqlite.prepare(sql).get();
            assert.deepEqual(Object.keys(observed).sort(),
              Object.keys(evidence.appStats[0]).sort());
            for (const value of Object.values(observed)) {
              assert.ok(Number.isSafeInteger(value) && value >= 0);
            }
          } finally { sqlite.close(); }
        }
        // The second read must detect the simulated revision advance.
        result = committedDuringSchemaScan
          ? [{ ...evidence.appStats[0], syncStateRevisions: 1 }]
          : evidence.appStats;
      }
      else { result = controls++ === 0 ? evidence.controlBefore : evidence.controlAfter; }
      payload = { success: true, result: [{ success: true, results: result }] };
    } else {
      assert.equal(options.method, 'GET');
      payload = { success: true, result: base };
    }
    return new Response(JSON.stringify(payload), { status: 200 });
  };
  const args = { account: 'a'.repeat(32), token: 'synthetic-token', request };
  const status = await inspectSealedProductionRecovery(args);
  assert.equal(status.operationalReadiness, 'not-attested');
  assert.equal(controls, 2, 'bracket application reads with both Recovery observations');
  assert.equal(appStatsReads, 2, 'inspect application writes twice inside Recovery brackets');
  assert.equal(seen.length, 8);
  const witnessIndexes = seen.flatMap((sql, index) =>
    sql.includes('cloud_account_keys') ? [index] : []);
  assert.equal(witnessIndexes.length, 2);
  for (const index of seen.flatMap((sql, pos) =>
    sql.includes('d1_migrations') || sql.includes('sqlite_schema') ? [pos] : [])) {
    assert.ok(witnessIndexes[0] < index && index < witnessIndexes[1],
      'both schema and ledger must be bracketed by application witnesses');
  }
  injectAppWrite = true;
  await assert.rejects(inspectSealedProductionRecovery(args),
    /Application D1 counts\/revisions changed during bounded readback/,
    'an in-flight application revision with unchanged counts must stop attestation');
  await assert.rejects(inspectSealedProductionRecovery({ ...args, request: async () =>
    new Response('denied', { status: 403 }) }), /HTTP 403/);
});
