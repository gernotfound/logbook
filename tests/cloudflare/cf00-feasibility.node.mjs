// The CF-00 prototype is gone; this check of the real D1 schema remains. The
// file name is a mandatory verification leaf, which the quality gate protects.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applyCurrentD1Schema } from './current-d1-schema.mjs';
import { readDocumentPage, readReplicaControl, readReceiptState } from './retired-document-store.mjs';
import { readReplicaMutationReceipt, readPublicCheckpointClock } from './retired-replica-maintenance.mjs';

void test('production SQL query plans use owner-scoped indexes under the complete D1 schema', async () => {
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
  const uid = 'synthetic-owner', session = 'a'.repeat(64);
  await readDocumentPage(capture, uid, 1, 1, null, null, session);
  await readDocumentPage(capture, uid, 1, 1, 'history_months/2026-01', 0, session);
  await readReplicaControl(capture, uid, 1, 1, session);
  await readReceiptState(capture, uid, 1, 1, 'batch000000000001', session);
  await readReplicaMutationReceipt(capture, uid, 1, 1, 'mutation000000000001', session);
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
      ['FROM sync_replica_mutations e', 'sync_replica_mutations'],
    ]) {
      const plan = planFor(fragment);
      assert.match(plan, new RegExp('SEARCH (?:\\w+ )?(?:' + table + '|[a-z]) USING (?:COVERING )?INDEX', 'i'),
        fragment + ': ' + plan);
    }
    const receipt = planFor('LEFT JOIN sync_receipts r');
    assert.match(receipt, /SEARCH r USING (?:COVERING )?INDEX/i);
    assert.doesNotMatch(receipt, /SCAN r(?:\s|$)/i);
    const clock = planFor("json_each(d.envelope_json, '$._sync.clock')");
    assert.match(clock, /VIRTUAL TABLE/i);
    assert.match(clock, /SEARCH d USING (?:COVERING )?INDEX/i);
  } finally { sqlite.close(); }
});
