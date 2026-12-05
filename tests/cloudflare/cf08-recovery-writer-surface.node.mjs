import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  inspectReviewedWriterSources, staticWriterTargets, verifyCurrentRecoveryWriterSurface,
} from '../../scripts/check-cloudflare-recovery-writer-surface.mjs';

void test('REST-1 writer inventory covers current candidate code without blessing Production quiescence', () => {
  const result = verifyCurrentRecoveryWriterSurface();
  assert.equal(result.outcome, 'static-writer-surface-matches-reviewed-candidate-only');
  assert.equal(result.operationalReadiness, 'not-attested');
  assert.ok(result.modules >= result.writerModules);
  assert.ok(result.writerModules >= 20);
});

void test('REST-1 writer inventory rejects unknown writer files and newly introduced table targets', () => {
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

void test('REST-1 writer inventory catches unreviewed dynamic SQL and does not confuse ON CONFLICT with a table', () => {
  assert.deepEqual(staticWriterTargets(
    'INSERT INTO auth_sessions (token_hash) VALUES (?) ON CONFLICT DO UPDATE SET value=1',
  ), ['auth_sessions']);
  assert.deepEqual(staticWriterTargets('DELETE FROM ' + '$' + '{unsafeDynamicTable}'),
    ['$' + '{unsafeDynamicTable}']);
  const changed = inspectReviewedWriterSources({
    'api/cloud-key-store.mjs': 'INSERT INTO cloud_account_keys; DELETE FROM ' + '$' + '{unsafeDynamicTable}',
  });
  assert.ok(changed.includes('writer-targets-changed:api/cloud-key-store.mjs'));
  const probe = inspectReviewedWriterSources({
    'cf00/contract.mjs': "INSERT INTO cf00_control VALUES('synthetic')",
  });
  assert.ok(!probe.some(item => item === 'unreviewed-writer:cf00/contract.mjs'));
});
