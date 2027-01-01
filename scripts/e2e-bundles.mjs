// Shared exact-SHA E2E bundles: one CI job builds them, eight Playwright shards reuse them.
// Local `npm run test:e2e` still builds in-process unless `--reuse-bundles` is set.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { build } from 'vite';
import { generateIcons } from './resize_icons.mjs';

const require = createRequire(import.meta.url);

const E2E_REUSE_BUNDLES_FLAG = '--reuse-bundles';
const E2E_BUNDLE_ROOT = 'e2e-pwa-bundles';
const E2E_DIST_DIR = 'dist';
export const E2E_NEXT_DIR = join(E2E_BUNDLE_ROOT, 'next');
export const E2E_P4_PREVIOUS_DIR = join(E2E_BUNDLE_ROOT, 'p4-previous');
export const E2E_P4_NEXT_DIR = join(E2E_BUNDLE_ROOT, 'p4-next');
const E2E_MANIFEST_PATH = join(E2E_BUNDLE_ROOT, 'manifest.json');

const REQUIRED_DIST_FILES = ['index.html', 'sw.js', 'version.json', 'manifest.webmanifest'];

export function e2eReleaseVersions(packageVersion = require('../package.json').version) {
  return {
    current: packageVersion,
    next: `${packageVersion}-e2e-next`,
    p4Previous: `${packageVersion}-e2e-p4-previous`,
    p4Next: `${packageVersion}-e2e-p4-next`,
  };
}

export function takeReuseBundlesFlag(args) {
  return {
    reuse: args.includes(E2E_REUSE_BUNDLES_FLAG),
    playwrightArgs: args.filter(arg => arg !== E2E_REUSE_BUNDLES_FLAG),
  };
}

function requireExactSha(value, label = 'EXPECTED_SHA') {
  if (typeof value !== 'string' || !/^[a-f0-9]{40}$/.test(value)) {
    throw new Error(`${label} must be the exact 40-character candidate SHA`);
  }
  return value;
}

async function listFiles(root) {
  const files = [];
  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(directory, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) files.push(full);
      else throw new Error(`E2E bundle contains a non-file entry: ${full}`);
    }
  }
  await walk(root);
  // Default sort() stringifies values; keep the digest order explicit and stable.
  files.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return files;
}

export async function hashDirectory(root) {
  if (!existsSync(root)) throw new Error(`E2E bundle directory missing: ${root}`);
  const hash = createHash('sha256');
  for (const file of await listFiles(root)) {
    const relativePath = relative(root, file).split('\\').join('/');
    const content = await readFile(file);
    hash.update(relativePath);
    hash.update('\0');
    hash.update(createHash('sha256').update(content).digest());
  }
  return hash.digest('hex');
}

async function readRelease(directory) {
  const raw = JSON.parse(await readFile(join(directory, 'version.json'), 'utf8'));
  if (!raw || typeof raw !== 'object' || typeof raw.version !== 'string' || typeof raw.sha !== 'string') {
    throw new Error(`E2E bundle ${directory} is missing a readable version.json`);
  }
  return raw;
}

function assertRequiredDistFiles(directory) {
  for (const file of REQUIRED_DIST_FILES) {
    if (!existsSync(join(directory, file))) {
      throw new Error(`E2E bundle ${directory} is missing ${file}`);
    }
  }
}

async function buildLabeledBundle(outDir, version) {
  await build({
    envDir: false,
    ...(version ? { define: { __APP_VERSION__: JSON.stringify(version) } } : {}),
    build: { outDir, emptyOutDir: true },
  });
}

export async function buildSharedE2eBundles({ expectedSha } = {}) {
  const sha = requireExactSha(expectedSha ?? process.env.EXPECTED_SHA);
  const versions = e2eReleaseVersions();
  await generateIcons();
  await build({ envDir: false });
  await mkdir(E2E_BUNDLE_ROOT, { recursive: true });
  // Always emit the alternate PWA bundles once. Shard membership can move when
  // tests are added; every shard that later needs a second build must find it.
  await buildLabeledBundle(E2E_NEXT_DIR, versions.next);
  await buildLabeledBundle(E2E_P4_PREVIOUS_DIR, versions.p4Previous);
  await buildLabeledBundle(E2E_P4_NEXT_DIR, versions.p4Next);

  const manifest = {
    sha,
    version: versions.current,
    nextVersion: versions.next,
    p4PreviousVersion: versions.p4Previous,
    p4NextVersion: versions.p4Next,
    distHash: await hashDirectory(E2E_DIST_DIR),
    nextHash: await hashDirectory(E2E_NEXT_DIR),
    p4PreviousHash: await hashDirectory(E2E_P4_PREVIOUS_DIR),
    p4NextHash: await hashDirectory(E2E_P4_NEXT_DIR),
  };
  await writeFile(E2E_MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n');
  await verifySharedE2eBundles({ expectedSha: sha, needsUpgradeBundle: true, needsOnlineUpgradeBundle: true });
  return manifest;
}

export async function verifySharedE2eBundles({
  expectedSha,
  needsUpgradeBundle = false,
  needsOnlineUpgradeBundle = false,
} = {}) {
  const sha = requireExactSha(expectedSha ?? process.env.EXPECTED_SHA);
  if (!existsSync(E2E_MANIFEST_PATH)) {
    throw new Error('E2E bundle manifest missing; refusing to reuse an unverified dist');
  }
  const manifest = JSON.parse(await readFile(E2E_MANIFEST_PATH, 'utf8'));
  const versions = e2eReleaseVersions();
  if (manifest.sha !== sha) {
    throw new Error(`E2E bundle SHA ${manifest.sha} does not match candidate ${sha}`);
  }
  if (manifest.version !== versions.current
    || manifest.nextVersion !== versions.next
    || manifest.p4PreviousVersion !== versions.p4Previous
    || manifest.p4NextVersion !== versions.p4Next) {
    throw new Error('E2E bundle versions do not match the candidate package.json');
  }

  assertRequiredDistFiles(E2E_DIST_DIR);
  const distRelease = await readRelease(E2E_DIST_DIR);
  if (distRelease.sha !== sha || distRelease.version !== versions.current) {
    throw new Error('dist/version.json does not match the candidate SHA and version');
  }
  if (await hashDirectory(E2E_DIST_DIR) !== manifest.distHash) {
    throw new Error('dist/ hash does not match the exact-SHA E2E manifest');
  }

  if (needsUpgradeBundle) {
    assertRequiredDistFiles(E2E_NEXT_DIR);
    const nextRelease = await readRelease(E2E_NEXT_DIR);
    if (nextRelease.sha !== sha || nextRelease.version !== versions.next) {
      throw new Error('alternate PWA bundle does not match the candidate SHA and next version');
    }
    if (await hashDirectory(E2E_NEXT_DIR) !== manifest.nextHash) {
      throw new Error('alternate PWA bundle hash does not match the exact-SHA E2E manifest');
    }
  }

  if (needsOnlineUpgradeBundle) {
    for (const [directory, version, hashKey] of [
      [E2E_P4_PREVIOUS_DIR, versions.p4Previous, 'p4PreviousHash'],
      [E2E_P4_NEXT_DIR, versions.p4Next, 'p4NextHash'],
    ]) {
      assertRequiredDistFiles(directory);
      const release = await readRelease(directory);
      if (release.sha !== sha || release.version !== version) {
        throw new Error(`${directory} does not match the candidate SHA and P4 version`);
      }
      if (await hashDirectory(directory) !== manifest[hashKey]) {
        throw new Error(`${directory} hash does not match the exact-SHA E2E manifest`);
      }
    }
  }

  return manifest;
}
