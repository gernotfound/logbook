import { build, preview } from 'vite';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
// Build only the real-SW journeys selected in this exact Playwright shard.
// Inferring shard membership from filenames or a historical count is unsafe.
const playwrightList = execFileSync(process.execPath, [
  require.resolve('@playwright/test/cli'), 'test', ...playwrightArgs, '--list',
], { encoding: 'utf8', env: process.env });
const needsUpgradeBundle = needsAlternatePwaBuild(playwrightArgs, playwrightList);
const pwaWithKindeBridge = needsUpgradeBundle ? {
  manifest: true,
  rollupOptions: {
    // The test entry and production HTML must share one bundler graph so their
    // Kinde reload-fence module has the same document-local identity.
    input: { app: 'index.html', kindeBridge: 'e2e/kinde-pwa-bridge.ts' },
  },
} : null;
const bridgePath = async directory => {
  const manifest = JSON.parse(await readFile(join(directory, '.vite/manifest.json'), 'utf8'));
  const entry = manifest['e2e/kinde-pwa-bridge.ts'];
  if (!entry?.isEntry || typeof entry.file !== 'string'
    || !/^assets\/[A-Za-z0-9._/-]+\.js$/.test(entry.file)) {
    throw new Error('Shared Kinde PWA bridge absent from compiled Vite manifest');
  }
  return '/' + entry.file;
};
const origin = server => {
  const address = server.httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Preview address unavailable');
  return `http://127.0.0.1:${address.port}`;
};
try {
  await generateIcons();
  await build({ envDir: false, ...(pwaWithKindeBridge ? { build: pwaWithKindeBridge } : {}) });
  // Two genuine production bundles generate distinct precache manifests.
  // Only the release label changes; both use this candidate's code and the
  // inert public Firebase/Vercel configuration. The alternate bundle never replaces dist/.
  if (needsUpgradeBundle) {
    await build({
      envDir: false,
      define: { __APP_VERSION__: JSON.stringify(nextVersion) },
      build: { outDir: nextDirectory, emptyOutDir: true, ...(pwaWithKindeBridge ?? {}) },
    });
  }
  servers.push(await preview({ preview: { host: '127.0.0.1', port: 0, strictPort: true } }));
  if (needsUpgradeBundle) {
    servers.push(await preview({
      build: { outDir: nextDirectory },
      preview: { host: '127.0.0.1', port: 0, strictPort: true },
    }));
  }
  const bridgeAssets = needsUpgradeBundle ? {
    LOGBOOK_E2E_KINDE_BRIDGE_PREVIOUS: await bridgePath(join(process.cwd(), 'dist')),
    LOGBOOK_E2E_KINDE_BRIDGE_NEXT: await bridgePath(nextDirectory),
  } : {};
  process.exitCode = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [require.resolve('@playwright/test/cli'), 'test', ...withSafariCIWorkers(playwrightArgs, Boolean(process.env.CI))], {
      stdio: 'inherit',
      windowsHide: true,
      env: {
        ...process.env,
        LOGBOOK_TEST_URL: origin(servers[0]),
        ...bridgeAssets,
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
