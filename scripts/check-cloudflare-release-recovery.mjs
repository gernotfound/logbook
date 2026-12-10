import assert from 'node:assert/strict';
import publicFitnessCutover from '../config/public-fitness-cutover.json' with { type: 'json' };
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspectIdentityRecoveryPhase } from './check-cloudflare-recovery-phase-d1.mjs';
import { verifyPrivateWorkerBindings } from './verify-cloudflare-api-provider.mjs';
import { verifyPrivateKindeWorker } from './verify-cloudflare-kinde-private-provider.mjs';
import { erasureProviderReadbackDiagnostic } from './verify-cloudflare-erasure-provider.mjs';
import { verifyRecoveryPinAttestation } from './verify-cloudflare-recovery-pin-attestation.mjs';

export async function verifyReleaseRecovery({ target, beforeWorkerDeploy = false,
  env = process.env, request = fetch, fitnessEnabled = publicFitnessCutover.mode === 'fitness' }) {
  assert.ok(['api', 'kinde', 'frontend'].includes(target)
    && !(target === 'frontend' && beforeWorkerDeploy), 'invalid Recovery release check target');

  const {
    CLOUDFLARE_ACCOUNT_ID: account,
    CLOUDFLARE_API_TOKEN: deployToken,
    CLOUDFLARE_WORKERS_READ_TOKEN: workerToken,
    CLOUDFLARE_D1_READ_TOKEN: d1ReadToken,
    LOGBOOK_RECOVERY_RELEASE_GENERATION: generation,
    LOGBOOK_RECOVERY_RELEASE_PIN_ATTESTATION: signedPin,
    LOGBOOK_RECOVERY_PIN_TRUSTED_SPKI: trustedSpkiBase64,
    LOGBOOK_RECOVERY_MINIMUM_GENERATION: minimumGeneration,
    LOGBOOK_PUBLIC_FITNESS_ADMISSION: admission,
  } = env;
  const hasPinConfiguration = Boolean(generation || signedPin || trustedSpkiBase64
    || minimumGeneration);

  assert.ok(!admission || admission === 'enabled', 'invalid public fitness admission expectation');
  const publicFitnessAdmission = admission === 'enabled';
  assert.ok(typeof fitnessEnabled === 'boolean', 'invalid public fitness release mode');
  assert.ok(target !== 'frontend' || !fitnessEnabled || publicFitnessAdmission,
    'fitness frontend requires active public account admission');
  assert.ok(!publicFitnessAdmission || hasPinConfiguration,
    'public fitness admission requires independently signed Recovery configuration');

  // The existing sealed deployment path can run before the independent
  // read-only credentials are provisioned. Any configured Recovery input
  // selects the combined gate. Missing inputs must never fall back to Workers-only.
  if (!hasPinConfiguration && !workerToken && !d1ReadToken) {
    const shared = { account, bearer: deployToken, request };
    if (target !== 'api') {
      await verifyPrivateKindeWorker({ ...shared, requireConfiguredOAuth: true,
        allowPriorDb: beforeWorkerDeploy });
    }
    if (target !== 'kinde') {
      await verifyPrivateWorkerBindings({ ...shared, allowPriorPair: beforeWorkerDeploy });
    }
    return { phase: 'inert', readback: 'workers-only' };
  }

  assert.ok(workerToken && d1ReadToken && workerToken !== d1ReadToken
    && workerToken !== deployToken && d1ReadToken !== deployToken,
  'Recovery release requires distinct Worker and D1 read-only credentials');
  if (hasPinConfiguration) {
    assert.ok(generation && signedPin && trustedSpkiBase64 && minimumGeneration,
      'incomplete signed Recovery release pin configuration');
    let attestation;
    try {
      attestation = JSON.parse(signedPin);
    } catch {
      throw new Error('invalid signed Recovery release pin document');
    }
    verifyRecoveryPinAttestation({
      attestation, trustedSpkiBase64, expectedGeneration: generation,
      // The independent monotonic floor must never be inferred from the
      // signed pin or its expected generation: both can be replayed together.
      minimumGeneration,
    });
  }

  // Partial rollout is checked by the separate, operator-driven readback.
  // Normal release must see the exact sealed baseline or both guards armed.
  const result = await inspectIdentityRecoveryPhase({
    account, workerToken, d1ReadToken, request,
    phase: hasPinConfiguration ? 'armed' : 'inert',
    generation: hasPinConfiguration ? generation : undefined,
    allowPriorApiLegal: target === 'api' && beforeWorkerDeploy,
    publicFitnessAdmission,
  });
  return { phase: result.phase, readback: 'recovery-d1-and-workers' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [target, option, ...rest] = process.argv.slice(2);
  assert.ok(rest.length === 0 && (option === undefined || option === '--before-worker-deploy'),
    'usage: check-cloudflare-release-recovery.mjs api|kinde|frontend [--before-worker-deploy]');
  try {
    const result = await verifyReleaseRecovery({
      target, beforeWorkerDeploy: option === '--before-worker-deploy',
    });
    console.log('Cloudflare release readback verified: ' + result.phase + ' (' + result.readback + ')');
  } catch (error) {
    // Only the erasure verifier's typed categorical diagnostic is safe.
    const diagnostic = erasureProviderReadbackDiagnostic(error);
    console.error('Cloudflare release readback failed: check Recovery pin evidence, credentials and active bindings'
      + (diagnostic ? ' (' + diagnostic + ')' : ''));
    process.exitCode = 1;
  }
}
