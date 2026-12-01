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
    const control = recovery.prepare(sql).all();
    const evidence = {
      appMetadata: metadata(mainDb), recoveryMetadata: metadata(recoveryDb),
      appBookmark: 'synthetic-app', recoveryBookmark: 'synthetic-recovery',
      appLedger: migrations('../../cloudflare/api/migrations/'),
      recoveryLedger: migrations('../../cloudflare/recovery/migrations/'),
      controlBefore: control,
      recoverySchema: recovery.prepare("SELECT name,type,sql FROM sqlite_master WHERE name LIKE 'recovery_%'").all(),
      appStats: [{ wrappedKeys: 0, issuances: 0, principals: 1 }],
      controlAfter: structuredClone(control),
    };
    return { evidence, mainDb, recoveryDb };
  } finally { app.close(); recovery.close(); }
}

void test('sealed Production inventory proves schema only, never key custody or permission to unseal', () => {
  const { evidence } = fixture();
  const result = verifySealedProductionRecoveryInventory(evidence);
  assert.equal(result.result, 'consistent-sealed-inventory-only');
  assert.equal(result.operationalReadiness, 'not-attested');
  assert.deepEqual(result.counts, { wrappedKeys: 0, issuances: 0, principals: 1 });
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
    { recoverySchema: evidence.recoverySchema.filter(x => x.name !== 'recovery_owner_no_replace') },
    { recoverySchema: [...evidence.recoverySchema, {
      name: 'recovery_unapproved', type: 'trigger', sql: 'CREATE TRIGGER ...',
    }] },
    { recoverySchema: evidence.recoverySchema.map(x =>
      x.name === 'recovery_control_monotone' ? { ...x, sql: 'CREATE TRIGGER NO GUARD' } : x) },
    { recoverySchema: evidence.recoverySchema.map(x =>
      x.name === 'recovery_account_erasure_deny_insert' ? { ...x, sql: 'CREATE TRIGGER NO GUARD' } : x) },
    { recoverySchema: evidence.recoverySchema.map(x =>
      x.name === 'recovery_control_no_replace'
        ? { ...x, sql: 'CREATE TRIGGER recovery_control_no_replace BEFORE INSERT ON recovery_control BEGIN SELECT 1; END' } : x) },
    { recoverySchema: evidence.recoverySchema.map(x =>
      x.name === 'recovery_account_erasure_block_fitness'
        ? { ...x, sql: 'CREATE TRIGGER recovery_account_erasure_block_fitness AFTER INSERT ON recovery_account_erasure_denials BEGIN SELECT 1; END' } : x) },
    { recoverySchema: evidence.recoverySchema.map(x =>
      x.name === 'recovery_erasure_cutoff_close_with_terminal_floor'
        ? { ...x, sql: 'CREATE TRIGGER recovery_erasure_cutoff_close_with_terminal_floor AFTER UPDATE ON recovery_owner_fences BEGIN SELECT 1; END' } : x) },
    { appStats: [{ ...evidence.appStats[0], issuances: -1 }] },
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
      if (sql.includes('sqlite_master')) result = evidence.recoverySchema;
      else if (sql.includes('d1_migrations')) result = app ? evidence.appLedger : evidence.recoveryLedger;
      else if (sql.includes('cloud_account_keys')) result = evidence.appStats;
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
  assert.equal(seen.length, 6);
  await assert.rejects(inspectSealedProductionRecovery({ ...args, request: async () =>
    new Response('denied', { status: 403 }) }), /HTTP 403/);
});
