import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  hashDirectory,
  takeReuseBundlesFlag,
  verifySharedE2eBundles,
} from '../../scripts/e2e-bundles.mjs';

const SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER_SHA = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

async function writeBundle(directory, version, sha) {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'index.html'), `<html>${version}</html>`);
  await writeFile(join(directory, 'sw.js'), 'self;');
  await writeFile(join(directory, 'manifest.webmanifest'), '{}');
  await writeFile(join(directory, 'version.json'), JSON.stringify({ version, sha }));
}

describe('shared E2E bundle reuse', () => {
  const roots = [];
  const originalCwd = process.cwd();
  const originalSha = process.env.EXPECTED_SHA;

  afterEach(async () => {
    process.chdir(originalCwd);
    if (originalSha === undefined) delete process.env.EXPECTED_SHA;
    else process.env.EXPECTED_SHA = originalSha;
    await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
  });

  it('strips the reuse flag before Playwright sees the shard arguments', () => {
    expect(takeReuseBundlesFlag(['--reuse-bundles', '--project=chromium', '--shard=1/4'])).toEqual({
      reuse: true,
      playwrightArgs: ['--project=chromium', '--shard=1/4'],
    });
    expect(takeReuseBundlesFlag(['--project=mobile-safari'])).toEqual({
      reuse: false,
      playwrightArgs: ['--project=mobile-safari'],
    });
  });

  it('accepts a complete exact-SHA artifact and rejects SHA, hash or missing-file drift', async () => {
    const root = await mkdtemp(join(tmpdir(), 'logbook-e2e-bundles-'));
    roots.push(root);
    process.chdir(root);
    process.env.EXPECTED_SHA = SHA;
    const version = JSON.parse(await readFile(join(originalCwd, 'package.json'), 'utf8')).version;

    await writeBundle('dist', version, SHA);
    await writeBundle('e2e-pwa-bundles/next', `${version}-e2e-next`, SHA);
    await writeBundle('e2e-pwa-bundles/p4-previous', `${version}-e2e-p4-previous`, SHA);
    await writeBundle('e2e-pwa-bundles/p4-next', `${version}-e2e-p4-next`, SHA);
    const manifest = {
      sha: SHA,
      version,
      nextVersion: `${version}-e2e-next`,
      p4PreviousVersion: `${version}-e2e-p4-previous`,
      p4NextVersion: `${version}-e2e-p4-next`,
      distHash: await hashDirectory('dist'),
      nextHash: await hashDirectory('e2e-pwa-bundles/next'),
      p4PreviousHash: await hashDirectory('e2e-pwa-bundles/p4-previous'),
      p4NextHash: await hashDirectory('e2e-pwa-bundles/p4-next'),
    };
    await writeFile('e2e-pwa-bundles/manifest.json', JSON.stringify(manifest));

    await expect(verifySharedE2eBundles({
      expectedSha: SHA,
      needsUpgradeBundle: true,
      needsOnlineUpgradeBundle: true,
    })).resolves.toMatchObject({ sha: SHA, version });

    await expect(verifySharedE2eBundles({
      expectedSha: OTHER_SHA,
      needsUpgradeBundle: false,
      needsOnlineUpgradeBundle: false,
    })).rejects.toThrow(/does not match candidate/);

    await writeFile('dist/index.html', '<html>tampered</html>');
    await expect(verifySharedE2eBundles({
      expectedSha: SHA,
      needsUpgradeBundle: false,
      needsOnlineUpgradeBundle: false,
    })).rejects.toThrow(/hash does not match/);

    await writeFile('dist/index.html', `<html>${version}</html>`);
    await rm('dist/sw.js');
    await expect(verifySharedE2eBundles({
      expectedSha: SHA,
      needsUpgradeBundle: false,
      needsOnlineUpgradeBundle: false,
    })).rejects.toThrow(/missing sw.js/);
  });

  it('refuses reuse when the manifest is absent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'logbook-e2e-bundles-missing-'));
    roots.push(root);
    process.chdir(root);
    await expect(verifySharedE2eBundles({ expectedSha: SHA })).rejects.toThrow(/manifest missing/);
  });
});
