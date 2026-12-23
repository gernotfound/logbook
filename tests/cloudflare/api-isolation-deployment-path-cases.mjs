import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { privateDeploymentPaths, mustDeployPrivateWorker, planFromGit } from '../../scripts/cloudflare-private-deploy-plan.mjs';

export function registerPrivateDeploymentPathTests() {
  function importedPrivateSources(entry) {
    const pending = [resolve(entry)];
    const visited = new Set();
    while (pending.length) {
      const absolute = pending.pop();
      const path = relative('.', absolute).replaceAll('\\', '/');
      assert.ok(path && !path.startsWith('../') && !isAbsolute(path), 'external import: ' + path);
      if (visited.has(path)) continue;
      visited.add(path);
      const source = readFileSync(absolute, 'utf8');
      for (const match of source.matchAll(/\b(?:from|import)\s*(?:\(\s*)?['"](\.{1,2}\/[^'"]+\.mjs)['"]/g)) {
        pending.push(resolve(dirname(absolute), match[1]));
      }
    }
    return [...visited].sort();
  }

  function missingPrivateSources(paths, sources) {
    return sources.filter(file => !paths.some(pattern =>
      pattern.endsWith('/**') ? file.startsWith(pattern.slice(0, -3) + '/') : file === pattern));
  }

  void test('private main-only deployments cover every local module in their static import closure', () => {
    const apiPaths = privateDeploymentPaths('.github/workflows/cloudflare-api-isolated.yml');
    const kindePaths = privateDeploymentPaths('.github/workflows/cloudflare-kinde-private.yml');
    const apiSources = [...new Set([
      ...importedPrivateSources('cloudflare/api/worker.mjs'),
      ...importedPrivateSources('cloudflare/auth/session-gate.mjs'),
      ...importedPrivateSources('cloudflare/auth/kinde-http-worker.mjs'),
      ...importedPrivateSources('cloudflare/jobs/erasure-worker-entrypoint.mjs'),
    ])].sort();
    const kindeSources = importedPrivateSources('cloudflare/auth/kinde-http-worker.mjs');
    assert.deepEqual(missingPrivateSources(apiPaths, apiSources), []);
    assert.deepEqual(missingPrivateSources(kindePaths, kindeSources), []);

    // A missing trigger for a transitive dependency must fail this test even
    // when the entrypoint itself remains covered by its own workflow path.
    for (const [pattern, source] of [
      ['cloudflare/api-route-policy.mjs', 'cloudflare/api-route-policy.mjs'],
      ['cloudflare/recovery/**', 'cloudflare/recovery/runtime-sync-fence.mjs'],
      ['cloudflare/sql/**', 'cloudflare/sql/d1-time.mjs'],
      ['cloudflare/jobs/**', 'cloudflare/jobs/kinde-erasure-intent.mjs'],
      ['cloudflare/jobs/**', 'cloudflare/jobs/kinde-inactivity-time.mjs'],
      ['cloudflare/jobs/**', 'cloudflare/jobs/kinde-erasure-target.mjs'],
      ['cloudflare/jobs/**', 'cloudflare/jobs/kinde-erasure-keyring.mjs'],
      ['cloudflare/jobs/**', 'cloudflare/jobs/kinde-erasure-target-store.mjs'],
      ['cloudflare/jobs/**', 'cloudflare/jobs/kinde-account-erasure-requests.mjs'],
      ['cloudflare/jobs/**', 'cloudflare/jobs/kinde-manual-erasure-confirmation.mjs'],
      ['cloudflare/jobs/**', 'cloudflare/jobs/health-erasure-worker.mjs'],
      ['cloudflare/jobs/**', 'cloudflare/jobs/kinde-account-erasure-app-step.mjs'],
      ['cloudflare/http/**', 'cloudflare/http/strict-empty-post.mjs'],
    ]) {
      assert.ok(apiSources.includes(source), source + ': no longer reached by private API');
      assert.ok(missingPrivateSources(apiPaths.filter(path => path !== pattern), apiSources).includes(source));
    }
    assert.ok(kindeSources.includes('cloudflare/http/strict-empty-post.mjs'));
    assert.ok(kindeSources.includes('cloudflare/api-route-policy.mjs'));
    for (const source of ['cloudflare/jobs/kinde-erasure-target.mjs',
      'cloudflare/jobs/kinde-erasure-keyring.mjs',
      'cloudflare/jobs/kinde-erasure-target-store.mjs',
      'cloudflare/jobs/kinde-account-erasure-requests.mjs',
      'cloudflare/jobs/kinde-manual-erasure-confirmation.mjs']) {
      assert.ok(kindeSources.includes(source));
      assert.ok(missingPrivateSources(kindePaths.filter(path => path !== source), kindeSources).includes(source));
    }
    assert.ok(missingPrivateSources(kindePaths.filter(path => path !== 'cloudflare/api-route-policy.mjs'),
      kindeSources).includes('cloudflare/api-route-policy.mjs'));
    for (const [pattern, source] of [
      ['cloudflare/recovery/**', 'cloudflare/recovery/account-erasure-denials.mjs'],
      ['cloudflare/jobs/kinde-erasure-intent.mjs', 'cloudflare/jobs/kinde-erasure-intent.mjs'],
      ['cloudflare/jobs/kinde-inactivity-time.mjs', 'cloudflare/jobs/kinde-inactivity-time.mjs'],
    ]) {
      assert.ok(kindeSources.includes(source));
      assert.ok(missingPrivateSources(kindePaths.filter(path => path !== pattern), kindeSources).includes(source));
    }
    assert.ok(missingPrivateSources(
      kindePaths.filter(path => path !== 'cloudflare/http/**'), kindeSources,
    ).includes('cloudflare/http/strict-empty-post.mjs'));
  });

  void test('private Worker deployments also observe package metadata and their provider preflight scripts', () => {
    const apiPaths = privateDeploymentPaths('.github/workflows/cloudflare-api-isolated.yml');
    const kindePaths = privateDeploymentPaths('.github/workflows/cloudflare-kinde-private.yml');
    for (const paths of [apiPaths, kindePaths]) {
      for (const file of ['package.json', 'package-lock.json', 'scripts/cloudflare-private-deploy-plan.mjs',
        'scripts/check-cloudflare-api-isolation.mjs', 'scripts/check-install-scripts.mjs',
        'scripts/check-cloudflare-release-recovery.mjs', 'scripts/check-cloudflare-recovery-phase-d1.mjs',
        'scripts/verify-cloudflare-recovery-pin-attestation.mjs', 'scripts/verify-cloudflare-api-provider.mjs',
        'scripts/verify-cloudflare-kinde-private-provider.mjs']) {
        assert.ok(paths.includes(file), file);
      }
    }
    for (const source of importedPrivateSources('scripts/verify-sec3-d1-migration.mjs')) {
      assert.ok(apiPaths.includes(source), source + ': missing schema attestation dependency');
    }
    assert.ok(apiPaths.includes('scripts/check-cloudflare-erasure-candidate.mjs'));
    assert.ok(apiPaths.includes('scripts/verify-cloudflare-api-provider.mjs'));
    assert.ok(kindePaths.includes('scripts/verify-cloudflare-kinde-private-provider.mjs'));
    assert.ok(apiPaths.includes('scripts/verify-cloudflare-zone-routes.mjs'));
    assert.ok(kindePaths.includes('scripts/verify-cloudflare-zone-routes.mjs'));
  });

  void test('version-only releases skip private redeploy, but dependency or imported-code changes do not', () => {
    const paths = privateDeploymentPaths('.github/workflows/cloudflare-api-isolated.yml');
    const previousPackage = { version: '1.0.0', dependencies: { jose: '5.0.0' } };
    const currentPackage = { ...previousPackage, version: '1.1.0' };
    const previousLock = { version: '1.0.0', packages: { '': { version: '1.0.0' }, 'node_modules/jose': { version: '5.0.0' } } };
    const currentLock = { ...previousLock, version: '1.1.0', packages: { ...previousLock.packages, '': { version: '1.1.0' } } };
    const base = { changed: ['package.json', 'package-lock.json', 'src/components/Home/Unrelated.tsx'], paths,
      previousPackage, currentPackage, previousLock, currentLock };
    assert.equal(mustDeployPrivateWorker(base), false);
    for (const file of ['cloudflare/api/worker.mjs', 'cloudflare/recovery/runtime-sync-fence.mjs',
      'cloudflare/api-route-policy.mjs',
      'cloudflare/jobs/kinde-erasure-intent.mjs', 'cloudflare/jobs/kinde-inactivity-time.mjs',
      'cloudflare/jobs/kinde-erasure-target.mjs', 'cloudflare/jobs/kinde-erasure-target-store.mjs',
      'cloudflare/jobs/kinde-erasure-keyring.mjs', 'cloudflare/jobs/kinde-account-erasure-app-step.mjs',
      'scripts/verify-sec3-d1-migration.mjs', 'scripts/verify-cloudflare-api-provider.mjs', 'scripts/verify-cloudflare-zone-routes.mjs']) {
      assert.equal(mustDeployPrivateWorker({ ...base, changed: [...base.changed, file] }), true);
    }
    assert.equal(mustDeployPrivateWorker({ ...base, currentPackage: {
      ...currentPackage, dependencies: { jose: '6.0.0' } } }), true);
    assert.equal(mustDeployPrivateWorker({ ...base, currentLock: {
      ...currentLock, packages: { ...currentLock.packages, 'node_modules/jose': { version: '6.0.0' } } } }), true);
    assert.equal(mustDeployPrivateWorker({ ...base, previousLock: null }), true);
    assert.equal(mustDeployPrivateWorker({ ...base, changed: [] }), true);
  });

  void test('multi-commit push planning includes earlier Worker changes and fails closed without a verified base', () => {
    const dir = mkdtempSync(join(tmpdir(), 'logbook-private-push-'));
    const shallow = mkdtempSync(join(tmpdir(), 'logbook-private-shallow-'));
    const workflow = '.github/workflows/cloudflare-api-isolated.yml';
    const git = (...args) => execFileSync('git', args, {
      cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const write = (path, data) => writeFileSync(join(dir, path), data + '\n');
    const pack = { name: 'synthetic', version: '1.0.0', dependencies: { jose: '5.0.0' } };
    const lock = { version: '1.0.0', packages: {
      '': { version: '1.0.0' }, 'node_modules/jose': { version: '5.0.0' },
    } };
    const commit = label => {
      git('add', '.');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', label);
    };
    try {
      mkdirSync(join(dir, 'cloudflare/api'), { recursive: true });
      write('package.json', JSON.stringify(pack));
      write('package-lock.json', JSON.stringify(lock));
      write('cloudflare/api/worker.mjs', 'export const version = 1;');
      git('init', '-q');
      commit('initial synthetic manifest');
      const before = git('rev-parse', 'HEAD');
      write('cloudflare/api/worker.mjs', 'export const version = 2;');
      commit('update Worker');
      const lastParent = git('rev-parse', 'HEAD');
      write('package.json', JSON.stringify({ ...pack, version: '1.1.0' }));
      write('package-lock.json', JSON.stringify({
        ...lock, version: '1.1.0',
        packages: { ...lock.packages, '': { version: '1.1.0' } },
      }));
      commit('bump version only');

      assert.equal(planFromGit(workflow, lastParent, dir), false, 'a version-only range may skip deploy');
      assert.equal(planFromGit(workflow, before, dir), true, 'the full range includes an earlier Worker change');
      assert.throws(() => planFromGit(workflow, 'invalid-sha', dir), /invalid deployment base/);
      assert.throws(() => planFromGit(workflow, '0'.repeat(40), dir), /invalid deployment base/);
      // Exercise the same two-commit shallow history used by deployment.
      execFileSync('git', ['clone', '--depth', '2', '--no-local', dir, shallow], { stdio: 'ignore' });
      assert.equal(planFromGit(workflow, lastParent, shallow), false);
      assert.throws(() => planFromGit(workflow, before, shallow));

      const beforeRename = git('rev-parse', 'HEAD');
      mkdirSync(join(dir, 'archive'), { recursive: true });
      git('mv', 'cloudflare/api/worker.mjs', 'archive/worker.mjs');
      write('package.json', JSON.stringify({ ...pack, version: '1.2.0' }));
      write('package-lock.json', JSON.stringify({
        ...lock, version: '1.2.0',
        packages: { ...lock.packages, '': { version: '1.2.0' } },
      }));
      commit('move relevant Worker out of watched paths');
      assert.equal(planFromGit(workflow, beforeRename, dir), true, 'a rename must include the removed relevant path');
    } finally {
      rmSync(shallow, { recursive: true, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
