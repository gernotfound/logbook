import assert from 'node:assert/strict';
import { test } from 'node:test';
import apiWorker from './retired-document-api-fixture.mjs';
import { acceptance, withdrawal, fixture, request, call, count } from './cf05-consent-fixture.mjs';

void test('unbound, aliased or sealed independent consent registry cannot start first consent', async () => {
  const f = await fixture();
  try {
    for (const RECOVERY_DB of [undefined, f.db]) {
      f.env.RECOVERY_DB = RECOVERY_DB;
      assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 503);
    }
    f.env.RECOVERY_DB = f.recoveryDb;
    f.registry.exec("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1");
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 503);
    assert.equal(count(f.registry, 'recovery_owner_fences'), 0);
    assert.equal(count(f.sqlite, 'health_consent_acceptances'), 0);
  } finally { f.close(); }
});

void test('lost first-consent batch response can be confirmed from both committed stores', async () => {
  const f = await fixture();
  try {
    const batch = f.db.batch.bind(f.db);
    f.db.batch = async statements => {
      await batch(statements);
      throw new Error('synthetic lost response after SQL commit');
    };
    const accepted = await call(f, '/v1/consent/initial', { body: acceptance });
    assert.equal(accepted.status, 200);
    assert.equal(count(f.sqlite, 'health_consent_acceptances'), 1);
    assert.equal(f.registry.prepare('SELECT status FROM recovery_owner_fences').get().status, 'active');
  } finally { f.close(); }
});

void test('status reconciles a stranded first consent only with verified session CSRF', async () => {
  const f = await fixture();
  try {
    f.registry.exec(`CREATE TRIGGER synthetic_no_promote BEFORE UPDATE ON recovery_owner_fences
      WHEN NEW.status='active' BEGIN SELECT RAISE(ABORT, 'unavailable'); END`);
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 503);
    assert.equal(count(f.sqlite, 'health_consent_acceptances'), 1);
    assert.equal(f.registry.prepare('SELECT status FROM recovery_owner_fences').get().status, 'pending');
    assert.equal((await apiWorker.fetch(request('/v1/sync/control', f, { body: {} }), f.env)).status, 503);
    f.registry.exec('DROP TRIGGER synthetic_no_promote');
    assert.equal((await call(f, '/v1/consent/status', { csrf: '' })).status, 503);
    assert.equal(f.registry.prepare('SELECT status FROM recovery_owner_fences').get().status, 'pending');
    assert.equal((await call(f, '/v1/consent/status')).body.status, 'active');
    assert.equal((await call(f, '/v1/consent/status')).body.status, 'active');
    assert.equal(f.registry.prepare('SELECT change_seq FROM recovery_owner_fences').get().change_seq, 2);
    assert.equal(count(f.sqlite, 'health_consent_acceptances'), 1);
  } finally { f.close(); }
});

void test('withdrawal denies a stranded first consent without ever promoting it to active', async () => {
  const f = await fixture();
  try {
    f.registry.exec(`CREATE TRIGGER synthetic_no_promote BEFORE UPDATE ON recovery_owner_fences
      WHEN NEW.status='active' BEGIN SELECT RAISE(ABORT, 'unavailable'); END`);
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 503);
    assert.equal((await call(f, '/v1/consent/withdraw', { body: withdrawal })).status, 200);
    assert.deepEqual({ ...f.registry.prepare(
      'SELECT status,consent_revision,change_seq FROM recovery_owner_fences WHERE uid=?',
    ).get(f.uid) }, { status: 'withdrawn', consent_revision: 1, change_seq: 3 });
    f.registry.exec('DROP TRIGGER synthetic_no_promote');
    assert.equal((await call(f, '/v1/consent/status')).body.status, 'withdrawn');
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 409);
  } finally { f.close(); }
});

function reopenRegistry(f) {
  f.registry.exec("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1");
  f.registry.exec("UPDATE recovery_control SET mode='open',generation=4 WHERE singleton=1");
}

void test('CF-08 reopening Recovery between independent enrollment and first consent SQL blocks the old grant', async () => {
  const f = await fixture();
  try {
    let reopened = false;
    f.env.RECOVERY_DB = {
      withSession(mode) {
        const session = f.recoveryDb.withSession(mode);
        return {
          prepare(sql) {
            if (!reopened && sql === 'SELECT mode, generation FROM recovery_control WHERE singleton = 1'
              && count(f.registry, 'recovery_owner_fences') === 1) {
              reopenRegistry(f);
              reopened = true;
            }
            return session.prepare(sql);
          },
        };
      },
    };
    const denied = await call(f, '/v1/consent/initial', { body: acceptance });
    assert.equal(reopened, true);
    assert.equal(denied.status, 503);
    assert.equal(count(f.sqlite, 'health_consent_acceptances'), 0);
    assert.equal(f.registry.prepare('SELECT status FROM recovery_owner_fences').get().status, 'pending');
    f.env.RECOVERY_DB = f.recoveryDb;
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 200);
  } finally { f.close(); }
});

void test('CF-08 reopening after a committed initial consent preserves the proof without promoting it in the old request', async () => {
  const f = await fixture();
  try {
    const batch = f.db.batch.bind(f.db);
    let reopened = false;
    f.db.batch = async statements => {
      const result = await batch(statements);
      if (!reopened) {
        reopenRegistry(f);
        reopened = true;
      }
      return result;
    };
    const denied = await call(f, '/v1/consent/initial', { body: acceptance });
    assert.equal(reopened, true);
    assert.equal(denied.status, 503);
    assert.equal(count(f.sqlite, 'health_consent_acceptances'), 1);
    assert.equal(f.registry.prepare('SELECT status FROM recovery_owner_fences').get().status, 'pending');
    assert.equal((await call(f, '/v1/consent/status')).body.status, 'active');
    assert.equal(count(f.sqlite, 'health_consent_acceptances'), 1);
  } finally { f.close(); }
});

void test('CF-08 active status cannot publish an old consent proof across Recovery generations', async () => {
  const f = await fixture();
  try {
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 200);
    let proofs = 0;
    f.env.RECOVERY_DB = {
      withSession(mode) {
        const session = f.recoveryDb.withSession(mode);
        return {
          prepare(sql) {
            if (sql.includes('LEFT JOIN recovery_owner_fences') && ++proofs === 2) reopenRegistry(f);
            return session.prepare(sql);
          },
        };
      },
    };
    const denied = await call(f, '/v1/consent/status');
    assert.equal(proofs, 2);
    assert.equal(denied.status, 503);
    assert.equal('acceptedAt' in denied.body, false);
    assert.equal(count(f.sqlite, 'health_consent_acceptances'), 1);
  } finally { f.close(); }
});

void test('CF-08 sealed Recovery refuses new withdrawal decisions and job creation', async () => {
  const f = await fixture();
  try {
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 200);
    f.registry.exec("UPDATE recovery_control SET mode='sealed',generation=3 WHERE singleton=1");
    assert.equal((await call(f, '/v1/consent/withdraw', { body: withdrawal })).status, 503);
    assert.equal(count(f.sqlite, 'health_erasure_jobs'), 0);
    assert.equal(f.sqlite.prepare('SELECT status FROM sync_subjects').get().status, 'active');
    assert.equal(f.registry.prepare('SELECT status FROM recovery_owner_fences').get().status, 'active');
  } finally { f.close(); }
});

void test('CF-08 a withdrawal cannot cross seal/reopen at a decision, job or receipt boundary', async () => {
  for (const stage of ['before-deny', 'after-deny', 'after-job', 'after-promotion', 'before-receipt']) {
    const f = await fixture();
    try {
      assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 200);
      let interrupted = false;
      const reopen = () => {
        assert.equal(interrupted, false, stage);
        interrupted = true;
        reopenRegistry(f);
      };
      // Execute the real statements; inspect committed state independently.
      const withRecoverySession = f.recoveryDb.withSession.bind(f.recoveryDb);
      f.env.RECOVERY_DB = { withSession(mode) {
        const session = withRecoverySession(mode);
        return { prepare(sql) {
          const statement = session.prepare(sql);
          if (!sql.includes('UPDATE recovery_owner_fences SET')) return statement;
          return { bind(...args) {
            const bound = statement.bind(...args);
            return { async first() {
              if (stage === 'before-deny' && args[0] === 'blocked' && !interrupted) reopen();
              const row = await bound.first();
              if (!interrupted && ((stage === 'after-deny' && args[0] === 'blocked')
                || (stage === 'after-promotion' && args[0] === 'withdrawn'))) {
                assert.equal(row?.uid, f.uid);
                reopen();
              }
              return row;
            } };
          } };
        } };
      } };
      const prepare = f.db.prepare.bind(f.db);
      f.db.prepare = sql => {
        const statement = prepare(sql);
        if (stage === 'after-job' && sql.includes('INSERT INTO health_erasure_jobs')) {
          return { bind(...args) {
            const bound = statement.bind(...args);
            return { async run() {
              const result = await bound.run();
              assert.equal(result.meta.changes, 1);
              reopen();
              return result;
            } };
          } };
        }
        if (stage === 'before-receipt' && sql.includes('SELECT j.status, j.requested_at_ms')) {
          return { bind(...args) {
            const bound = statement.bind(...args);
            return { async first() {
              const row = await bound.first();
              const floor = f.registry.prepare('SELECT status FROM recovery_owner_fences').get().status;
              if (!interrupted && floor === 'withdrawn') {
                assert.equal(row?.status, 'pending');
                reopen();
              }
              return row;
            } };
          } };
        }
        return statement;
      };
      const denied = await call(f, '/v1/consent/withdraw', { body: withdrawal });
      assert.equal(interrupted, true, stage);
      assert.equal(denied.status, 503, stage);
      assert.equal('deletionStatus' in denied.body, false, stage);
      const expectedJobs = ['before-deny', 'after-deny'].includes(stage) ? 0 : 1;
      assert.equal(count(f.sqlite, 'health_erasure_jobs'), expectedJobs, stage);
      assert.equal(f.sqlite.prepare('SELECT status FROM sync_subjects').get().status, 'withdrawn', stage);
      const floor = f.registry.prepare('SELECT status FROM recovery_owner_fences').get().status;
      assert.equal(floor, stage === 'before-deny' ? 'active'
        : ['after-promotion', 'before-receipt'].includes(stage) ? 'withdrawn' : 'blocked', stage);
      f.env.RECOVERY_DB = f.recoveryDb;
      f.db.prepare = prepare;
      // A fresh authorized server call may reconcile a durable decision in
      // the new generation; the browser never auto-replays an ambiguous POST.
      const resumed = await call(f, '/v1/consent/withdraw', { body: withdrawal });
      assert.equal(resumed.status, 200, stage);
      assert.equal(count(f.sqlite, 'health_erasure_jobs'), 1, stage);
      assert.equal(f.registry.prepare('SELECT status FROM recovery_owner_fences').get().status, 'withdrawn', stage);
    } finally { f.close(); }
  }
});

void test('CF-08 lost withdrawal response requires the job and independent deny on the read-only status path', async () => {
  const f = await fixture();
  const stale = await fixture();
  try {
    assert.equal((await call(f, '/v1/consent/initial', { body: acceptance })).status, 200);
    assert.equal((await call(stale, '/v1/consent/initial', { body: acceptance })).status, 200);
    f.registry.exec(`CREATE TRIGGER synthetic_no_withdrawal_promotion BEFORE UPDATE ON recovery_owner_fences
      WHEN NEW.status='withdrawn' BEGIN SELECT RAISE(ABORT, 'unavailable'); END`);
    assert.equal((await call(f, '/v1/consent/withdraw', { body: withdrawal })).status, 503);
    assert.equal(count(f.sqlite, 'health_erasure_jobs'), 1);
    const before = f.registry.prepare('SELECT status,change_seq FROM recovery_owner_fences').get();
    assert.equal(before.status, 'blocked');
    assert.equal((await call(f, '/v1/consent/status')).body.status, 'withdrawn');
    assert.deepEqual(f.registry.prepare('SELECT status,change_seq FROM recovery_owner_fences').get(), before);
    // The earlier independent image has the same generation but no deny.
    f.env.RECOVERY_DB = stale.recoveryDb;
    const rejected = await call(f, '/v1/consent/status');
    assert.equal(rejected.status, 503);
    assert.equal('revision' in rejected.body, false);
    assert.equal(count(f.sqlite, 'health_erasure_jobs'), 1);
    f.env.RECOVERY_DB = f.recoveryDb;
    f.registry.exec('DROP TRIGGER synthetic_no_withdrawal_promotion');
    assert.equal((await call(f, '/v1/consent/withdraw', { body: withdrawal })).status, 200);
    assert.equal((await call(f, '/v1/consent/status')).body.status, 'withdrawn');
  } finally { stale.close(); f.close(); }
});
