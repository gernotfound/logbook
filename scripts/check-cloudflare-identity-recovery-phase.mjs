import assert from 'node:assert/strict';
import { verifyPrivateWorkerBindings } from './verify-cloudflare-api-provider.mjs';
import { verifyPrivateKindeWorker } from './verify-cloudflare-kinde-private-provider.mjs';
import { verifyPrivateErasureWorker } from './verify-cloudflare-erasure-provider.mjs';

const [phase, ...rest] = process.argv.slice(2);
assert.ok(phase && rest.length === 0,
  'usage: check-cloudflare-identity-recovery-phase.mjs inert|pinned|auth-gate-only|armed');
const admission = process.env.LOGBOOK_PUBLIC_FITNESS_ADMISSION;
assert.ok(!admission || admission === 'enabled', 'invalid public fitness admission expectation');
const shared = {
  account: process.env.CLOUDFLARE_ACCOUNT_ID,
  bearer: process.env.CLOUDFLARE_API_TOKEN,
  identityRecovery: { phase, generation: process.env.LOGBOOK_EXPECTED_RECOVERY_GENERATION },
};
await Promise.all([
  verifyPrivateWorkerBindings({ ...shared, publicFitnessAdmission: admission === 'enabled' }),
  verifyPrivateKindeWorker({ ...shared, requireConfiguredOAuth: true, publicFitnessAdmission: admission === 'enabled' }),
  ...(admission === 'enabled' ? [verifyPrivateErasureWorker({ account: shared.account, bearer: shared.bearer,
    generation: shared.identityRecovery.generation })] : []),
]);
console.log('Active AuthGate and Kinde HTTP verified for identity Recovery phase: ' + phase);
