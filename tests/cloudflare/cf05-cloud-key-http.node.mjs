import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import api from '../../cloudflare/api/worker.mjs';
import gate from '../../cloudflare/auth/session-gate.mjs';
import { ORIGIN, SYNC, INSPECT, RIGHTS, createCloudKeyHttpFixture as fixture } from './cloud-key-http-fixture.mjs';

void test('recovery inspection releases only an existing ADK, with no issuance or D1 writes', async () => {
  const f = await fixture();
  try {
    await f.consent('owner-a');
    await f.consent('owner-b');
    const before = f.sqlite.prepare('SELECT * FROM cloud_account_keys').all();
    const noKey = await f.call('owner-a', INSPECT);
    assert.equal(noKey.response.status, 503);
    assert.deepEqual(noKey.body, { error: 'unavailable' });
    assert.deepEqual(f.sqlite.prepare('SELECT * FROM cloud_account_keys').all(), before);
    assert.equal(f.count('cloud_key_issuance', 'owner-a'), 0);
    assert.equal(f.count('cloud_key_issuance', 'owner-b'), 0);

    const issued = await f.call('owner-a', SYNC);
    assert.equal(issued.response.status, 200);
    const originalKey = f.sqlite.prepare('SELECT * FROM cloud_account_keys WHERE uid=?')
      .get('owner-a');
    const originalIssuance = f.sqlite.prepare('SELECT * FROM cloud_key_issuance').all();
    const observed = await f.call('owner-a', INSPECT);
    assert.equal(observed.response.status, 200);
    assert.equal(observed.body.purpose, 'recovery-inspect');
    assert.equal(observed.body.uid, 'owner-a');
    assert.equal(observed.body.key, issued.body.key);
    assert.equal(observed.response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(f.sqlite.prepare('SELECT * FROM cloud_account_keys WHERE uid=?')
      .get('owner-a'), originalKey);
    assert.deepEqual(f.sqlite.prepare('SELECT * FROM cloud_key_issuance').all(), originalIssuance);
    assert.equal((await f.call('owner-b', INSPECT)).response.status, 503);
    assert.equal(f.count('cloud_key_issuance', 'owner-b'), 0);

    await f.withdraw('owner-a');
    assert.equal((await f.call('owner-a', INSPECT)).response.status, 401);
    assert.equal((await f.call('owner-a', RIGHTS)).response.status, 200);
  } finally { f.close(); }
});

void test('top-level API: initial consent, authenticated key provision, repeat and isolated owner', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call('owner-a', SYNC)).response.status, 401);
    assert.equal(f.count('cloud_account_keys', 'owner-a'), 0);
    await f.consent('owner-a');
    await f.consent('owner-b');
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_writable_cloud_key').get().n, 0);
    const [first, raced] = await Promise.all([
      f.call('owner-a', SYNC), f.call('owner-a', SYNC),
    ]);
    assert.equal(first.response.status, 200);
    assert.equal(raced.response.status, 200);
    assert.equal(raced.body.key, first.body.key);
    assert.equal(first.response.headers.get('Cache-Control'), 'no-store');
    assert.equal(first.response.headers.get('Pragma'), 'no-cache');
    assert.equal(first.response.headers.get('Access-Control-Allow-Origin'), null);
    assert.deepEqual(Object.keys(first.body).sort(), ['consentRevision', 'fenceEpoch', 'format', 'key', 'purpose', 'uid', 'version']);
    assert.equal(first.body.format, 'thelogbook-account-data-key');
    assert.equal(first.body.version, 1);
    assert.equal(first.body.uid, 'owner-a');
    assert.equal(first.body.fenceEpoch, 1);
    assert.equal(first.body.consentRevision, 1);
    assert.equal(first.body.purpose, 'sync');
    assert.match(first.body.key, /^[A-Za-z0-9+/]{43}=$/);
    assert.equal(Buffer.from(first.body.key, 'base64').length, 32);
    const repeated = await f.call('owner-a', SYNC);
    assert.equal(repeated.response.status, 200);
    assert.equal(repeated.body.key, first.body.key);
    assert.equal(f.count('cloud_key_issuance', 'owner-a'), 1);
    assert.equal(f.count('cloud_account_keys', 'owner-a'), 1);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM sync_writable_cloud_key WHERE uid='owner-a'").get().n, 1);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM sync_writable_cloud_key WHERE uid='owner-b'").get().n, 0);
    const sealed = f.sqlite.prepare('SELECT ciphertext, iv, tag FROM cloud_account_keys WHERE uid=?')
      .get('owner-a');
    assert.notEqual(sealed.ciphertext, first.body.key);
    assert.equal(typeof sealed.iv, 'string');
    assert.equal(typeof sealed.tag, 'string');
    const other = await f.call('owner-b', SYNC);
    assert.equal(other.response.status, 200);
    assert.notEqual(other.body.key, first.body.key);
    assert.equal(f.count('cloud_key_issuance', 'owner-b'), 1);
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM sync_writable_cloud_key').get().n, 2);
    // Forged identity headers cannot redirect the trusted session owner.
    const forged = new Request(ORIGIN + SYNC, {
      method: 'POST',
      headers: { origin: ORIGIN, cookie: f.sessions.get('owner-a').cookies,
        'x-csrf-token': f.sessions.get('owner-a').csrf,
        'x-user-id': 'owner-b', 'authorization': 'Bearer synthetic' },
    });
    const forgedResponse = await api.fetch(forged, f.env);
    assert.equal(forgedResponse.status, 200);
    assert.equal((await forgedResponse.json()).key, first.body.key);
  } finally { f.close(); }
});

void test('a restored identical KEK reopens the persisted ADK after a lost or substituted Worker secret', async () => {
  const f = await fixture(['owner-a']);
  try {
    await f.consent('owner-a');
    const issued = await f.call('owner-a', SYNC);
    assert.equal(issued.response.status, 200);
    const originalKey = issued.body.key;
    const recoverableSecretCopy = f.env.CLOUD_ACCOUNT_KEK_V1;
    const initialRecord = f.sqlite.prepare('SELECT * FROM cloud_account_keys WHERE uid=?')
      .get('owner-a');
    const noSecret = { ...f.env };
    delete noSecret.CLOUD_ACCOUNT_KEK_V1;
    const substitutedSecret = {
      ...f.env, CLOUD_ACCOUNT_KEK_V1: Buffer.alloc(32, 19).toString('base64'),
    };

    // A process/deployment replacement receives fresh bindings and must use
    // the immutable SQL winner, never mint a replacement ADK on key failure.
    for (const env of [noSecret, substitutedSecret]) {
      const unavailable = await f.call('owner-a', SYNC, { env });
      assert.equal(unavailable.response.status, 503);
      assert.deepEqual(unavailable.body, { error: 'unavailable' });
      assert.deepEqual(f.sqlite.prepare('SELECT * FROM cloud_account_keys WHERE uid=?')
        .get('owner-a'), initialRecord);
      assert.equal(f.count('cloud_key_issuance', 'owner-a'), 1);
      assert.equal(f.count('cloud_account_keys', 'owner-a'), 1);
    }

    const restoredEnvironment = {
      ...f.env, CLOUD_ACCOUNT_KEK_V1: recoverableSecretCopy,
    };
    const recovered = await f.call('owner-a', SYNC, { env: restoredEnvironment });
    assert.equal(recovered.response.status, 200);
    assert.equal(recovered.body.key, originalKey);
    assert.deepEqual(f.sqlite.prepare('SELECT * FROM cloud_account_keys WHERE uid=?')
      .get('owner-a'), initialRecord);
    assert.equal(f.count('cloud_key_issuance', 'owner-a'), 1);

    await f.withdraw('owner-a');
    assert.equal((await f.call('owner-a', SYNC, { env: restoredEnvironment }))
      .response.status, 401);
    const rights = await f.call('owner-a', RIGHTS, { env: restoredEnvironment });
    assert.equal(rights.response.status, 200);
    assert.equal(rights.body.key, originalKey);
    assert.equal(rights.body.purpose, 'rights-export');
    assert.equal(f.count('cloud_account_keys', 'owner-a'), 1);
  } finally { f.close(); }
});

void test('cold D1 and independent registry restore recovers the same two ADKs with only the original synthetic KEK', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-cloud-kek-cold-'));
  const original = await fixture(['owner-a', 'owner-b']);
  let originalClosed = false;
  let copiedApplication;
  let copiedRegistry;
  try {
    for (const uid of ['owner-a', 'owner-b']) await original.consent(uid);
    const firstA = await original.call('owner-a', SYNC);
    const firstB = await original.call('owner-b', SYNC);
    assert.equal(firstA.response.status, 200);
    assert.equal(firstB.response.status, 200);
    assert.notEqual(firstA.body.key, firstB.body.key);
    const savedKek = original.env.CLOUD_ACCOUNT_KEK_V1;
    const initialRows = original.sqlite.prepare(
      'SELECT * FROM cloud_account_keys ORDER BY uid').all();
    const originalIssuance = original.sqlite.prepare(
      'SELECT * FROM cloud_key_issuance ORDER BY uid').all();
    assert.equal(initialRows.length, 2);
    assert.equal(originalIssuance.length, 2);

    const appFile = join(dir, 'application.sqlite');
    const registryFile = join(dir, 'independent-registry.sqlite');
    await backup(original.sqlite, appFile);
    await backup(original.registry, registryFile);
    original.close();
    originalClosed = true;

    // New D1 handles, AuthGate and recovery registry read independently
    // persisted SQLite copies. The source DB and Worker bindings are gone.
    copiedApplication = new DatabaseSync(appFile);
    copiedRegistry = new DatabaseSync(registryFile);
    const db = new original.db.constructor(copiedApplication);
    const recoveryDb = new original.recoveryDb.constructor(copiedRegistry);
    const restored = {
      ...original.env, DB: db, RECOVERY_DB: recoveryDb,
      AUTH_GATE: { fetch: request => gate.fetch(request, { ...original.gateEnv, DB: db }) },
    };
    const missing = { ...restored };
    delete missing.CLOUD_ACCOUNT_KEK_V1;
    const changed = { ...restored, CLOUD_ACCOUNT_KEK_V1: Buffer.alloc(32, 23).toString('base64') };
    const current = { ...restored, CLOUD_ACCOUNT_KEK_V1: savedKek };

    // Neither a missing nor a syntactically valid but wrong secret may
    // turn issued data into a new account key after a physical DB restart.
    for (const environment of [missing, changed]) {
      for (const uid of ['owner-a', 'owner-b']) {
        const denied = await original.call(uid, SYNC, { env: environment });
        assert.equal(denied.response.status, 503);
        assert.deepEqual(denied.body, { error: 'unavailable' });
      }
      assert.deepEqual(copiedApplication.prepare(
        'SELECT * FROM cloud_account_keys ORDER BY uid').all(), initialRows);
      assert.deepEqual(copiedApplication.prepare(
        'SELECT * FROM cloud_key_issuance ORDER BY uid').all(), originalIssuance);
    }

    const restoredA = await original.call('owner-a', SYNC, { env: current });
    const restoredB = await original.call('owner-b', SYNC, { env: current });
    assert.equal(restoredA.response.status, 200);
    assert.equal(restoredB.response.status, 200);
    assert.equal(restoredA.body.key, firstA.body.key);
    assert.equal(restoredB.body.key, firstB.body.key);
    assert.deepEqual(copiedApplication.prepare(
      'SELECT * FROM cloud_account_keys ORDER BY uid').all(), initialRows);
    assert.deepEqual(copiedApplication.prepare(
      'SELECT * FROM cloud_key_issuance ORDER BY uid').all(), originalIssuance);

    // Restored key custody does not override a later consent withdrawal.
    const withdrawal = await original.call('owner-a', '/v1/consent/withdraw', {
      env: current, body: { action: 'withdraw', expectedRevision: 1, confirmsErasure: true },
    });
    assert.equal(withdrawal.response.status, 200);
    assert.equal((await original.call('owner-a', SYNC, { env: current })).response.status, 401);
    const rights = await original.call('owner-a', RIGHTS, { env: current });
    assert.equal(rights.response.status, 200);
    assert.equal(rights.body.key, firstA.body.key);
    assert.equal(rights.body.purpose, 'rights-export');
    assert.equal((await original.call('owner-b', SYNC, { env: current })).body.key, firstB.body.key);
    assert.equal(copiedApplication.prepare(
      'SELECT COUNT(*) AS n FROM cloud_account_keys').get().n, 2);
  } finally {
    if (!originalClosed) original.close();
    copiedRegistry?.close();
    copiedApplication?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Independent byte-level oracle for the client cloud document envelope.
 * This intentionally does not reuse the app encoder: the test witnesses a
 * cold D1/KEK recovery at the actual Worker HTTP and SQLite boundaries.
 */
function syntheticSealedDocument(uid, path, key, replicaId, sentinel) {
  const writer = { slot: 's00', replicaId, generation: 1, seq: 1, consentRevision: 1 };
  const sync = { protocolVersion: 3, clock: { s00: 1 }, writer, fields: {} };
  const nonce = randomBytes(24);
  // Canonical AAD from the documented cloud-document v1 wire protocol:
  // sorted public metadata keys and writer fields, not application plaintext.
  const aad = new TextEncoder().encode(JSON.stringify([
    'thelogbook-cloud-document', 1, uid, path, 1,
    { clock: { s00: 1 }, fields: {}, protocolVersion: 3,
      writer: { consentRevision: 1, generation: 1, replicaId, seq: 1, slot: 's00' } },
  ]));
  const plaintext = new TextEncoder().encode(JSON.stringify({
    business: { sentinel }, fields: {},
  }));
  const ciphertext = xchacha20poly1305(key, nonce, aad).encrypt(plaintext);
  return {
    document: {
      _schemaVersion: 1, _sync: sync,
      _sealed: {
        format: 'thelogbook-cloud-document', version: 1,
        nonce: nonce.toString('base64url'),
        ciphertext: Buffer.from(ciphertext).toString('base64url'),
      },
    },
    openWith(keyToOpen, observedUid = uid, observedPath = path, alteredCiphertext) {
      const currentAad = new TextEncoder().encode(JSON.stringify([
        'thelogbook-cloud-document', 1, observedUid, observedPath, 1,
        { clock: { s00: 1 }, fields: {}, protocolVersion: 3,
          writer: { consentRevision: 1, generation: 1, replicaId, seq: 1, slot: 's00' } },
      ]));
      const encoded = alteredCiphertext || Buffer.from(ciphertext);
      const decoded = xchacha20poly1305(keyToOpen, nonce, currentAad).decrypt(encoded);
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded));
    },
  };
}

void test('REST-4/SEC-1: cold app+Recovery copies preserve sealed root/shard, exact receipt and original ADK', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logbook-kek-cold-ciphertext-'));
  const original = await fixture(['owner-a', 'owner-b']);
  let sourceClosed = false;
  let coldApp;
  let coldRecovery;
  let originalKey;
  try {
    await original.consent('owner-a');
    await original.consent('owner-b');
    const issued = await original.call('owner-a', SYNC);
    assert.equal(issued.response.status, 200);
    originalKey = Buffer.from(issued.body.key, 'base64');
    assert.equal(originalKey.length, 32);
    const savedKek = original.env.CLOUD_ACCOUNT_KEK_V1;
    const replicaId = 'synthetic-cold-recovery-replica';
    const date = Date.now();
    original.sqlite.prepare(`INSERT INTO sync_replicas (
      uid,slot,replica_id,generation,lease_until_ms,checkpoint_at_ms,
      checkpoint_clock_json,last_seq,status) VALUES (?,'s00',?,1,?,?, '{}',0,'active')`)
      .run('owner-a', replicaId, date + 86400000, date);
    const sources = [
      { path: '', sentinel: 'cold-root' },
      { path: 'history_months/2026-12', sentinel: 'cold-history' },
      { path: 'nutrition_months/2026-12', sentinel: 'cold-nutrition' },
    ];
    const sealed = new Map(sources.map(({ path, sentinel }) =>
      [path, syntheticSealedDocument('owner-a', path, originalKey, replicaId, sentinel)]));
    const batch = {
      batchId: 'cold-restore-commit-0001', expectedRevision: 0,
      expectedFenceEpoch: 1, consentRevision: 1,
      replica: { slot: 's00', replicaId, generation: 1 }, lastSeq: 1,
      documents: [...sealed].map(([path, value]) => ({ path, document: value.document })),
    };
    const accepted = await original.call('owner-a', '/v1/sync/commit', { body: batch });
    assert.equal(accepted.response.status, 200);
    assert.equal(accepted.body.revision, 1);
    const originalRows = original.sqlite.prepare(
      'SELECT path,envelope_json,revision FROM sync_documents WHERE uid=? ORDER BY path').all('owner-a');
    const originalReceipts = original.sqlite.prepare(
      'SELECT * FROM sync_receipts WHERE uid=?').all('owner-a');
    const originalKeys = original.sqlite.prepare('SELECT * FROM cloud_account_keys ORDER BY uid').all();
    const originalIssuance = original.sqlite.prepare('SELECT * FROM cloud_key_issuance ORDER BY uid').all();
    assert.equal(originalRows.length, 3);
    assert.equal(originalReceipts.length, 1);
    assert.equal(originalKeys.length, 1);
    assert.equal(originalIssuance.length, 1);
    for (const row of originalRows) {
      assert.ok(!row.envelope_json.includes('cold-root')
        && !row.envelope_json.includes('cold-history')
        && !row.envelope_json.includes('cold-nutrition'),
      'no synthetic business plaintext on D1');
    }
    const appPath = join(dir, 'application.sqlite');
    const recoveryPath = join(dir, 'recovery.sqlite');
    await backup(original.sqlite, appPath);
    await backup(original.registry, recoveryPath);
    original.close();
    sourceClosed = true;

    coldApp = new DatabaseSync(appPath);
    coldRecovery = new DatabaseSync(recoveryPath);
    const db = new original.db.constructor(coldApp);
    const recoveryDb = new original.recoveryDb.constructor(coldRecovery);
    const base = {
      ...original.env, DB: db, RECOVERY_DB: recoveryDb,
      AUTH_GATE: { fetch: request => gate.fetch(request, { ...original.gateEnv, DB: db }) },
    };
    const missing = { ...base };
    delete missing.CLOUD_ACCOUNT_KEK_V1;
    const replaced = { ...base, CLOUD_ACCOUNT_KEK_V1: Buffer.alloc(32, 54).toString('base64') };
    for (const env of [missing, replaced]) {
      const denied = await original.call('owner-a', INSPECT, { env });
      assert.equal(denied.response.status, 503);
      assert.deepEqual(denied.body, { error: 'unavailable' });
    }
    assert.deepEqual(coldApp.prepare('SELECT * FROM cloud_account_keys ORDER BY uid').all(), originalKeys);
    assert.deepEqual(coldApp.prepare('SELECT * FROM cloud_key_issuance ORDER BY uid').all(), originalIssuance);
    assert.deepEqual(coldApp.prepare('SELECT * FROM sync_receipts WHERE uid=?').all('owner-a'), originalReceipts);
    assert.deepEqual(coldApp.prepare(
      'SELECT path,envelope_json,revision FROM sync_documents WHERE uid=? ORDER BY path').all('owner-a'),
    originalRows);

    const restored = { ...base, CLOUD_ACCOUNT_KEK_V1: savedKek };
    const recovered = await original.call('owner-a', INSPECT, { env: restored });
    assert.equal(recovered.response.status, 200);
    assert.equal(recovered.body.key, issued.body.key);
    assert.equal(recovered.body.purpose, 'recovery-inspect');
    const scan = await original.call('owner-a', '/v1/sync/scan', {
      env: restored, body: { after: null, expectedRevision: null },
    });
    assert.equal(scan.response.status, 200);
    assert.equal(scan.body.complete, true);
    assert.equal(scan.body.revision, 1);
    assert.equal(scan.body.documents.length, sources.length);
    assert.deepEqual(scan.body.documents.map(row => row.path), sources.map(row => row.path).sort());
    for (const item of scan.body.documents) {
      const expected = sealed.get(item.path);
      assert.deepEqual(item.document, expected.document);
      assert.equal(item.revision, 1);
      const opened = expected.openWith(Buffer.from(recovered.body.key, 'base64'));
      assert.deepEqual(opened, { business: {
        sentinel: sources.find(source => source.path === item.path).sentinel,
      }, fields: {} });
      assert.throws(() => expected.openWith(originalKey, 'owner-b'), 'owner mismatch cannot open AEAD');
      assert.throws(() => expected.openWith(originalKey, 'owner-a', item.path + '-other'),
        'document path mismatch cannot open AEAD');
      const altered = Buffer.from(item.document._sealed.ciphertext, 'base64url');
      altered[0] ^= 1;
      assert.throws(() => expected.openWith(originalKey, 'owner-a', item.path, altered),
        'altered ciphertext cannot open');
    }
    const receipt = await original.call('owner-a', '/v1/sync/receipt', {
      env: restored, body: { batchId: batch.batchId },
    });
    assert.equal(receipt.response.status, 200);
    assert.equal(receipt.body.receipt.revision, 1);
    assert.equal(receipt.body.receipt.lastSeq, 1);
    assert.equal(receipt.body.receipt.requestHash, originalReceipts[0].request_hash);
    const isolation = await original.call('owner-b', '/v1/sync/receipt', {
      env: restored, body: { batchId: batch.batchId },
    });
    assert.equal(isolation.response.status, 200);
    assert.equal(isolation.body.receipt, null);
    const otherOwner = await original.call('owner-b', '/v1/sync/read', {
      env: restored, body: { paths: ['', 'history_months/2026-12'] },
    });
    assert.equal(otherOwner.response.status, 200);
    assert.ok(otherOwner.body.documents.every(entry => entry.document === null));
    const replay = await original.call('owner-a', '/v1/sync/commit', { env: restored, body: batch });
    assert.equal(replay.response.status, 200);
    assert.equal(replay.body.replayed, true);
    assert.deepEqual(coldApp.prepare('SELECT * FROM sync_receipts WHERE uid=?').all('owner-a'), originalReceipts);
    assert.deepEqual(coldApp.prepare(
      'SELECT path,envelope_json,revision FROM sync_documents WHERE uid=? ORDER BY path').all('owner-a'),
    originalRows);

    // Independent deny wins over restored app/session even with the correct KEK.
    coldRecovery.exec("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1");
    assert.equal((await original.call('owner-a', INSPECT, { env: restored })).response.status, 503);
    assert.equal((await original.call('owner-a', '/v1/sync/scan', {
      env: restored, body: { after: null, expectedRevision: null },
    })).response.status, 503);
    assert.deepEqual(coldApp.prepare('SELECT * FROM sync_receipts WHERE uid=?').all('owner-a'), originalReceipts);
    assert.deepEqual(coldApp.prepare('SELECT * FROM cloud_key_issuance ORDER BY uid').all(), originalIssuance);
  } finally {
    originalKey?.fill(0);
    if (!sourceClosed) original.close();
    coldRecovery?.close();
    coldApp?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
