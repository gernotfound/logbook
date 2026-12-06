import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { invalidateOfflineRestoredCredentials } from '../../scripts/prepare-cloudflare-recovery-credentials.mjs';
import { verifyRecoveryPinAttestation } from '../../scripts/verify-cloudflare-recovery-pin-attestation.mjs';
import api from '../../cloudflare/api/worker.mjs';
import gate from '../../cloudflare/auth/session-gate.mjs';
import { issueVerifiedSession } from '../../cloudflare/auth/session-issuer.mjs';
import { routePilotAdmittedFirstPartyApi } from '../../cloudflare/first-party-api-candidate.mjs';
import { inspectOfflineRecoverySqlitePair } from '../../scripts/check-cloudflare-recovery-sqlite-snapshot.mjs';
import { inspectRecoveryArchive } from '../../scripts/verify-cloudflare-recovery-archive-integrity.mjs';
import { D1, INSPECT, ORIGIN } from './cloud-key-http-fixture.mjs';
import { addRealD1ProviderMetadata } from './current-d1-schema.mjs';
import { openColdDocument } from './cold-document-fixture.mjs';
import { makeEvidence, signedEvidence } from './recovery-archive-fixture.mjs';

// Synthetic transport only. Keep the signing key, source databases, cookies
// and original ADK out of the restore process. The parent owns cleanup.
export function checkColdPilot(dir, app, recovery, kek, witness) {
  const cwd = mkdtempSync(join(dir, 'isolated-'));
  const key = randomBytes(32);
  function archive(db, role) {
    addRealD1ProviderMetadata(db, '../../cloudflare/' + role + '/migrations/');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(role));
    const path = join(cwd, role + '.enc');
    writeFileSync(path, Buffer.concat([iv, cipher.update(db.serialize()), cipher.final(),
      cipher.getAuthTag()]), { flag: 'wx', mode: 0o600 });
    return path;
  }
  const signed = makeEvidence(archive(app, 'api'), archive(recovery, 'recovery'), '7', '3');
  const { attestation, trustedSpkiBase64 } = signed;
  const pin = signedEvidence('4');
  const { attestation: pinProof, trustedSpkiBase64: pinTrust } = pin;
  const child = spawnSync(process.execPath, [
    '--permission', '--allow-fs-read=' + cwd, '--allow-fs-write=' + cwd,
    ...['tests/cloudflare', 'cloudflare', 'scripts', 'node_modules'].map(folder =>
      '--allow-fs-read=' + fileURLToPath(new URL('../../' + folder, import.meta.url))),
    fileURLToPath(import.meta.url),
  ], {
    cwd, env: {}, encoding: 'utf8', timeout: 20_000,
    input: JSON.stringify({ attestation, trustedSpkiBase64, pinProof, pinTrust,
      witness, kek, key: key.toString('base64') }),
  });
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  assert.equal(child.stdout, 'verified');
}

function openArchive(role, key) {
  const bytes = readFileSync(role + '.enc');
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(role));
  decipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
}

async function restore({ attestation, trustedSpkiBase64, pinProof, pinTrust, witness, kek, key }) {
  const archive = {
    attestation, trustedSpkiBase64, expectedGeneration: '3', minimumCheckpointSequence: '7',
    appArchivePath: 'api.enc', recoveryArchivePath: 'recovery.enc',
  };
  await assert.rejects(inspectRecoveryArchive({ ...archive, minimumCheckpointSequence: '8' }));
  const checked = await inspectRecoveryArchive(archive);
  assert.equal(checked.result, 'signed-archive-bytes-match-only');
  for (const role of ['api', 'recovery']) {
    assert.throws(() => openArchive(role, Buffer.from(kek, 'base64')));
    writeFileSync(role + '.sqlite', openArchive(role, Buffer.from(key, 'base64')),
      { flag: 'wx', mode: 0o600 });
  }
  const pair = { applicationPath: 'api.sqlite', recoveryPath: 'recovery.sqlite',
    expectedGeneration: archive.expectedGeneration };
  const snapshot = inspectOfflineRecoverySqlitePair(pair);
  assert.equal(snapshot.recoveryGeneration, '3');
  const pin = { attestation: pinProof, trustedSpkiBase64: pinTrust,
    expectedGeneration: '4', minimumGeneration: '4' };
  assert.throws(() => verifyRecoveryPinAttestation({ ...pin, minimumGeneration: '5' }));
  const verified = verifyRecoveryPinAttestation(pin);
  const app = new DatabaseSync(pair.applicationPath);
  const recovery = new DatabaseSync(pair.recoveryPath);
  try {
    await checkPilot(app, recovery, kek, witness, verified.generation);
  } finally { recovery.close(); app.close(); }
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function checkPilot(app, recovery, kek, witness, generation) {
  const { owner, other, replicaId, sources, batchId, keyDigest, requestHash } = witness;
  const gateEnv = {
    DB: new D1(app), RECOVERY_DB: new D1(recovery), API_ORIGIN: ORIGIN,
    API_RATE_LIMITER: { limit: async () => ({ success: true }) },
    CONSENT_PRIVACY_VERSION: '1.3.10', CONSENT_TERMS_VERSION: '1.2.6',
    CF07_PILOT_ACCESS: 'enabled', CF07_PILOT_OWNER_SHA256: digest('thelogbook:pilot-owner:v1:' + owner),
    CF08_IDENTITY_RECOVERY_FENCE: 'enabled', CF06_RECOVERY_GENERATION: '2',
  };
  const env = { ...gateEnv, CLOUD_ACCOUNT_KEK_V1: kek,
    AUTH_GATE: { fetch: req => gate.fetch(req, gateEnv) } };
  const router = { APP_ORIGIN: ORIGIN, D1_API: { fetch: req => api.fetch(req, env) } };
  const records = () => ['cloud_account_keys', 'cloud_key_issuance', 'sync_documents', 'sync_receipts']
    .map(table => app.prepare('SELECT * FROM ' + table + ' ORDER BY uid').all());
  const before = records();
  assert.deepEqual(before.map(rows => rows.length), [1, 1, 3, 1]);

  // Invalidate restored credentials on the disposable copy. The session
  // issuer models a fresh verified login without invoking a live identity provider.
  const revoked = invalidateOfflineRestoredCredentials(app, recovery, generation - 1);
  assert.equal(revoked.sessions, 2);
  assert.equal(revoked.operationalReadiness, 'not-attested');
  assert.deepEqual(invalidateOfflineRestoredCredentials(app, recovery, generation - 1), {
    result: 'offline-historical-credentials-invalidated-only', operationalReadiness: 'not-attested',
    sessions: 0, loginAttempts: 0, deletionAttempts: 0,
  });
  assert.deepEqual(records(), before);
  async function client(uid) {
    const { setCookies } = await issueVerifiedSession(gateEnv.DB, uid);
    const cookie = setCookies.map(value => value.split(';')[0]).join('; ');
    const csrf = setCookies[1].split(';')[0].split('=')[1];
    return (path, body) => routePilotAdmittedFirstPartyApi(new Request(ORIGIN + path, {
      method: 'POST', headers: { origin: ORIGIN, cookie, 'x-csrf-token': csrf,
        ...(body ? { 'content-type': 'application/json' } : {}) },
      body: JSON.stringify(body),
    }), router);
  }
  const pilot = await client(owner);
  const outsider = await client(other);
  assert.equal((await pilot(INSPECT)).status, 503);
  recovery.exec("UPDATE recovery_control SET mode='open', generation=4 WHERE singleton=1");
  assert.equal((await pilot(INSPECT)).status, 503, 'stale pin');
  gateEnv.CF06_RECOVERY_GENERATION = generation;
  const scan = () => pilot('/v1/sync/scan', { after: null, expectedRevision: null });
  assert.equal((await outsider('/v1/sync/scan', { after: null, expectedRevision: null })).status, 403);
  // Prove admission independently before testing a wrong unwrapping key.
  const admitted = await pilot('/v1/sync/control', {});
  assert.equal(admitted.status, 200);
  await admitted.body.cancel();
  env.CLOUD_ACCOUNT_KEK_V1 = randomBytes(32).toString('base64');
  assert.equal((await pilot(INSPECT)).status, 503);
  assert.deepEqual(records(), before);
  env.CLOUD_ACCOUNT_KEK_V1 = kek;
  const inspected = await pilot(INSPECT);
  assert.equal(inspected.status, 200);
  const adk = Buffer.from((await inspected.json()).key, 'base64');
  assert.ok(digest(adk) === keyDigest, 'recovered ADK differs');
  const response = await scan();
  assert.equal(response.status, 200);
  const { documents, complete, revision } = await response.json();
  assert.equal(complete, true);
  assert.equal(revision, 1);
  assert.deepEqual(documents.map(item => item.path), sources.map(item => item.path).sort());
  for (const { path, document } of documents) {
    const { sentinel } = sources.find(item => item.path === path);
    assert.deepEqual(openColdDocument(owner, path, adk, replicaId, document),
      { business: { sentinel }, fields: {} });
  }
  adk.fill(0);
  const receipt = await pilot('/v1/sync/receipt', { batchId });
  assert.equal(receipt.status, 200);
  assert.equal((await receipt.json()).receipt.requestHash, requestHash);
  gateEnv.CF07_PILOT_ACCESS = 'disabled';
  assert.equal((await scan()).status, 503);
  assert.deepEqual(records(), before);
}

if (import.meta.main) {
  try {
    await restore(JSON.parse(readFileSync(0, 'utf8')));
    process.stdout.write('verified');
  } catch (error) {
    const location = error.stack?.split('\n').find(line => line.includes('cold-pilot-restore-fixture.mjs:'));
    process.stderr.write('Cold pilot verification failed ' + (location ?? 'before restore'));
    process.exitCode = 1;
  }
}
