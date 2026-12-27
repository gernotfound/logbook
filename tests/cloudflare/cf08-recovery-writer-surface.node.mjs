import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  inspectReviewedD1SourceChanges, inspectReviewedWriterSources,
  staticD1CallCounts, staticWriterTargets, verifyCurrentRecoveryWriterSurface,
} from '../../scripts/check-cloudflare-recovery-writer-surface.mjs';

void test('D1 writer inventory covers candidate code without certifying runtime authorization', () => {
  const result = verifyCurrentRecoveryWriterSurface();
  assert.equal(result.outcome, 'static-writer-surface-matches-reviewed-candidate-only');
  assert.equal(result.operationalReadiness, 'not-attested');
  assert.ok(result.modules >= result.writerModules);
  assert.ok(result.writerModules >= 20);
});

void test('D1 writer inventory rejects unknown writer files and newly introduced table targets', () => {
  const extra = inspectReviewedWriterSources({
    'api/new-backup-writer.mjs': "await env.DB.prepare('INSERT INTO auth_sessions VALUES (?)').run();",
  });
  assert.ok(extra.includes('unreviewed-writer:api/new-backup-writer.mjs'));
  const addedTable = inspectReviewedWriterSources({
    'auth/session-issuer.mjs': "INSERT INTO auth_sessions; UPDATE unforeseen_session_log SET x=1",
  });
  assert.ok(addedTable.includes('writer-targets-changed:auth/session-issuer.mjs'));
  const removed = inspectReviewedWriterSources({
    'auth/session-issuer.mjs': "SELECT uid FROM auth_principals",
  });
  assert.ok(removed.includes('writer-targets-changed:auth/session-issuer.mjs'));
  const dynamic = inspectReviewedWriterSources({
    'jobs/kinde-account-erasure-app-step.mjs': 'DELETE FROM ' + '$' + '{name}',
  });
  assert.ok(dynamic.includes('dynamic-writer-contract-changed:jobs/kinde-account-erasure-app-step.mjs'));
});

void test('D1 writer inventory catches unreviewed dynamic SQL and does not confuse ON CONFLICT with a table', () => {
  assert.deepEqual(staticWriterTargets(
    'INSERT INTO auth_sessions (token_hash) VALUES (?) ON CONFLICT DO UPDATE SET value=1',
  ), ['auth_sessions']);
  assert.deepEqual(staticWriterTargets('DELETE FROM ' + '$' + '{unsafeDynamicTable}'),
    ['$' + '{unsafeDynamicTable}']);
  const changed = inspectReviewedWriterSources({
    'api/cloud-key-store.mjs': 'INSERT INTO cloud_account_keys; DELETE FROM ' + '$' + '{unsafeDynamicTable}',
  });
  assert.ok(changed.includes('writer-targets-changed:api/cloud-key-store.mjs'));
  // The retired prototype folder no longer has an exemption.
  assert.deepEqual(inspectReviewedWriterSources({
    'cf00/contract.mjs': "INSERT INTO cf00_control VALUES('synthetic')",
  }).filter(item => item === 'unexpected-worker-source-scope'), ['unexpected-worker-source-scope']);
});

void test('D1 dynamic SQL built from pieces still requires an explicit D1 callsite review', () => {
  const hiddenSql = [
    "const query = 'INS' + 'ERT INTO audit_history VALUES (?)';",
    'await env.DB.prepare(query).bind(1).run();',
  ].join('\\n');
  assert.deepEqual(staticWriterTargets(hiddenSql), []);
  assert.deepEqual(staticD1CallCounts(hiddenSql), [1, 0, 0, 0]);
  const unknown = inspectReviewedWriterSources({ 'api/new-hidden-writer.mjs': hiddenSql });
  assert.ok(unknown.includes('unreviewed-d1-callsite:api/new-hidden-writer.mjs'));

  const existing = inspectReviewedWriterSources({
    'auth/session-issuer.mjs': "INSERT INTO auth_sessions; await db.prepare('INSERT INTO auth_sessions').run();"
      + " const sql = 'INS' + 'ERT INTO audit_history'; await db.prepare(sql).run();",
  });
  assert.ok(!existing.includes('writer-targets-changed:auth/session-issuer.mjs'));
  assert.ok(existing.includes('d1-callsite-count-changed:auth/session-issuer.mjs'));

  const reviewRead = inspectReviewedWriterSources({
    'recovery/runtime-sync-fence.mjs': "await db.prepare('SELECT uid FROM auth_principals').all();",
  });
  assert.ok(reviewRead.includes('d1-callsite-count-changed:recovery/runtime-sync-fence.mjs'));
  const noSql = inspectReviewedWriterSources({
    'api/new-helper.mjs': 'export const noop = () => true;',
  });
  assert.ok(!noSql.some(item => item === 'unreviewed-d1-callsite:api/new-helper.mjs'));
});

void test('D1 catches computed D1 methods in new modules with generated SQL', () => {
  const constructed = [
    "const query = 'INS' + 'ERT INTO audit_history VALUES (?)';",
    "await env.DB['prepare'](query).bind(1).run();",
  ].join('\n');
  assert.deepEqual(staticWriterTargets(constructed), []);
  assert.deepEqual(staticD1CallCounts(constructed), [1, 0, 0, 0]);
  assert.ok(inspectReviewedWriterSources({ 'api/computed-writer.mjs': constructed })
    .includes('unreviewed-d1-callsite:api/computed-writer.mjs'));

  const other = 'await db?.["exec"]("SELECT 1"); await db[\'batch\']([]);'
    + ' await db["withSession"]("primary");';
  assert.deepEqual(staticD1CallCounts(other), [0, 1, 1, 1]);
  assert.deepEqual(staticD1CallCounts('await db.prepare("SELECT 1");'), [1, 0, 0, 0]);
});

void test('D1 rejects SQL rewrites with the same writer tables and D1 callsite counts', () => {
  const source = readFileSync(new URL('../../cloudflare/auth/session-issuer.mjs', import.meta.url), 'utf8');
  const altered = source.replace('AND p.verified_at_ms > 0', 'AND p.verified_at_ms >= 0');
  assert.notEqual(altered, source);
  assert.deepEqual(staticD1CallCounts(altered), staticD1CallCounts(source));
  assert.deepEqual(staticWriterTargets(altered), staticWriterTargets(source));
  assert.deepEqual(inspectReviewedD1SourceChanges({ 'auth/session-issuer.mjs': source }), []);
  assert.deepEqual(inspectReviewedD1SourceChanges({ 'auth/session-issuer.mjs': altered }), [
    'reviewed-d1-source-changed:auth/session-issuer.mjs',
  ]);
});
