import { applyIsolatedE2eEnvironment } from './e2e-environment.mjs';
import { buildSharedE2eBundles, verifySharedE2eBundles } from './e2e-bundles.mjs';

// Isolate before Vite so the shared CI bundles match the historical E2E build.
applyIsolatedE2eEnvironment();

if (process.argv.includes('--verify')) {
  await verifySharedE2eBundles({
    expectedSha: process.env.EXPECTED_SHA,
    needsUpgradeBundle: true,
    needsOnlineUpgradeBundle: true,
  });
} else {
  await buildSharedE2eBundles({ expectedSha: process.env.EXPECTED_SHA });
}
