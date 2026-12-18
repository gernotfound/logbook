import { build, preview } from 'vite';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateIcons } from './resize_icons.mjs';
import { createIsolatedE2eEnvironment } from './e2e-environment.mjs';
import { withSafariCIWorkers, needsAlternatePwaBuild, needsOnlinePwaBuild } from './e2e-safari-workers.mjs';
import { legacyAccountTestBuild } from './e2e-legacy-account-build.mjs';

const require = createRequire(import.meta.url);
// Suppress inherited VITE_*, secrets and deployment flags before Vite runs.
const safeEnvironment = createIsolatedE2eEnvironment(process.env);
for (const key of Object.keys(process.env)) {
  if (!(key in safeEnvironment)) delete process.env[key];
}
Object.assign(process.env, safeEnvironment);

const nextDirectory = await mkdtemp(join(tmpdir(), 'logbook-e2e-next-'));
const servers = [];
let onlineDirectory;
let historicalWorkspace;
let historicalRoot;
const checkoutRoot = process.cwd();
const gitInFixture = (args, options = {}) => {
  // Match verification.yml's exact-workspace trust in the Playwright
  // container; never add a global safe.directory or trust arbitrary repos.
  const trustedWorkspace = process.env.GITHUB_ACTIONS === 'true'
    && process.env.GITHUB_WORKSPACE === checkoutRoot;
  return execFileSync('git', [
    ...(trustedWorkspace ? ['-c', 'safe.directory=' + checkoutRoot] : []),
    ...args,
  ], options);
};
const nextVersion = `${require('../package.json').version}-e2e-next`;
const playwrightArgs = process.argv.slice(2);
// Build only the real-SW journeys selected in this exact Playwright shard.
// Inferring shard membership from filenames or a historical count is unsafe.
const playwrightList = execFileSync(process.execPath, [
  require.resolve('@playwright/test/cli'), 'test', ...playwrightArgs, '--list',
], { encoding: 'utf8', env: process.env });
const needsUpgradeBundle = needsAlternatePwaBuild(playwrightArgs, playwrightList);
const needsOnlineUpgradeBundle = needsOnlinePwaBuild(playwrightList);
// The transition test uses the actual released revision, not a copied writer
// or a hand-made old envelope. Never build it in the main checkout.
const historicalAccountSha = '9e33873d7c220dae5240f9dad1fc9057f4dfc1d3';
const needsHistoricalAccountBuild = playwrightList.split(/\r?\n/).some(line =>
  /^\s*\[chromium\]\s+›\s+(?:e2e[\\/])?pwa[\\/]kinde-pwa-upgrade\.spec\.ts:\d+:\d+\s+›\s+preserves the previous release journal while rejecting its obsolete legal proof\s*$/.test(line));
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
  const legacyPrevious = pwaWithKindeBridge ? legacyAccountTestBuild() : null;
  await build({ envDir: false,
    ...(pwaWithKindeBridge ? { build: pwaWithKindeBridge, plugins: [legacyPrevious.plugin] } : {}) });
  legacyPrevious?.assertSelected();
  // Two genuine production bundles generate distinct precache manifests.
  // Both builds use the same test configuration and different release labels.
  // Preview servers are local; the alternate bundle never replaces dist/.
  if (needsUpgradeBundle) {
    const legacyNext = pwaWithKindeBridge ? legacyAccountTestBuild() : null;
    await build({
      envDir: false,
      ...(legacyNext ? { plugins: [legacyNext.plugin] } : {}),
      define: { __APP_VERSION__: JSON.stringify(nextVersion) },
      build: { outDir: nextDirectory, emptyOutDir: true, ...(pwaWithKindeBridge ?? {}) },
    });
    legacyNext?.assertSelected();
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
    onlineDirectory = await mkdtemp(join(tmpdir(), 'logbook-e2e-p4-'));
    for (const [label, suffix] of [['previous', 'PREVIOUS'], ['next', 'NEXT']]) {
      const directory = join(onlineDirectory, label);
      const version = require('../package.json').version + '-e2e-p4-' + label;
      await build({ envDir: false,
        define: { __APP_VERSION__: JSON.stringify(version) },
        build: { outDir: directory, emptyOutDir: true },
      });
      const server = await preview({ build: { outDir: directory }, preview: { host: '127.0.0.1', port: 0, strictPort: true } });
      servers.push(server);
      onlineAssets['LOGBOOK_E2E_P4_' + suffix + '_URL'] = origin(server);
      onlineAssets['LOGBOOK_E2E_P4_' + suffix + '_VERSION'] = version;
    }
  }
  let historicalAssets = {};
  if (needsHistoricalAccountBuild) {
    gitInFixture(['merge-base', '--is-ancestor', historicalAccountSha, 'HEAD']);
    historicalWorkspace = await mkdtemp(join(tmpdir(), 'logbook-e2e-offline-release-'));
    const releaseRoot = join(historicalWorkspace, 'release');
    gitInFixture(['worktree', 'add', '--detach', releaseRoot, historicalAccountSha], { stdio: 'inherit' });
    historicalRoot = releaseRoot;
    const actualSha = gitInFixture(['rev-parse', 'HEAD'], { cwd: historicalRoot, encoding: 'utf8' }).trim();
    if (actualSha !== historicalAccountSha) throw new Error('Historical account fixture SHA mismatch');
    const historicalPackage = JSON.parse(await readFile(join(historicalRoot, 'package.json'), 'utf8'));
    const normalizedLock = async root => {
      const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
      // Only the two application version fields differ for this release. Do
      // not reuse installed dependencies if any resolved dependency differs.
      delete lock.version;
      delete lock.packages[''].version;
      return JSON.stringify(lock);
    };
    const historicalEnv = { ...process.env, npm_package_version: historicalPackage.version, LOGBOOK_BUILD_SHA: historicalAccountSha };
    if (await normalizedLock(historicalRoot) === await normalizedLock(process.cwd())) {
      await symlink(join(process.cwd(), 'node_modules'), join(historicalRoot, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    } else {
      if (!process.env.npm_execpath) throw new Error('Run the E2E npm script to install the locked historical dependencies');
      // The production bundles above set NODE_ENV=production. npm ci would then
      // omit devDependencies, including Vite, and the historical release could
      // not be built. Include them explicitly for this separate worktree.
      execFileSync(process.execPath, [process.env.npm_execpath, 'ci', '--include=dev'], { cwd: historicalRoot, env: historicalEnv, stdio: 'inherit' });
    }
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      import { build } from 'vite';
      import { generateIcons } from './scripts/resize_icons.mjs';
      await generateIcons();
      await build({ envDir: false, build: ${JSON.stringify(pwaWithKindeBridge)} });
    `], { cwd: historicalRoot, env: historicalEnv, stdio: 'inherit' });
    const historicalServer = await preview({ root: historicalRoot, configFile: false,
      preview: { host: '127.0.0.1', port: 0, strictPort: true } });
    servers.push(historicalServer);
    historicalAssets = {
      LOGBOOK_E2E_OFFLINE_RELEASE_URL: origin(historicalServer),
      LOGBOOK_E2E_OFFLINE_RELEASE_BRIDGE: await bridgePath(join(historicalRoot, 'dist')),
      LOGBOOK_E2E_OFFLINE_RELEASE_VERSION: historicalPackage.version,
    };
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
        ...historicalAssets,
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
    try {
      if (historicalRoot) {
        // Remove only this runner's disposable checkout. A linked node_modules
        // must never be traversed during removal of the temporary directory.
        gitInFixture(['worktree', 'remove', '--force', historicalRoot], { stdio: 'inherit' });
      }
    } finally {
      if (historicalWorkspace) await rm(historicalWorkspace, { recursive: true, force: true });
      await rm(nextDirectory, { recursive: true, force: true });
      if (onlineDirectory) await rm(onlineDirectory, { recursive: true, force: true });
    }
  }
}
