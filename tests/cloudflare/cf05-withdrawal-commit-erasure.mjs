import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { issueVerifiedSession } from '../../cloudflare/auth/session-issuer.mjs';
import { commitKindeHealthReacceptance } from '../../cloudflare/api/consent-reacceptance.mjs';
import api from './retired-document-api-fixture.mjs';
import { releaseCloudAccountDataKey } from '../../cloudflare/api/cloud-key-store.mjs';
import { unwrapCloudAccountDataKey } from '../../cloudflare/api/cloud-key-crypto.mjs';
import { requireCurrentIndependentSyncFence } from '../../cloudflare/recovery/runtime-sync-fence.mjs';
import { recordVerifiedRenewedConsent } from '../../cloudflare/recovery/renewed-consent-fence.mjs';
import { requireIndependentOwnerFence } from '../../cloudflare/recovery/independent-owner-fence.mjs';
import { recordKindeAccountErasureIntent, acceptKindeAccountErasure } from '../../cloudflare/jobs/kinde-account-erasure-requests.mjs';
import { runKindeAccountErasureAppStep } from '../../cloudflare/jobs/kinde-account-erasure-app-step.mjs';
import erasureWorker, { runOneHealthErasureStep } from '../../cloudflare/jobs/health-erasure-worker.mjs';
import sessionGate from '../../cloudflare/auth/session-gate.mjs';
import { recordVerifiedTerminalErasure, IndependentFenceUnavailableError } from '../../cloudflare/recovery/independent-owner-fence.mjs';
import { ORIGIN, acceptance, withdrawal, fixture, call, count } from './cf05-consent-fixture.mjs';
import { reviewErasureContinuity } from '../../scripts/review-cloudflare-erasure-continuity.mjs';

void test('a lost application intent reply leaves a visible block without queuing erasure', async () => {
  const f = await fixture();
  try {
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 200);
    const prepare = f.db.prepare.bind(f.db);
    f.db.prepare = sql => {
      const statement = prepare(sql);
      if (!sql.includes('UPDATE sync_subjects AS s')) return statement;
      return { bind(...args) { return { async first() {
        assert.equal((await statement.bind(...args).first()).uid, f.uid);
        throw Error('synthetic lost intent ACK after commit');
      } }; } };
    };
    const interrupted = await call(f, '/v1/consent/withdraw', { body: withdrawal });
    assert.equal(interrupted.status, 503);
    assert.equal('deletionStatus' in interrupted.body, false);
    assert.equal(f.sqlite.prepare('SELECT status FROM sync_subjects').get().status, 'withdrawn');
    assert.equal(f.registry.prepare('SELECT status FROM recovery_owner_fences').get().status, 'active');
    assert.equal(count(f.sqlite, 'health_erasure_jobs'), 0);
    assert.equal((await call(f, '/v1/consent/status')).status, 503);
    assert.deepEqual(await runOneHealthErasureStep(f.db), { outcome: 'idle' });
    const review = await reviewErasureContinuity({
      readApp: sql => f.sqlite.prepare(sql).all(),
      readRecovery: sql => f.registry.prepare(sql).all(),
    });
    assert.deepEqual(review.health, { agreement: 0, applicationOnly: 1, recoveryOnly: 0, stageDifference: 0 });

    f.db.prepare = prepare;
    const retries = await Promise.all([
      call(f, '/v1/consent/withdraw', { body: withdrawal }),
      call(f, '/v1/consent/withdraw', { body: withdrawal }),
    ]);
    assert.ok(retries.some(response => response.status === 200 && response.body.deletionStatus === 'pending'));
    assert.equal(count(f.sqlite, 'health_erasure_jobs'), 1);
    assert.equal((await call(f, '/v1/consent/withdraw', { body: withdrawal })).status, 200);
  } finally { f.close(); }
});

void test('lost write acknowledgement is accepted only with a matching primary job and current session', async () => {
  const f = await fixture();
  try {
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 200);
    const db = f.db;
    f.env.DB = {
      ...db,
      prepare(sql) {
        if (sql.includes('INSERT INTO health_erasure_jobs')) {
          const stmt = db.prepare(sql);
          return { bind(...args) { return { async run() {
            await stmt.bind(...args).run();
            throw Error('synthetic lost ACK after commit');
          } }; } };
        }
        return db.prepare(sql);
      },
      withSession: mode => db.withSession(mode),
    };
    const result = await call(f, '/v1/consent/withdraw', { body: withdrawal });
    assert.equal(result.status, 200);
    assert.equal(result.body.deletionStatus, 'pending');
    assert.equal(count(f.sqlite, 'health_erasure_jobs'), 1);
  } finally { f.close(); }
});

void test('no fabricated withdrawal acknowledgement after commit if session was revoked', async () => {
  const f = await fixture();
  try {
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 200);
    const db = f.db;
    f.env.DB = {
      ...db,
      prepare(sql) {
        if (sql.includes('INSERT INTO health_erasure_jobs')) {
          const stmt = db.prepare(sql);
          return { bind(...args) { return { async run() {
            await stmt.bind(...args).run();
            f.sqlite.exec("UPDATE auth_sessions SET revoked_at_ms=issued_at_ms WHERE uid='owner-a'");
            throw Error('synthetic lost ACK and session revocation');
          } }; } };
        }
        return db.prepare(sql);
      },
      withSession: mode => db.withSession(mode),
    };
    const result = await call(f, '/v1/consent/withdraw', { body: withdrawal });
    assert.equal(result.status, 503);
    assert.equal(count(f.sqlite, 'health_erasure_jobs'), 1);
    assert.equal(f.sqlite.prepare('SELECT status FROM sync_subjects').get().status, 'withdrawn');
  } finally { f.close(); }
});

void test('a job insert for a mismatched generation aborts and cannot revoke a different subject', async () => {
  const f = await fixture();
  try {
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 200);
    assert.throws(() => f.sqlite.prepare(`
      INSERT INTO health_erasure_jobs
        (uid,consent_revision,fence_epoch,requested_at_ms,status)
      VALUES (?,2,1,?,'pending')
    `).run(f.uid, Date.now()), /withdrawal-fenced/);
    assert.equal(count(f.sqlite, 'health_erasure_jobs'), 0);
    assert.equal(f.sqlite.prepare('SELECT status FROM sync_subjects').get().status, 'active');
  } finally { f.close(); }
});

void test('withdrawal replay stays acknowledged as processing while erasure is incomplete', async () => {
  const f = await fixture();
  try {
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 200);
    assert.equal((await call(f, '/v1/consent/withdraw', { body: withdrawal })).status, 200);
    const step = await runOneHealthErasureStep(f.db);
    assert.equal(step.outcome, 'awaiting-keys');
    const repeated = await call(f, '/v1/consent/withdraw', { body: withdrawal });
    assert.equal(repeated.status, 200);
    assert.equal(repeated.body.deletionStatus, 'processing');
    assert.equal((await call(f, '/v1/consent/status')).body.status, 'withdrawn');
    assert.equal(f.sqlite.prepare('SELECT status,phase FROM health_erasure_jobs').get().phase, 'awaiting-keys');
  } finally { f.close(); }
});

void test('terminal erasure keeps consent status readable without restoring the fitness grant', async () => {
  const f = await fixture();
  try {
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 200);
    assert.equal((await call(f, '/v1/consent/withdraw', { body: withdrawal })).status, 200);
    assert.equal((await erasureWorker.scheduled({}, { ...f.env, CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '2' })).outcome, 'awaiting-keys');
    // Advance the synthetic lease clock; the genuine bounded finalizer
    // must produce the immutable SQL proof and advance only the subject.
    f.sqlite.prepare(
      "UPDATE health_erasure_jobs SET lease_until_ms=? WHERE uid=? AND status='processing'"
    ).run(Date.now() - 1000, f.uid);
    assert.deepEqual(await erasureWorker.scheduled({}, { ...f.env, CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '2' }),
      { outcome: 'complete', keyDisposition: 'never-issued' });

    const state = f.sqlite.prepare([
      'SELECT s.status, s.consent_revision, s.fence_epoch, s.erased_before_revision,',
      'p.auth_epoch, j.status AS job_status, f.key_disposition',
      'FROM sync_subjects s JOIN auth_principals p ON p.uid=s.uid',
      'JOIN health_erasure_jobs j ON j.uid=s.uid',
      'JOIN health_erasure_finalizations f ON f.uid=s.uid',
      'WHERE s.uid=?',
    ].join(' ')).get(f.uid);
    assert.equal(state.status, 'withdrawn');
    assert.equal(state.consent_revision, 2);
    assert.equal(state.fence_epoch, 2);
    assert.equal(state.erased_before_revision, 2);
    assert.equal(state.auth_epoch, 1);
    assert.equal(state.job_status, 'complete');
    assert.equal(state.key_disposition, 'never-issued');
    assert.deepEqual(await call(f, '/v1/consent/status'), {
      status: 200, body: { uid: f.uid, status: 'withdrawn', revision: 2, fenceEpoch: 2 },
    });

    const denied = await sessionGate.fetch(new Request('https://auth-gate.internal/__internal/authorize', {
      method: 'POST', headers: {
        origin: ORIGIN, cookie: f.cookie,
        'x-original-method': 'POST', 'x-original-route': '/v1/sync/control',
      },
    }), {
      DB: f.db, API_ORIGIN: ORIGIN, CONSENT_PRIVACY_VERSION: '1.3.11-draft.1',
      CONSENT_TERMS_VERSION: '1.2.7-draft.1',
      API_RATE_LIMITER: { limit: async () => ({ success: true }) },
    });
    assert.equal(denied.status, 401);
    assert.equal(count(f.sqlite, 'cloud_account_keys'), 0);
    assert.equal(count(f.sqlite, 'sync_documents'), 0);
  } finally { f.close(); }
});

void test('terminal consent status cannot attest erasure when the current primary diverges from its receipt', async () => {
  const f = await fixture();
  try {
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 200);
    assert.equal((await call(f, '/v1/consent/withdraw', { body: withdrawal })).status, 200);
    const env = { ...f.env, CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '2' };
    assert.deepEqual(await erasureWorker.scheduled({}, env), { outcome: 'awaiting-keys' });
    f.sqlite.prepare("UPDATE health_erasure_jobs SET lease_until_ms=? WHERE uid=? AND status='processing'")
      .run(Date.now() - 1000, f.uid);
    assert.deepEqual(await erasureWorker.scheduled({}, env), { outcome: 'complete', keyDisposition: 'never-issued' });
    const read = () => call(f, '/v1/consent/status');
    assert.deepEqual(await read(), {
      status: 200, body: { uid: f.uid, status: 'withdrawn', revision: 2, fenceEpoch: 2 },
    });
    const before = f.registry.prepare('SELECT * FROM recovery_owner_fences WHERE uid=?').get(f.uid);
    const proof = f.sqlite.prepare('SELECT * FROM health_erasure_finalizations WHERE uid=?').get(f.uid);
    assert.equal(before.erased_before_revision, 2);
    assert.equal(f.sqlite.prepare('SELECT revision FROM sync_state WHERE uid=?').get(f.uid).revision,
      proof.sync_revision_at_erasure);
    // Model an out-of-band monotone revision change: the old immutable receipt
    // and independent terminal floor still exist, but no longer prove the
    // current application's state. This uses the real schema without bypassing
    // its triggers; neither browser nor registry may attest terminal erasure.
    f.sqlite.prepare('UPDATE sync_state SET revision=revision+1 WHERE uid=?').run(f.uid);
    const result = await read();
    assert.equal(result.status, 503);
    assert.equal('revision' in result.body, false);
    await assert.rejects(recordVerifiedTerminalErasure(f.db, f.recoveryDb, f.uid), IndependentFenceUnavailableError);
    assert.deepEqual(f.registry.prepare('SELECT * FROM recovery_owner_fences WHERE uid=?').get(f.uid), before);
    assert.deepEqual(f.sqlite.prepare('SELECT * FROM health_erasure_finalizations WHERE uid=?').get(f.uid), proof);
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 503);
    assert.equal(count(f.sqlite, 'cloud_account_keys'), 0);
  } finally { f.close(); }
});

void test('a forged future withdrawn epoch without an immutable erasure proof is never readable', async () => {
  const f = await fixture();
  try {
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 200);
    assert.equal((await call(f, '/v1/consent/withdraw', { body: withdrawal })).status, 200);
    // Fault injection: a direct SQL writer advances the suspended subject
    // without a completed job. This must not appear to be terminal erasure.
    f.sqlite.prepare('UPDATE sync_subjects SET fence_epoch=2 WHERE uid=?').run(f.uid);
    const result = await call(f, '/v1/consent/status');
    assert.equal(result.status, 503);
    assert.equal('status' in result.body, false);
    assert.equal(count(f.sqlite, 'health_erasure_finalizations'), 0);
    assert.equal(f.sqlite.prepare('SELECT status FROM health_erasure_jobs').get().status, 'pending');
  } finally { f.close(); }
});

const renewalUid = 'k_' + 'R'.repeat(43);
const newAcceptance = { ...acceptance, action: 'accept-new', expectedRevision: 2 };
const migrationDir = new URL('../../cloudflare/api/migrations/', import.meta.url);

async function finishFirstErasure(f) {
  assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 200);
  assert.equal((await call(f, '/v1/consent/withdraw', { body: withdrawal })).status, 200);
  const env = { ...f.env, CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_RECOVERY_GENERATION: '2' };
  assert.deepEqual(await erasureWorker.scheduled({}, env), { outcome: 'awaiting-keys' });
  f.sqlite.prepare("UPDATE health_erasure_jobs SET lease_until_ms=? WHERE uid=? AND status='processing'")
    .run(Date.now() - 1000, f.uid);
  assert.deepEqual(await erasureWorker.scheduled({}, env), { outcome: 'complete', keyDisposition: 'never-issued' });
}
async function authClaims(f, route = '/v1/consent/status', cookie = f.cookie, csrf = f.csrf) {
  const response = await f.env.AUTH_GATE.fetch(new Request('https://auth-gate.internal/__internal/authorize', {
    method: 'POST', headers: { origin: ORIGIN, cookie, 'x-csrf-token': csrf,
      'x-original-method': 'POST', 'x-original-route': route },
  }));
  return { status: response.status, body: await response.json() };
}

void test('0024 preserves the existing acceptance and dependent SQL schema on upgrade', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    const names = readdirSync(migrationDir).filter(x => x.endsWith('.sql')).sort();
    assert.equal(names[23], '0024_health_consent_generations.sql');
    for (const name of names.slice(0,23)) db.exec(readFileSync(new URL(name,migrationDir),'utf8'));
    db.prepare("INSERT INTO auth_principals(uid,status,verified_at_ms,auth_epoch) VALUES (?,'active',?,1)").run(renewalUid, Date.now()-1000);
    db.prepare("INSERT INTO sync_subjects(uid,status,consent_revision,fence_epoch) VALUES (?,'active',1,1)").run(renewalUid);
    db.prepare('INSERT INTO sync_state(uid,revision) VALUES (?,0)').run(renewalUid);
    const cols = 'uid,consent_revision,privacy_version,terms_version,accepted_at_ms,over_18_confirmed';
    db.prepare('INSERT INTO health_consent_acceptances ('+cols+") VALUES (?,1,'1.3.11-draft.1','1.2.7-draft.1',?,1)").run(renewalUid, Date.now()-1000);
    const before = db.prepare('SELECT '+cols+' FROM health_consent_acceptances').all();
    const guards = db.prepare("SELECT name,sql FROM sqlite_master WHERE type IN ('view','trigger') AND name != 'health_consent_acceptance_immutable' ORDER BY name").all();
    db.exec('BEGIN IMMEDIATE');
    db.exec(readFileSync(new URL(names[23],migrationDir),'utf8'));
    db.exec('COMMIT');
    assert.deepEqual(db.prepare('SELECT '+cols+' FROM health_consent_acceptances').all(),before);
    for(const guard of guards) assert.equal(db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(guard.name).sql,guard.sql,guard.name);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    assert.deepEqual(db.prepare('SELECT * FROM sync_writable_cloud_key').all(),[]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='health_consent_acceptances_next'").get().n,0);
    assert.throws(()=>db.prepare('INSERT OR REPLACE INTO health_consent_acceptances ('+cols+") VALUES (?,1,'changed','1.2.7-draft.1',?,1)").run(renewalUid,Date.now()),/consent-acceptance-immutable/);
  } finally { db.close(); }
});

void test('new consent rotates the primary generation and identity atomically, but cannot open fitness before Recovery', async () => {
  const f = await fixture(renewalUid);
  try {
    await finishFirstErasure(f);
    const claims = await authClaims(f);
    assert.equal(claims.status,200);
    assert.equal(claims.body.healthConsentRevision,2);
    assert.equal(claims.body.fenceEpoch,1);
    const before = f.registry.prepare('SELECT * FROM recovery_owner_fences').get();
    const proof = f.sqlite.prepare('SELECT * FROM health_erasure_finalizations').get();
    const cas = f.sqlite.prepare('SELECT revision FROM sync_state').get().revision;
    assert.throws(()=>f.sqlite.exec("UPDATE sync_subjects SET status='active',consent_revision=3,fence_epoch=3"),/consent-reaccept-fenced/);
    await assert.rejects(commitKindeHealthReacceptance(f.env,claims.body,newAcceptance,3),/consent-reaccept-unavailable/);
    await assert.rejects(commitKindeHealthReacceptance(f.env,claims.body,{...newAcceptance,acceptance:{...newAcceptance.acceptance,confirmsOver18:false}},2),/consent-reaccept-unavailable/);
    await assert.rejects(commitKindeHealthReacceptance(f.env,{...claims.body,sessionHash:'f'.repeat(64)},newAcceptance,2),/consent-reaccept-unavailable/);
    f.sqlite.exec("CREATE TRIGGER synthetic_reaccept_failure BEFORE UPDATE ON auth_principals WHEN NEW.auth_epoch>OLD.auth_epoch BEGIN SELECT RAISE(ABORT,'synthetic'); END");
    await assert.rejects(commitKindeHealthReacceptance(f.env,claims.body,newAcceptance,2),/consent-reaccept-unavailable/);
    assert.equal(count(f.sqlite,'health_consent_acceptances'),1);
    assert.equal(f.sqlite.prepare('SELECT status FROM sync_subjects').get().status,'withdrawn');
    assert.equal(f.sqlite.prepare('SELECT auth_epoch FROM auth_principals').get().auth_epoch,1);
    assert.equal((await authClaims(f)).status,200);
    f.sqlite.exec('DROP TRIGGER synthetic_reaccept_failure');
    const db = f.db;
    let committed = 0;
    const lostAck = { withSession(mode) {
      const session = db.withSession(mode);
      return { prepare(sql) {
        const statement = session.prepare(sql);
        if (!sql.includes('INSERT INTO health_consent_acceptances')) return statement;
        return { bind(...args) { return { async run() {
          await statement.bind(...args).run();
          committed += 1;
          throw Error('synthetic lost ACK after commit');
        }}; } };
      }};
    }};
    assert.deepEqual(await commitKindeHealthReacceptance({...f.env,DB:lostAck},claims.body,newAcceptance,2),
      { kind:'reauthentication-required' });
    assert.equal(committed,1);
    assert.deepEqual(f.sqlite.prepare('SELECT consent_revision,activation_epoch,recovery_generation FROM health_consent_acceptances ORDER BY consent_revision').all().map(row=>({...row})),[
      {consent_revision:1,activation_epoch:null,recovery_generation:null},
      {consent_revision:3,activation_epoch:3,recovery_generation:2},
    ]);
    assert.deepEqual({...f.sqlite.prepare('SELECT status,consent_revision,fence_epoch,erased_before_revision FROM sync_subjects').get()},
      {status:'active',consent_revision:3,fence_epoch:3,erased_before_revision:2});
    assert.equal(f.sqlite.prepare('SELECT auth_epoch FROM auth_principals').get().auth_epoch,3);
    assert.equal(f.sqlite.prepare('SELECT revision FROM sync_state').get().revision,cas);
    assert.deepEqual(f.sqlite.prepare('SELECT * FROM health_erasure_finalizations').get(),proof);
    assert.deepEqual(f.registry.prepare('SELECT * FROM recovery_owner_fences').get(),before);
    assert.equal((await authClaims(f)).status,401);
    await assert.rejects(commitKindeHealthReacceptance(f.env,claims.body,newAcceptance,2),/consent-reaccept-unavailable/);
    const session = await issueVerifiedSession(f.db,f.uid);
    const cookie = session.setCookies.map(x=>x.split(';')[0]).join('; ');
    const csrf = session.setCookies[1].split(';')[0].split('=')[1];
    const current = await authClaims(f,'/v1/consent/status',cookie,csrf);
    assert.equal(current.status,200);
    assert.equal(current.body.healthConsentRevision,3);
    const privateGrant = await authClaims(f,'/v1/sync/control',cookie,csrf);
    assert.equal(privateGrant.status,200);
    await assert.rejects(requireCurrentIndependentSyncFence(f.env,privateGrant.body,2),/independent-sync-fence-unavailable/);
    assert.equal((await call({...f,cookie,csrf},'/v1/consent/status',{csrf:''})).status,503);
    assert.equal(count(f.sqlite,'cloud_account_keys'),0);
    assert.equal(count(f.sqlite,'sync_documents'),0);
  } finally { f.close(); }
});

void test('new consent refuses an independently denied account even with matching terminal primary evidence', async () => {
  const f = await fixture(renewalUid);
  try {
    await finishFirstErasure(f);
    const claims = await authClaims(f);
    f.registry.prepare('INSERT INTO recovery_account_erasure_denials(uid,intent_digest) VALUES (?,?)').run(f.uid,'a'.repeat(64));
    await assert.rejects(commitKindeHealthReacceptance(f.env,claims.body,newAcceptance,2),/consent-reaccept-unavailable/);
    assert.equal(count(f.sqlite,'health_consent_acceptances'),1);
    assert.equal(f.sqlite.prepare('SELECT status FROM sync_subjects').get().status,'withdrawn');
    assert.equal(f.sqlite.prepare('SELECT auth_epoch FROM auth_principals').get().auth_epoch,1);
  } finally { f.close(); }
});

async function commitRenewal(f) {
  await finishFirstErasure(f);
  const claims = await authClaims(f);
  assert.deepEqual(await commitKindeHealthReacceptance(f.env, claims.body, newAcceptance, 2),
    {kind:'reauthentication-required'});
}
function floor(f) {
  return f.registry.prepare('SELECT * FROM recovery_owner_fences WHERE uid=?').get(f.uid);
}
const renewedSubject = {uid:renewalUid,status:'active',consentRevision:3,fenceEpoch:3,erasedBeforeRevision:2};

void test('Recovery renewal requires the prior terminal cutoff and cannot be performed by a generic UPDATE', async () => {
  const f = await fixture(renewalUid);
  try {
    await commitRenewal(f);
    const before = floor(f);
    const cutoff = f.registry.prepare('SELECT * FROM recovery_erasure_cutoffs WHERE uid=?').get(f.uid);
    assert.equal(cutoff.finalized,1);
    assert.throws(() => f.registry.prepare("UPDATE recovery_owner_fences SET status='active',consent_revision=3,fence_epoch=3,change_seq=change_seq+1 WHERE uid=?").run(f.uid),/recovery-fence-regression/);
    await assert.rejects(requireIndependentOwnerFence(f.recoveryDb,renewedSubject),IndependentFenceUnavailableError);
    const original = f.recoveryDb;
    let writes = 0;
    const lostAck = { withSession(mode) {
      const session = original.withSession(mode);
      return { prepare(sql) {
        const statement = session.prepare(sql);
        if (!sql.includes('INSERT INTO recovery_consent_reacceptances')) return statement;
        return { bind(...args) { return { async run() {
          await statement.bind(...args).run();
          writes += 1;
          throw Error('synthetic lost ACK after commit');
        }}; } };
      }};
    }};
    assert.deepEqual(await recordVerifiedRenewedConsent(f.db,lostAck,f.uid,2),renewedSubject);
    assert.equal(writes,1);
    assert.equal(await requireIndependentOwnerFence(f.recoveryDb,renewedSubject,'fitness',2),2);
    const witness = f.registry.prepare('SELECT * FROM recovery_consent_reacceptances').get();
    assert.equal(witness.target_status,'active');
    assert.equal(witness.recovery_generation,2);
    assert.equal(witness.prior_fence_epoch,2);
    assert.equal(floor(f).change_seq,before.change_seq+1);
    assert.deepEqual(await recordVerifiedRenewedConsent(f.db,f.recoveryDb,f.uid,2),renewedSubject);
    assert.equal(floor(f).change_seq,before.change_seq+1);
    assert.deepEqual(f.registry.prepare('SELECT * FROM recovery_erasure_cutoffs').get(),cutoff);
    assert.throws(()=>f.registry.prepare('INSERT OR REPLACE INTO recovery_consent_reacceptances VALUES (?,?,?,?,?,?,?)').run(f.uid,3,2,3,2,'a'.repeat(64),'active'),/recovery-reacceptance-fenced/);
    assert.throws(()=>f.registry.exec('DELETE FROM recovery_consent_reacceptances'),/recovery-reacceptance-immutable/);
    assert.throws(()=>f.registry.exec("UPDATE recovery_consent_reacceptances SET decision_digest='"+'a'.repeat(64)+"'"),/recovery-reacceptance-immutable/);
    assert.deepEqual(f.registry.prepare('SELECT * FROM recovery_consent_reacceptances').get(),witness);
    // An obsolete subject may not read fitness or even claim the old terminal
    // floor after the new independent proof has advanced.
    await assert.rejects(requireIndependentOwnerFence(f.recoveryDb,{...renewedSubject,consentRevision:1,fenceEpoch:1,erasedBeforeRevision:0}),IndependentFenceUnavailableError);
    await assert.rejects(requireIndependentOwnerFence(f.recoveryDb,{...renewedSubject,status:'withdrawn',consentRevision:2,fenceEpoch:2},'terminal'),IndependentFenceUnavailableError);
  } finally { f.close(); }
});

void test('Recovery renewal does not promote a diverging primary, an independently denied account or a stale pin', async () => {
  for (const failure of ['primary','denial','pin','cutoff']) {
    const f=await fixture(renewalUid);
    try {
      await commitRenewal(f);
      const before=floor(f);
      if(failure==='primary') {
        const advance = () => f.sqlite.prepare('UPDATE sync_state SET revision=revision+1 WHERE uid=?').run(f.uid);
        assert.throws(advance,/replica-cloud-key-required/);
        // Model a damaged primary image, not a permitted application write.
        f.sqlite.exec('DROP TRIGGER sync_state_advance_requires_cloud_key');
        advance();
      }
      if(failure==='denial') f.registry.prepare('INSERT INTO recovery_account_erasure_denials VALUES (?,?)').run(f.uid,'a'.repeat(64));
      if(failure==='pin') f.registry.exec("UPDATE recovery_control SET mode='open',generation=3");
      if(failure==='cutoff') {
        // Model a damaged independent image, not a supported maintenance operation.
        f.registry.exec('DROP TRIGGER recovery_erasure_cutoff_no_delete; DELETE FROM recovery_erasure_cutoffs');
      }
      await assert.rejects(recordVerifiedRenewedConsent(f.db,f.recoveryDb,f.uid,2),IndependentFenceUnavailableError);
      assert.deepEqual(floor(f),before);
      assert.equal(count(f.registry,'recovery_consent_reacceptances'),0);
      assert.equal(count(f.sqlite,'cloud_account_keys'),0);
      await assert.rejects(requireIndependentOwnerFence(f.recoveryDb,renewedSubject),IndependentFenceUnavailableError);
    } finally { f.close(); }
  }
});

void test('account erasure wins in the gap before renewal promotion, including after a global pin change', async () => {
  for(const generation of [2,4]) {
    const f=await fixture(renewalUid);
    try {
      await commitRenewal(f);
      const session=await issueVerifiedSession(f.db,f.uid);
      const cookie=session.setCookies.map(x=>x.split(';')[0]).join('; ');
      const csrf=session.setCookies[1].split(';')[0].split('=')[1];
      const claims=await authClaims(f,'/v1/consent/status',cookie,csrf);
      assert.equal(claims.status,200);
      if (generation === 4) {
        // Account deletion must take over a staged renewal even when the
        // health request could never reach the independent write.
        f.registry.exec(`CREATE TRIGGER synthetic_reject_health_block
          BEFORE INSERT ON recovery_consent_reacceptances
          BEGIN SELECT RAISE(ABORT, 'synthetic Recovery failure'); END`);
        const interrupted = await call(f, '/v1/consent/withdraw', {
          body: { ...withdrawal, expectedRevision: 3 }, cookie, csrf,
        });
        assert.equal(interrupted.status, 503);
        assert.equal(f.sqlite.prepare('SELECT status FROM sync_subjects').get().status, 'withdrawn');
        assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM health_erasure_jobs WHERE consent_revision=3').get().n, 0);
        f.registry.exec('DROP TRIGGER synthetic_reject_health_block');
      }
      f.sqlite.prepare('INSERT INTO kinde_erasure_targets(uid,format_version,key_id,iv,ciphertext) VALUES (?,1,?,?,?)')
        .run(f.uid,'test-key','a'.repeat(16),'a'.repeat(28));
      const intent=await recordKindeAccountErasureIntent(f.db,{uid:f.uid,authEpoch:3,
        authenticatedAtMs:Math.floor(Date.now()/1000)*1000,sessionHash:claims.body.sessionHash,receiptHash:'c'.repeat(64)});
      assert.ok(intent);
      if(generation===4) f.registry.exec("UPDATE recovery_control SET mode='sealed',generation=3; UPDATE recovery_control SET mode='open',generation=4");
      assert.equal(await acceptKindeAccountErasure(f.db,f.recoveryDb,intent,generation),true);
      assert.equal(floor(f).consent_revision,2);
      assert.equal((await runKindeAccountErasureAppStep(f.db,f.recoveryDb,intent,generation)).outcome,'progress');
      assert.deepEqual(await runKindeAccountErasureAppStep(f.db,f.recoveryDb,intent,generation),{outcome:'health-pending'});
      assert.equal(floor(f).status,'blocked');
      assert.equal(floor(f).consent_revision,3);
      assert.equal(f.registry.prepare('SELECT target_status FROM recovery_consent_reacceptances').get().target_status,'blocked');
      await assert.rejects(recordVerifiedRenewedConsent(f.db,f.recoveryDb,f.uid,generation),IndependentFenceUnavailableError);
      await assert.rejects(requireIndependentOwnerFence(f.recoveryDb,renewedSubject,'fitness',generation),IndependentFenceUnavailableError);
      const env={...f.env,CF06_ERASURE_RUN_ENABLED:'enabled',CF06_RECOVERY_GENERATION:String(generation)};
      assert.deepEqual(await erasureWorker.scheduled({},env),{outcome:'awaiting-keys'});
      f.sqlite.prepare("UPDATE health_erasure_jobs SET lease_until_ms=? WHERE uid=? AND status='processing'").run(Date.now()-1000,f.uid);
      assert.deepEqual(await erasureWorker.scheduled({},env),{outcome:'complete',keyDisposition:'never-issued'});
      assert.equal(floor(f).consent_revision,4);
      assert.equal(floor(f).erased_before_revision,4);
      assert.equal(count(f.registry,'recovery_account_erasure_denials'),1);
      assert.deepEqual(await runKindeAccountErasureAppStep(f.db,f.recoveryDb,intent,generation),{outcome:'application-complete'});
    } finally { f.close(); }
  }
});

void test('renewed ADK is distinct, generation-authenticated and issued once at the preserved CAS', async () => {
  const f=await fixture(renewalUid);
  const env={...f.env,CLOUD_ACCOUNT_KEK_V1:Buffer.alloc(32,83).toString('base64')};
  const keyRequest = async (cookie=f.cookie,csrf=f.csrf,path='/v1/cloud-key/sync') => {
    const response=await api.fetch(new Request(ORIGIN+path,{method:'POST',
      headers:{origin:ORIGIN,cookie,'x-csrf-token':csrf}}),env);
    return {status:response.status,body:await response.json()};
  };
  try {
    assert.equal((await call(f,'/v1/consent/initial',{body:acceptance})).status,200);
    const old=await keyRequest();
    assert.equal(old.status,200);
    assert.equal(old.body.consentRevision,1);
    const oldEnvelope=f.sqlite.prepare('SELECT * FROM cloud_account_keys').get();
    const before=f.sqlite.prepare('SELECT revision FROM sync_state').get().revision;
    assert.equal((await call(f,'/v1/consent/withdraw',{body:withdrawal})).status,200);
    const runner={...env,CF06_ERASURE_RUN_ENABLED:'enabled',CF06_RECOVERY_GENERATION:'2'};
    assert.deepEqual(await erasureWorker.scheduled({},runner),{outcome:'awaiting-keys'});
    f.sqlite.prepare("UPDATE health_erasure_jobs SET lease_until_ms=? WHERE uid=? AND status='processing'").run(Date.now()-1000,f.uid);
    assert.deepEqual(await erasureWorker.scheduled({},runner),{outcome:'complete',keyDisposition:'destroyed'});
    const terminal=f.sqlite.prepare('SELECT revision FROM sync_state').get().revision;
    assert.ok(terminal>=before);
    const terminalProof=f.sqlite.prepare('SELECT * FROM health_erasure_finalizations').get();
    const claims=await authClaims(f);
    await commitKindeHealthReacceptance(env,claims.body,newAcceptance,2);
    const session=await issueVerifiedSession(f.db,f.uid);
    const cookie=session.setCookies.map(x=>x.split(';')[0]).join('; ');
    const csrf=session.setCookies[1].split(';')[0].split('=')[1];
    const current=(await authClaims(f,'/v1/sync/control',cookie,csrf)).body;
    assert.equal(current.healthConsentRevision,3);
    await assert.rejects(releaseCloudAccountDataKey(f.db,env,current),/cloud-account-key-unavailable/);
    assert.equal((await keyRequest(cookie,csrf)).status,503);
    assert.equal(count(f.sqlite,'cloud_account_keys'),0);
    await recordVerifiedRenewedConsent(f.db,f.recoveryDb,f.uid,2);
    assert.equal((await keyRequest(cookie,csrf,'/v1/cloud-key/recovery-inspect')).status,503);
    assert.equal(count(f.sqlite,'cloud_account_keys'),0);
    assert.equal((await keyRequest()).status,401);
    const results=await Promise.all(Array.from({length:3},()=>keyRequest(cookie,csrf)));
    for(const result of results) {
      assert.equal(result.status,200);
      assert.equal(result.body.consentRevision,3);
      assert.equal(result.body.fenceEpoch,3);
      assert.equal(result.body.key,results[0].body.key);
    }
    assert.notEqual(results[0].body.key,old.body.key);
    assert.equal(count(f.sqlite,'cloud_account_keys'),1);
    assert.deepEqual(f.sqlite.prepare('SELECT consent_revision FROM cloud_key_issuance ORDER BY consent_revision').all().map(row=>row.consent_revision),[1,3]);
    assert.equal(f.sqlite.prepare('SELECT revision FROM sync_state').get().revision,terminal);
    assert.deepEqual(f.sqlite.prepare('SELECT * FROM health_erasure_finalizations').get(),terminalProof);
    const fresh=f.sqlite.prepare('SELECT * FROM cloud_account_keys').get();
    const envelope=row=>({uid:row.uid,format:row.format,version:row.version,keyVersion:row.key_version,iv:row.iv,ciphertext:row.ciphertext,tag:row.tag});
    await assert.rejects(unwrapCloudAccountDataKey(f.uid,envelope(oldEnvelope),env.CLOUD_ACCOUNT_KEK_V1,3));
    await assert.rejects(unwrapCloudAccountDataKey(f.uid,envelope(fresh),env.CLOUD_ACCOUNT_KEK_V1,1));
    const key=await unwrapCloudAccountDataKey(f.uid,envelope(fresh),env.CLOUD_ACCOUNT_KEK_V1,3);
    assert.equal(Buffer.from(key).toString('base64'),results[0].body.key);
    key.fill(0);
    const sync = async (path, body, sessionCookie=cookie, sessionCsrf=csrf) => {
      const response=await api.fetch(new Request(ORIGIN+'/v1/sync/'+path,{method:'POST',
        headers:{origin:ORIGIN,cookie:sessionCookie,'x-csrf-token':sessionCsrf,'content-type':'application/json'},
        body:JSON.stringify(body)}),env);
      return {status:response.status,body:await response.json()};
    };
    const control=await sync('control',{});
    assert.equal(control.status,200);
    assert.equal(control.body.revision,terminal);
    assert.deepEqual(control.body.replicas,{});
    const claim={mutationId:'renewed-mutation-0001',expectedRevision:terminal,expectedFenceEpoch:3,
      consentRevision:3,candidateReplicaId:'new-replica',currentReplica:null,checkpointClock:{}};
    assert.equal((await sync('replica/claim',{...claim,consentRevision:1,expectedFenceEpoch:1})).status,403);
    assert.equal((await sync('replica/claim',claim,f.cookie,f.csrf)).status,401);
    const registered=await sync('replica/claim',claim);
    assert.equal(registered.status,200);
    const {slot,replicaId,generation}=registered.body.replica;
    const replica={slot,replicaId,generation};
    const batch={batchId:'renewed-batch-00000001',expectedRevision:terminal+1,expectedFenceEpoch:3,consentRevision:3,
      replica,lastSeq:1,documents:[{path:'',document:{
        _schemaVersion:1,_sync:{protocolVersion:3,clock:{[slot]:1},fields:{},
          writer:{...replica,seq:1,consentRevision:3}},
        _sealed:{format:'thelogbook-cloud-document',version:1,nonce:'A'.repeat(32),ciphertext:'B'.repeat(48)}
      }}]};
    const saved=await sync('commit',batch);
    assert.equal(saved.status,200);
    assert.equal(f.sqlite.prepare('SELECT revision FROM sync_state').get().revision,terminal+2);
    assert.equal(count(f.sqlite,'sync_documents'),1);
    assert.equal((await sync('commit',batch)).body.replayed,true);
    assert.equal(count(f.sqlite,'sync_receipts'),1);
    // A corrupted same-generation primary proof must not use a matching
    // counter as a substitute for the independent acceptance digest.
    f.sqlite.exec('DROP TRIGGER health_consent_acceptance_immutable');
    f.sqlite.prepare('UPDATE health_consent_acceptances SET accepted_at_ms=accepted_at_ms-1 WHERE uid=? AND consent_revision=3').run(f.uid);
    assert.equal((await keyRequest(cookie,csrf)).status,503);
    assert.equal(count(f.sqlite,'cloud_account_keys'),1);
    assert.equal(count(f.sqlite,'cloud_key_issuance'),2);
  } finally {f.close();}
});

void test('renewed key issuance rejects a broken terminal CAS and cannot recreate a lost issued ADK', async () => {
  for(const failure of ['cas','lost-key','witness']) {
    const f=await fixture(renewalUid);
    try {
      await commitRenewal(f);
      await recordVerifiedRenewedConsent(f.db,f.recoveryDb,f.uid,2);
      const env={...f.env,CLOUD_ACCOUNT_KEK_V1:Buffer.alloc(32,83).toString('base64')};
      const session=await issueVerifiedSession(f.db,f.uid);
      const cookie=session.setCookies.map(x=>x.split(';')[0]).join('; ');
      const csrf=session.setCookies[1].split(';')[0].split('=')[1];
      const current=(await authClaims(f,'/v1/sync/control',cookie,csrf)).body;
      if(failure==='cas') {
        f.sqlite.exec('DROP TRIGGER sync_state_advance_requires_cloud_key');
        f.sqlite.prepare('UPDATE sync_state SET revision=revision+1 WHERE uid=?').run(f.uid);
      }
      if(failure==='lost-key') {
        const key=await releaseCloudAccountDataKey(f.db,env,current);
        key.fill(0);
        f.sqlite.exec('DROP TRIGGER cloud_key_erasure_only; DELETE FROM cloud_account_keys');
      }
      if(failure==='witness') f.registry.exec('DROP TRIGGER recovery_reacceptance_no_delete; DELETE FROM recovery_consent_reacceptances');
      await assert.rejects(releaseCloudAccountDataKey(f.db,env,current),/cloud-account-key-unavailable/);
      assert.equal(count(f.sqlite,'cloud_account_keys'),0);
      assert.equal(count(f.sqlite,'cloud_key_issuance'),failure==='lost-key'?1:0);
    } finally {f.close();}
  }
});

async function newBrowserSession(f) {
  const session=await issueVerifiedSession(f.db,f.uid);
  return {...f,cookie:session.setCookies.map(x=>x.split(';')[0]).join('; '),
    csrf:session.setCookies[1].split(';')[0].split('=')[1]};
}
async function finishCurrentErasure(f,env,revision,disposition) {
  const runner={...env,CF06_ERASURE_RUN_ENABLED:'enabled',
    CF06_RECOVERY_GENERATION:String(f.registry.prepare('SELECT generation FROM recovery_control').get().generation)};
  assert.deepEqual(await erasureWorker.scheduled({},runner),{outcome:'awaiting-keys'});
  f.sqlite.prepare("UPDATE health_erasure_jobs SET lease_until_ms=? WHERE uid=? AND consent_revision=? AND status='processing'")
    .run(Date.now()-1000,f.uid,revision);
  assert.deepEqual(await erasureWorker.scheduled({},runner),{outcome:'complete',keyDisposition:disposition});
}

void test('trusted consent HTTP lifecycle supports two successive renewals, fresh sessions and independent keys', async () => {
  const f=await fixture(renewalUid);
  const env={...f.env,CLOUD_ACCOUNT_KEK_V1:Buffer.alloc(32,23).toString('base64')};
  try {
    await finishFirstErasure(f);
    const review = () => reviewErasureContinuity({
      readApp: async sql => f.sqlite.prepare(sql).all(),
      readRecovery: async sql => f.registry.prepare(sql).all(),
    });
    const assertPaired = async expected => {
      const result = await review();
      assert.deepEqual(result.health, { agreement: expected, applicationOnly: 0,
        recoveryOnly: 0, stageDifference: 0 });
      assert.equal(result.operationalReadiness, 'not-attested');
      assert.ok(!JSON.stringify(result).includes(f.uid));
    };
    await assertPaired(1);
    let current=f;
    let previousKey;
    for(const terminal of [2,4]) {
      const expected=terminal+1;
      const decision={...newAcceptance,expectedRevision:terminal};
      assert.equal((await call(current,'/v1/consent/reaccept',{body:decision,csrf:'bad'})).status,403);
      assert.equal((await call(current,'/v1/consent/reaccept',{body:{...decision,expectedRevision:terminal+2}})).status,409);
      const accepted=await call(current,'/v1/consent/reaccept',{body:decision});
      assert.deepEqual(accepted,{status:200,body:{kind:'reauthentication-required'}});
      assert.equal((await call(current,'/v1/consent/status')).status,401);
      const previous=current;
      current=await newBrowserSession(f);
      assert.equal((await call(current,'/v1/consent/status',{csrf:''})).status,503);
      assert.equal(floor(f).consent_revision,terminal);
      const status=await call(current,'/v1/consent/status');
      assert.equal(status.status,200);
      assert.equal(status.body.revision,expected);
      assert.equal(status.body.status,'active');
      assert.equal(floor(f).consent_revision,expected);
      // A newer active floor must not hide an older finalized cutoff.
      await assertPaired(terminal / 2);
      const claims=await authClaims(f,'/v1/cloud-key/sync',current.cookie,current.csrf);
      assert.equal(claims.status,200);
      const key=await releaseCloudAccountDataKey(f.db,env,claims.body);
      if(previousKey) assert.notEqual(Buffer.from(key).toString('base64'),previousKey);
      previousKey=Buffer.from(key).toString('base64');
      key.fill(0);
      assert.equal((await call(previous,'/v1/consent/withdraw',{body:{...withdrawal,expectedRevision:expected}})).status,401);
      assert.equal((await call(current,'/v1/consent/withdraw',{body:withdrawal})).status,409);
      const erased=await call(current,'/v1/consent/withdraw',{body:{...withdrawal,expectedRevision:expected}});
      assert.equal(erased.status,200);
      assert.equal(erased.body.revision,expected);
      const pending=await call(current,'/v1/consent/status');
      assert.deepEqual(pending.body,{uid:f.uid,status:'withdrawn',revision:expected,fenceEpoch:status.body.fenceEpoch});
      await assertPaired(terminal / 2 + 1);
      await finishCurrentErasure(f,env,expected,'destroyed');
      const completed=await call(current,'/v1/consent/status');
      assert.deepEqual(completed.body,{uid:f.uid,status:'withdrawn',revision:expected+1,fenceEpoch:status.body.fenceEpoch+1});
      assert.equal(count(f.sqlite,'cloud_account_keys'),0);
      assert.equal(floor(f).erased_before_revision,expected+1);
      await assertPaired(terminal / 2 + 1);
    }
    assert.deepEqual(f.sqlite.prepare('SELECT consent_revision FROM health_consent_acceptances ORDER BY consent_revision').all().map(row=>row.consent_revision),[1,3,5]);
    assert.deepEqual(f.sqlite.prepare('SELECT consent_revision FROM health_erasure_finalizations ORDER BY consent_revision').all().map(row=>row.consent_revision),[1,3,5]);
    assert.equal(count(f.registry,'recovery_consent_reacceptances'),2);
    assert.equal(count(f.registry,'recovery_erasure_cutoffs'),3);
    // Model loss of one historical witness in a synthetic copy only. The
    // currently terminal floor is intact; the older loss must remain visible.
    f.registry.exec('DROP TRIGGER recovery_erasure_cutoff_no_delete; DELETE FROM recovery_erasure_cutoffs WHERE consent_revision=1');
    assert.deepEqual((await review()).health, { agreement: 2, applicationOnly: 1,
      recoveryOnly: 0, stageDifference: 0 });
  } finally {f.close();}
});

void test('fresh health withdrawal blocks an unpromoted renewal even after the Recovery pin changes', async () => {
  for(const generation of [2,4]) {
    const f=await fixture(renewalUid);
    try {
      await finishFirstErasure(f);
      assert.deepEqual(await call(f,'/v1/consent/reaccept',{body:newAcceptance}),
        {status:200,body:{kind:'reauthentication-required'}});
      const current=await newBrowserSession(f);
      if(generation===4) {
        f.registry.exec("UPDATE recovery_control SET mode='sealed',generation=3; UPDATE recovery_control SET mode='open',generation=4");
        assert.equal((await call(current,'/v1/consent/status')).status,503);
      }
      assert.equal(floor(f).consent_revision,2);
      assert.equal((await call(current,'/v1/consent/withdraw',{body:{...withdrawal,expectedRevision:3},csrf:'bad'})).status,403);
      assert.equal(count(f.registry,'recovery_consent_reacceptances'),0);
      const result=await call(current,'/v1/consent/withdraw',{body:{...withdrawal,expectedRevision:3}});
      assert.equal(result.status,200);
      assert.equal(result.body.revision,3);
      assert.equal(floor(f).status,'withdrawn');
      assert.equal(f.registry.prepare('SELECT target_status FROM recovery_consent_reacceptances').get().target_status,'blocked');
      assert.equal((await authClaims(f,'/v1/cloud-key/sync',current.cookie,current.csrf)).status,401);
      assert.equal(count(f.sqlite,'cloud_account_keys'),0);
      await finishCurrentErasure(f,f.env,3,'never-issued');
      assert.equal(floor(f).erased_before_revision,4);
      assert.equal((await call(current,'/v1/consent/status')).body.revision,4);
    } finally {f.close();}
  }
});
