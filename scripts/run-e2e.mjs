import { build, preview } from 'vite';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateIcons } from './resize_icons.mjs';
import { applyIsolatedE2eEnvironment } from './e2e-environment.mjs';
import { e2eShardEnvironment, withSafariCIWorkers, needsAlternatePwaBuild, needsOnlinePwaBuild } from './e2e-safari-workers.mjs';
import {
  E2E_NEXT_DIR,
  E2E_P4_NEXT_DIR,
  E2E_P4_PREVIOUS_DIR,
  e2eReleaseVersions,
  takeReuseBundlesFlag,
  verifySharedE2eBundles,
} from './e2e-bundles.mjs';

const require = createRequire(import.meta.url);
const { reuse, playwrightArgs } = takeReuseBundlesFlag(process.argv.slice(2));
// Suppress inherited VITE_*, secrets and deployment flags before Vite runs.
applyIsolatedE2eEnvironment();

const versions = e2eReleaseVersions();
const nextVersion = versions.next;
const servers = [];
let nextDirectory;
let onlineDirectory;
let ownsTemporaryBundles = false;
Object.assign(process.env, e2eShardEnvironment(playwrightArgs));
// Build only the real-SW journeys selected in this exact Playwright shard.
// Inferring shard membership from filenames or a historical count is unsafe.
const playwrightList = execFileSync(process.execPath, [
  require.resolve('@playwright/test/cli'), 'test', ...playwrightArgs, '--list',
], { encoding: 'utf8', env: process.env });
const needsUpgradeBundle = needsAlternatePwaBuild(playwrightArgs, playwrightList);
const needsOnlineUpgradeBundle = needsOnlinePwaBuild(playwrightList);
const origin = server => {
  const address = server.httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Preview address unavailable');
  return `http://127.0.0.1:${address.port}`;
};
try {
  if (reuse) {
    // CI shards must consume the same-run exact-SHA artifact. A missing or
    // mismatched bundle fails closed; rebuilding here would hide the handoff.
    await verifySharedE2eBundles({
      expectedSha: process.env.EXPECTED_SHA,
      needsUpgradeBundle,
      needsOnlineUpgradeBundle,
    });
    nextDirectory = E2E_NEXT_DIR;
    onlineDirectory = needsOnlineUpgradeBundle ? 'e2e-pwa-bundles' : undefined;
  } else {
    ownsTemporaryBundles = true;
    nextDirectory = await mkdtemp(join(tmpdir(), 'logbook-e2e-next-'));
    await generateIcons();
    await build({ envDir: false });
    // Two genuine production bundles generate distinct precache manifests.
    // Both builds use the same test configuration and different release labels.
    // Preview servers are local; the alternate bundle never replaces dist/.
    if (needsUpgradeBundle) {
      await build({
        envDir: false,
        define: { __APP_VERSION__: JSON.stringify(nextVersion) },
        build: { outDir: nextDirectory, emptyOutDir: true },
      });
    }
  }
  servers.push(await preview({ preview: { host: '127.0.0.1', port: 0, strictPort: true } }));
  if (needsUpgradeBundle) {
    servers.push(await preview({
      build: { outDir: nextDirectory },
      preview: { host: '127.0.0.1', port: 0, strictPort: true },
    }));
  }
  let onlineAssets = {};
  if (needsOnlineUpgradeBundle) {
    if (!reuse) {
      onlineDirectory = await mkdtemp(join(tmpdir(), 'logbook-e2e-p4-'));
    }
    for (const [label, suffix] of [['previous', 'PREVIOUS'], ['next', 'NEXT']]) {
      const directory = reuse
        ? (label === 'previous' ? E2E_P4_PREVIOUS_DIR : E2E_P4_NEXT_DIR)
        : join(onlineDirectory, label);
      const version = label === 'previous' ? versions.p4Previous : versions.p4Next;
      if (!reuse) {
        await build({ envDir: false,
          define: { __APP_VERSION__: JSON.stringify(version) },
          build: { outDir: directory, emptyOutDir: true },
        });
      }
      const server = await preview({ build: { outDir: directory }, preview: { host: '127.0.0.1', port: 0, strictPort: true } });
      servers.push(server);
      onlineAssets['LOGBOOK_E2E_P4_' + suffix + '_URL'] = origin(server);
      onlineAssets['LOGBOOK_E2E_P4_' + suffix + '_VERSION'] = version;
    }
  }
  process.exitCode = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [require.resolve('@playwright/test/cli'), 'test', ...withSafariCIWorkers(playwrightArgs, Boolean(process.env.CI))], {
      stdio: 'inherit',
      windowsHide: true,
      env: {
        ...process.env,
        LOGBOOK_TEST_URL: origin(servers[0]),
        ...onlineAssets,
        ...(needsUpgradeBundle ? {
          LOGBOOK_E2E_NEXT_URL: origin(servers[1]),
          LOGBOOK_E2E_NEXT_VERSION: nextVersion,
        } : {}),
      },
    });
    child.once('error', reject);
    child.once('exit', code => resolve(code ?? 1));
  });
} finally {
  // Own the servers in this process: Playwright's Windows taskkill fallback can hang in sandboxes.
  try {
    await Promise.all(servers.map(server => new Promise((resolve, reject) => {
      server.httpServer.close(error => error ? reject(error) : resolve());
      server.httpServer.closeAllConnections();
    })));
  } finally {
    if (ownsTemporaryBundles && nextDirectory) {
      await rm(nextDirectory, { recursive: true, force: true });
    }
    if (ownsTemporaryBundles && onlineDirectory) {
      await rm(onlineDirectory, { recursive: true, force: true });
    }
  }
}
