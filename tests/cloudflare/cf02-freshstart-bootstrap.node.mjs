import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  TARGETS, verifyFreshstartConfig, verifyFreshstartInventory,
  verifyPinnedMigrationSource,
} from '../../scripts/verify-cloudflare-freshstart-d1.mjs';

const config = JSON.parse(readFileSync(
  new URL('../../cloudflare/api/wrangler.freshstart.jsonc', import.meta.url), 'utf8'));

function snapshot(target, phase = 'after') {
  const migrations = verifyPinnedMigrationSource(target);
  return {
    migrations,
    inventory: {
      target, phase,
      metadata: { uuid: target.id, name: target.name,
        jurisdiction: 'eu', read_replication: { mode: 'disabled' } },
      bookmark: 'verified-non-empty-pitr-bookmark',
      objects: [{ name: '_cf_KV', type: 'table' },
        ...target.tables.map(name => ({ name, type: 'table' })),
        ...target.guards.map(name => ({ name, type: 'trigger' }))],
      ledger: migrations.map((name, i) => ({ id: i + 1, name })),
      counts: Object.fromEntries(target.tables.filter(name => name !== 'd1_migrations')
        .map(name => [name, target.singleton.includes(name) ? 1 : 0])),
      control: target === TARGETS.recovery
        ? [{ mode: 'sealed', generation: 1 }] : undefined,
    },
  };
}

await test('fresh-start migration config is non-public, exact and independent of live D1', () => {
  verifyFreshstartConfig(config);
  assert.notEqual(config.d1_databases[0].database_id,
    '9aa51833-8adc-495f-bdfc-93b5542e8023');
  assert.notEqual(config.d1_databases[1].database_id,
    '19dad53f-0dda-4503-b161-758ac8cb7b21');
  assert.throws(() => verifyFreshstartConfig({ ...config, services: [{ binding: 'API', service: 'live' }] }));
  assert.throws(() => verifyFreshstartConfig({ ...config, d1_databases: [
    { ...config.d1_databases[0], database_id: 'wrong' }, config.d1_databases[1],
  ] }));
});

await test('all 25 migrations are pinned to the reviewed SQL bytes', () => {
  assert.equal(verifyPinnedMigrationSource(TARGETS.app).length, 20);
  assert.equal(verifyPinnedMigrationSource(TARGETS.recovery).length, 5);
  assert.throws(() => verifyPinnedMigrationSource({ ...TARGETS.app, hash: 'wrong' }),
    /unreviewed D1 migration source/);
});

await test('sync state is per-owner and remains empty before enrollment', () => {
  const sql = readFileSync(new URL('../../cloudflare/api/migrations/0001_encrypted_replica.sql',
    import.meta.url), 'utf8');
  assert.match(sql, /CREATE TABLE sync_state\s*\(\s*uid TEXT PRIMARY KEY REFERENCES sync_subjects/);
  assert.equal(TARGETS.app.singleton.includes('sync_state'), false);
  const { inventory, migrations } = snapshot(TARGETS.app);
  assert.equal(inventory.counts.sync_state, 0);
  assert.throws(() => verifyFreshstartInventory({ ...inventory, counts: {
    ...inventory.counts, sync_state: 1,
  } }, migrations), /contains data/);
});

for (const target of [TARGETS.app, TARGETS.recovery]) {
  await test(`uninitialized ${target.name} permits bootstrap without a migration ledger`, () => {
    const { inventory, migrations } = snapshot(target, 'before');
    inventory.objects = [{ name: '_cf_KV', type: 'table' }];
    inventory.ledger = undefined;
    inventory.counts = undefined;
    inventory.control = undefined;
    assert.deepEqual(verifyFreshstartInventory(inventory, migrations),
      { state: 'empty', tables: 0 });
    assert.throws(() => verifyFreshstartInventory({ ...inventory,
      metadata: { ...inventory.metadata, jurisdiction: 'us' } }, migrations));
    assert.throws(() => verifyFreshstartInventory({ ...inventory, bookmark: null }, migrations));
  });

  await test(`completed ${target.name} can be safely verified and retried`, () => {
    const { inventory, migrations } = snapshot(target);
    assert.deepEqual(verifyFreshstartInventory(inventory, migrations),
      { state: 'migrated-empty', tables: target.tables.length });
    assert.throws(() => verifyFreshstartInventory({ ...inventory, ledger: migrations.slice(0, -1)
      .map((name, i) => ({ id: i + 1, name })) }, migrations));
    assert.throws(() => verifyFreshstartInventory({ ...inventory, objects: [
      ...inventory.objects, { name: 'unknown_table', type: 'table' },
    ] }, migrations));
    assert.throws(() => verifyFreshstartInventory({ ...inventory,
      objects: inventory.objects.filter(row => row.name !== target.guards[0]),
    }, migrations), /missing critical D1 trigger/);
    const normalTable = target.tables.find(name => !target.singleton.includes(name)
      && name !== 'd1_migrations');
    assert.throws(() => verifyFreshstartInventory({ ...inventory, counts: {
      ...inventory.counts, [normalTable]: 1,
    } }, migrations), /contains data/);
  });
}

await test('recovery cannot be opened or have its generation reset during bootstrap', () => {
  const { inventory, migrations } = snapshot(TARGETS.recovery);
  assert.throws(() => verifyFreshstartInventory({ ...inventory,
    control: [{ mode: 'open', generation: 1 }] }, migrations), /sealed/);
  assert.throws(() => verifyFreshstartInventory({ ...inventory,
    control: [{ mode: 'sealed', generation: 2 }] }, migrations), /sealed/);
  assert.throws(() => verifyFreshstartInventory({ ...inventory, counts: {
    ...inventory.counts, recovery_owner_fences: 1,
  } }, migrations), /contains data/);
});
