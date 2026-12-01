import { build, preview } from 'vite';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateIcons } from './resize_icons.mjs';
import { createIsolatedE2eEnvironment } from './e2e-environment.mjs';
import { withSafariCIWorkers, needsAlternatePwaBuild } from './e2e-safari-workers.mjs';

const require = createRequire(import.meta.url);
// Suppress inherited VITE_*, secrets and deployment flags before Vite runs.
const safeEnvironment = createIsolatedE2eEnvironment(process.env);
for (const key of Object.keys(process.env)) {
  if (!(key in safeEnvironment)) delete process.env[key];
}
Object.assign(process.env, safeEnvironment);

const nextDirectory = await mkdtemp(join(tmpdir(), 'logbook-e2e-next-'));
const servers = [];
const nextVersion = `${require('../package.json').version}-e2e-next`;
const playwrightArgs = process.argv.slice(2);
let selectedTests = null;
if (needsAlternatePwaBuild(playwrightArgs)) {
  const listing = spawnSync(process.execPath, [
    require.resolve('@playwright/test/cli'), 'test', '--list', ...playwrightArgs,
  ], {
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  // When listing fails, the alternate build remains mandatory; the actual
  // Playwright invocation will still report invalid flags or discovery errors.
  if (!listing.error && listing.status === 0) selectedTests = listing.stdout;
}
const needsUpgradeBundle = needsAlternatePwaBuild(playwrightArgs, selectedTests);
const origin = server => {
  const address = server.httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Preview address unavailable');
  return `http://127.0.0.1:${address.port}`;
};
try {
  await generateIcons();
  await build({ envDir: false });
  // Two genuine production bundles generate distinct precache manifests.
  // Only the release label changes; both use this candidate's code and dummy
  // Firebase configuration. The alternate bundle never replaces dist/.
  if (needsUpgradeBundle) {
    await build({
      envDir: false,
      define: { __APP_VERSION__: JSON.stringify(nextVersion) },
      build: { outDir: nextDirectory, emptyOutDir: true },
    });
  }
  servers.push(await preview({ preview: { host: '127.0.0.1', port: 0, strictPort: true } }));
  if (needsUpgradeBundle) {
    servers.push(await preview({
      build: { outDir: nextDirectory },
      preview: { host: '127.0.0.1', port: 0, strictPort: true },
    }));
  }
  process.exitCode = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [require.resolve('@playwright/test/cli'), 'test', ...withSafariCIWorkers(playwrightArgs, Boolean(process.env.CI))], {
      stdio: 'inherit',
      windowsHide: true,
      env: {
        ...process.env,
        LOGBOOK_TEST_URL: origin(servers[0]),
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
    await rm(nextDirectory, { recursive: true, force: true });
  }
}
