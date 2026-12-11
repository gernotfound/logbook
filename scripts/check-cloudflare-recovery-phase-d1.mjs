import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyPrivateWorkerBindings } from './verify-cloudflare-api-provider.mjs';
import { verifyPrivateKindeWorker } from './verify-cloudflare-kinde-private-provider.mjs';
import { verifyPrivateErasureWorker } from './verify-cloudflare-erasure-provider.mjs';
import { expectedIdentityRecoveryBindings } from './verify-cloudflare-identity-recovery.mjs';
import { verifyRecoveryPinAttestation } from './verify-cloudflare-recovery-pin-attestation.mjs';
import { reviewErasureContinuity } from './review-cloudflare-erasure-continuity.mjs';

const RECOVERY_DB_ID = 'b06447f8-47f2-476e-9772-332af43f1c29';
const APP_DB_ID = '347ead53-e44d-4507-8c8f-94d1d3bf1fd5';
export const INACTIVITY_CONTROL_SQL = 'SELECT singleton,mode,generation FROM kinde_inactivity_control WHERE singleton=1';
// A stable control row alone misses owner/cutoff/deny writes that do not bump
// the Recovery generation. These aggregates are a bounded-readback witness,
// not an authenticated history or a cross-D1 snapshot.
export const CONTROL_SQL = `SELECT c.singleton,c.mode,c.generation,
  (SELECT COUNT(*) FROM recovery_owner_fences) AS owners,
  (SELECT COALESCE(SUM(change_seq),0) FROM recovery_owner_fences) AS ownerChangeSeq,
  (SELECT COUNT(*) FROM recovery_erasure_cutoffs) AS cutoffs,
  (SELECT COUNT(*) FROM recovery_erasure_cutoffs WHERE finalized=1) AS finalizedCutoffs,
  (SELECT COUNT(*) FROM recovery_account_erasure_denials) AS denials
  FROM recovery_control c WHERE c.singleton=1`;

function validatedControl(rows) {
  assert.ok(Array.isArray(rows) && rows.length === 1,
    'Recovery phase readback requires exactly one control row');
  const control = rows[0];
  assert.equal(control?.singleton, 1, 'Recovery phase singleton mismatch');
  assert.ok(control.mode === 'sealed' || control.mode === 'open',
    'Recovery phase mode invalid');
  assert.ok(Number.isSafeInteger(control.generation) && control.generation >= 1,
    'Recovery phase generation invalid');
  for (const key of ['owners', 'ownerChangeSeq', 'cutoffs', 'finalizedCutoffs', 'denials']) {
    assert.ok(Number.isSafeInteger(control[key]) && control[key] >= 0,
      'Recovery phase witness invalid: ' + key);
  }
  assert.ok(control.ownerChangeSeq >= control.owners && control.finalizedCutoffs <= control.cutoffs,
    'Recovery phase witness inconsistent');
  return { singleton: control.singleton, mode: control.mode,
    generation: control.generation, owners: control.owners,
    ownerChangeSeq: control.ownerChangeSeq, cutoffs: control.cutoffs,
    finalizedCutoffs: control.finalizedCutoffs, denials: control.denials };
}

export function verifyRecoveryPhaseControl({ before, after, phase, generation }) {
  // The generation is supplied independently by the operator. Do not fetch a
  // new expected pin from the same D1 that could have been rolled back.
  expectedIdentityRecoveryBindings({ phase, generation }, 'auth-gate');
  const first = validatedControl(before);
  const last = validatedControl(after);
  assert.deepEqual(last, first,
    'Recovery phase control changed during Worker readback');
  if (phase === 'inert') {
    assert.equal(first.mode, 'sealed', 'inert Recovery must remain sealed');
    assert.equal(first.generation, 1,
      'inert Recovery baseline no longer at first generation');
    // Generation 1 is the untouched pre-enforcement baseline, not a
    // legitimate sealed registry containing decisions from another lifecycle.
    assert.ok(first.owners === 0 && first.ownerChangeSeq === 0
      && first.cutoffs === 0 && first.finalizedCutoffs === 0 && first.denials === 0,
    'inert Recovery baseline contains decisions; STOP');
  } else {
    assert.equal(first.mode, 'open', 'Recovery phase requires an open register');
    assert.ok(first.generation >= 2,
      'opening Recovery must advance the sealed generation');
    assert.equal(first.generation, Number(generation),
      'Recovery generation differs from the independently supplied expectation');
  }
  return {
    result: 'consistent-identity-recovery-readback-only',
    phase, generation: first.generation, recoveryMode: first.mode,
    operationalReadiness: 'not-attested',
    limitations: ['external-pin-authenticity', 'cross-D1-atomicity',
      'aggregate-witness-not-complete-history', 'interleaved-ABA-changes',
      'independent-backup', 'cold-restore', 'fitness-integration-and-GO'],
  };
}

export async function inspectIdentityRecoveryPhase({
  account, workerToken, d1ReadToken, phase, generation, allowPriorApiLegal = false,
  publicFitnessAdmission = false, reviewDecisions = false,
  request = fetch, verifyApi = verifyPrivateWorkerBindings,
  verifyKinde = verifyPrivateKindeWorker, verifyErasure = verifyPrivateErasureWorker,
}) {
  expectedIdentityRecoveryBindings({ phase, generation }, 'auth-gate');
  assert.ok(typeof publicFitnessAdmission === 'boolean'
    && (!publicFitnessAdmission || phase === 'armed'),
    'public fitness admission requires armed Recovery');
  assert.ok(typeof reviewDecisions === 'boolean' && (!reviewDecisions || phase === 'armed'),
    'decision review requires armed Recovery');
  assert.match(account ?? '', /^[a-f0-9]{32}$/, 'invalid Cloudflare account');
  assert.ok(typeof workerToken === 'string' && workerToken.length > 0,
    'missing Workers read-only token');
  assert.ok(typeof d1ReadToken === 'string' && d1ReadToken.length > 0,
    'missing D1 read-only token');
  assert.notEqual(workerToken, d1ReadToken,
    'Recovery phase requires distinct Worker and D1 credentials');
  const base = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/d1/database/';

  async function readRows(databaseId, sql) {
    const response = await request(base + databaseId + '/query', {
      method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer ' + d1ReadToken,
        'Content-Type': 'application/json' },
      body: JSON.stringify({ sql }),
      signal: AbortSignal.timeout(10000),
    });
    assert.ok(response.ok, 'Recovery phase D1 readback HTTP ' + response.status);
    const payload = await response.json();
    assert.equal(payload?.success, true, 'Recovery phase D1 query rejected');
    assert.ok(Array.isArray(payload.result) && payload.result.length === 1
      && payload.result[0]?.success === true
      && Array.isArray(payload.result[0]?.results),
    'Recovery phase D1 result malformed');
    return payload.result[0].results;
  }

  async function readInactivityControl() {
    const rows = await readRows(APP_DB_ID, INACTIVITY_CONTROL_SQL);
    assert.ok(rows.length === 1 && rows[0]?.singleton === 1 && rows[0].mode === 'enabled'
      && Number.isSafeInteger(rows[0].generation) && rows[0].generation >= 2,
    'public fitness requires an enabled inactivity policy on application D1');
    return { generation: rows[0].generation };
  }

  const before = await readRows(RECOVERY_DB_ID, CONTROL_SQL);
  const policyBefore = publicFitnessAdmission ? await readInactivityControl() : null;
  // Do not read Worker bindings from a deployment configuration alone:
  // both existing verifiers attest active versions and private routes.
  const identityRecovery = { phase, generation };
  await Promise.all([
    verifyApi({ account, bearer: workerToken, identityRecovery, request,
      allowPriorLegal: allowPriorApiLegal, publicFitnessAdmission }),
    verifyKinde({ account, bearer: workerToken, identityRecovery,
      requireConfiguredOAuth: true, request, publicFitnessAdmission }),
    // Reconcile first provisioning through the ordinary read-only release
    // path; never recreate a runner to repeat a failed readback.
    ...(phase === 'inert' || publicFitnessAdmission
      ? [verifyErasure({ account, bearer: workerToken,
        generation: publicFitnessAdmission ? generation : undefined, request })] : []),
  ]);
  if (publicFitnessAdmission) {
    assert.deepEqual(await readInactivityControl(), policyBefore,
      'inactivity policy changed during Worker readback');
  }
  const decisions = reviewDecisions ? await reviewErasureContinuity({
    readApp: sql => readRows(APP_DB_ID, sql),
    readRecovery: sql => readRows(RECOVERY_DB_ID, sql),
  }) : null;
  const after = await readRows(RECOVERY_DB_ID, CONTROL_SQL);
  return { ...verifyRecoveryPhaseControl({ before, after, phase, generation }),
    ...(decisions ? { decisions } : {}) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [phase, ...rest] = process.argv.slice(2);
  const reviewDecisions = rest.length === 1 && rest[0] === '--review-decisions';
  assert.ok(phase && (rest.length === 0 || (phase === 'armed' && reviewDecisions)),
    'usage: check-cloudflare-recovery-phase-d1.mjs inert|pinned|auth-gate-only|armed [--review-decisions]');
  Promise.resolve().then(() => {
    if (phase !== 'inert') {
      // An operator-supplied generation string is not proof of provenance.
      // Refuse to query Workers/D1 in open phases until the offline signature
      // and the independently kept monotone floor both validate.
      const evidencePath = process.env.LOGBOOK_RECOVERY_PIN_ATTESTATION_FILE;
      assert.ok(typeof evidencePath === 'string' && evidencePath.length > 0,
        'missing independent Recovery pin attestation path');
      const attestation = JSON.parse(readFileSync(evidencePath, 'utf8'));
      verifyRecoveryPinAttestation({
        attestation,
        trustedSpkiBase64: process.env.LOGBOOK_RECOVERY_PIN_TRUSTED_SPKI,
        minimumGeneration: process.env.LOGBOOK_RECOVERY_MINIMUM_GENERATION,
        expectedGeneration: process.env.LOGBOOK_EXPECTED_RECOVERY_GENERATION,
      });
    }
    const admission = process.env.LOGBOOK_PUBLIC_FITNESS_ADMISSION;
    assert.ok(!admission || admission === 'enabled', 'invalid public fitness admission expectation');
    return inspectIdentityRecoveryPhase({
      account: process.env.CLOUDFLARE_ACCOUNT_ID,
      workerToken: process.env.CLOUDFLARE_API_TOKEN,
      d1ReadToken: process.env.CLOUDFLARE_D1_READ_TOKEN,
      phase, generation: process.env.LOGBOOK_EXPECTED_RECOVERY_GENERATION,
      publicFitnessAdmission: admission === 'enabled', reviewDecisions,
    });
  }).then(value => console.log(JSON.stringify(value)), () => {
    console.error('Recovery D1/Worker phase or external pin evidence mismatch: STOP, no rollout attested');
    process.exitCode = 1;
  });
}
