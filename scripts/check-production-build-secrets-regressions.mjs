import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkProductionBuildSecrets } from './check-production-build-secrets.mjs';
import { withoutLegacyBackend } from './public-frontend-environment.mjs';

const cloudflare = readFileSync('.github/workflows/cloudflare-candidate.yml', 'utf8');

void test('Cloudflare frontend preserves reviewed production boundaries', () => {
  assert.deepEqual(checkProductionBuildSecrets(cloudflare), []);
});

void test('public Cloudflare build discards inherited legacy provider configuration', () => {
  const source = {
    PATH: '/bin',
    VITE_ACCOUNT_DELETION_API_ORIGIN: 'https://legacy.invalid',
    VITE_ACCOUNT_INACTIVITY_TRACKING: 'true',
    VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: 'synthetic',
  };
  assert.deepEqual(withoutLegacyBackend(source), {
    ...source,
    VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: '',
    VITE_ACCOUNT_DELETION_API_ORIGIN: '', VITE_ACCOUNT_INACTIVITY_TRACKING: 'false',
  });
  assert.equal(source.VITE_ACCOUNT_INACTIVITY_TRACKING, 'true');
  assert.equal(withoutLegacyBackend({}).VITE_RECAPTCHA_ENTERPRISE_SITE_KEY, '');
  assert.equal(withoutLegacyBackend({}).VITE_ACCOUNT_DELETION_API_ORIGIN, '');
  assert.equal(withoutLegacyBackend({}).VITE_ACCOUNT_INACTIVITY_TRACKING, 'false');
  const inherited = {
    CLOUDFLARE_APP_ORIGIN: 'https://thelogbook.me',
    GCLOUD_PROJECT: 'synthetic',
    GOOGLE_CLOUD_PROJECT: 'synthetic',
  };
  const clean = withoutLegacyBackend(inherited);
  assert.equal(clean.CLOUDFLARE_APP_ORIGIN, inherited.CLOUDFLARE_APP_ORIGIN);
  for (const key of ['GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT']) {
    assert.equal(clean[key], undefined);
    assert.ok(Object.hasOwn(inherited, key));
  }
});

void test('release workflow rejects reintroduction of legacy backend bindings and flags', () => {
  for (const key of ["VITE_RECAPTCHA_ENTERPRISE_SITE_KEY","VITE_ACCOUNT_DELETION_API_ORIGIN","VITE_ACCOUNT_INACTIVITY_TRACKING"]) {
    for (const value of ['https://legacy.invalid', 'true', '${{ vars.' + key + ' }}']) {
      const altered = cloudflare.replace('      LOGBOOK_BUILD_SHA:', '      ' + key + ': ' + value + '\n      LOGBOOK_BUILD_SHA:');
      assert.notEqual(altered, cloudflare);
      assert.match(checkProductionBuildSecrets(altered).join('; '), /private account configuration/);
    }
  }
});

void test('rejects an unreviewed diagnostic credential in the production build', () => {
  const altered = cloudflare.replace('      LOGBOOK_BUILD_SHA:',
    '      ERROR_MONITOR_AUTH_TOKEN: ${{ secrets.ERROR_MONITOR_AUTH_TOKEN }}\n      LOGBOOK_BUILD_SHA:');
  assert.notEqual(altered, cloudflare);
  assert.match(checkProductionBuildSecrets(altered).join('; '), /unreviewed job-level env binding/);
});

void test('rejects an unreviewed browser diagnostic DSN', () => {
  const altered = cloudflare.replace('      LOGBOOK_BUILD_SHA:',
    '      VITE_DIAGNOSTIC_DSN: ${{ vars.VITE_DIAGNOSTIC_DSN }}\n      LOGBOOK_BUILD_SHA:');
  assert.notEqual(altered, cloudflare);
  assert.match(checkProductionBuildSecrets(altered).join('; '), /unreviewed job-level env binding/);
});

void test('rejects diagnostic secrets introduced in an action step outside the job env', () => {
  const altered = cloudflare.replace('      - name: Build origin-specific Static Assets',
    '      - name: Build origin-specific Static Assets\n        env:\n          ERROR_MONITOR_KEY: ${{ secrets.ERROR_MONITOR_KEY }}');
  assert.notEqual(altered, cloudflare);
  assert.match(checkProductionBuildSecrets(altered).join('; '), /unreviewed GitHub variable or secret binding/);
});

void test('direct dependencies require explicit review before a new runtime or build SDK can be installed', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  const lockPackages = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages;
  const lockRoot = lockPackages[''];
  const approvedRuntime = new Set([
    '@noble/ciphers', 'date-fns', 'fast-deep-equal',
    // The pinned jose runtime verifies Kinde JWT/JWKS and has no install hook.
    'fuse.js', 'idb-keyval', 'jose', 'lucide-react', 'react',
    'react-dom', 'zod', 'zustand',
  ]);
  const approvedDev = new Set([
    '@axe-core/playwright', '@babel/parser',
    '@playwright/test', '@stryker-mutator/core', '@stryker-mutator/vitest-runner', '@testing-library/dom', '@testing-library/react',
    '@types/node', '@types/react', '@types/react-dom', '@unplugin-pwa/core', '@unplugin-pwa/vite', '@vite-pwa/workbox-swkit', '@vitejs/plugin-react',
    '@vitest/coverage-v8', '@vitest/ui', 'fake-indexeddb', 'jsdom',
    'knip', 'oxlint', 'oxlint-tsgolint', 'picomatch', 'rollup-plugin-visualizer',
    'sharp', 'typescript', 'vite', 'vitest',
  ]);
  for (const [group, approved] of [
    ['dependencies', approvedRuntime], ['devDependencies', approvedDev],
  ]) {
    const direct = manifest[group] ?? {};
    assert.deepEqual(Object.keys(direct).filter(name => !approved.has(name)), [],
      'Unreviewed direct ' + group + ' require an explicit allowlist change');
    const byName = ([a], [b]) => a.localeCompare(b);
    assert.deepEqual(Object.entries(lockRoot[group] ?? {}).sort(byName), Object.entries(direct).sort(byName),
      'Lockfile direct dependencies must match package.json');
    assert.deepEqual(Object.entries(direct).filter(([, spec]) => /^npm:/i.test(spec)), [],
      'Unreviewed dependency aliases are not permitted');
  }
});

void test('mutation tooling remains exactly pinned, dev-only and lockfile-matched', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  const packages = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages;
  for (const name of ['@stryker-mutator/core', '@stryker-mutator/vitest-runner']) {
    assert.equal(manifest.devDependencies?.[name], '10.2.0');
    assert.equal(packages['']?.devDependencies?.[name], '10.2.0');
    assert.equal(packages['node_modules/' + name]?.version, '10.2.0');
    assert.equal(manifest.dependencies?.[name], undefined);
  }
});


void test('Cloudflare release rejects missing or weakened exact-main lease and artifact handoff', () => {
  for (const [altered, finding] of [
    [cloudflare.replace('      - name: Confirm exact-main lease immediately before publishing', '      - name: Unverified lease'), /exact main SHA guard/],
    [cloudflare.replace('    needs: build', '    needs: none'), /artifact handoff/],
    [cloudflare.replace('actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333',
      'actions/download-artifact@37930b1c2abaa49bbe596cd826c3c89aef350131'), /artifact handoff/],
    [cloudflare.replace('      - name: Download same-run assets', '      - name: Download discarded assets'), /exact main SHA guard/],
  ]) {
    assert.notEqual(altered, cloudflare);
    assert.match(checkProductionBuildSecrets(altered).join('; '), finding);
  }
});

void test('Cloudflare build cannot obtain provider tokens or privileged permissions', () => {
  const buildSecret = cloudflare.replace('      LOGBOOK_BUILD_SHA:',
    '      CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n      LOGBOOK_BUILD_SHA:');
  const privileged = cloudflare.replace('      actions: read\n    env:', '      actions: read\n      id-token: write\n    env:');
  for (const altered of [buildSecret, privileged]) {
    assert.notEqual(altered, cloudflare);
    assert.match(checkProductionBuildSecrets(altered).join('; '), /build.*(?:cloud identity|read permissions|unreviewed)/);
  }
});

void test('Cloudflare rejects additional privileged or unreviewed workflow jobs', () => {
  const thirdJob = cloudflare + '\n  diagnostic-deploy:\n    runs-on: ubuntu-24.04\n    permissions:\n      id-token: write\n    steps:\n      - run: echo bypass\n';
  assert.match(checkProductionBuildSecrets(thirdJob).join('; '), /unexpected job outside the reviewed build\/deploy boundary/);
});

void test('Cloudflare independently requires the exact trusted main trigger on both jobs', () => {
  const deployOffset = cloudflare.indexOf('\n  deploy:\n');
  assert.ok(deployOffset > 0);
  const build = cloudflare.slice(0, deployOffset);
  const deploy = cloudflare.slice(deployOffset);
  const condition = "github.event.workflow_run.head_branch == 'main'";
  for (const [jobName, altered] of [
    ['build', build.replace(condition, "github.event.workflow_run.head_branch == 'release'") + deploy],
    ['deploy', build + deploy.replace(condition, condition + ' || true')],
    ['deploy', build + deploy.replace("github.ref == 'refs/heads/main'", "github.ref == 'refs/heads/release'")],
  ]) {
    assert.notEqual(altered, cloudflare);
    assert.match(checkProductionBuildSecrets(altered).join('; '), new RegExp('Cloudflare: ' + jobName + ' must require the exact trusted main trigger'));
  }
});

void test('Cloudflare rejects unreviewed environment bindings in either job', () => {
  const deployOffset = cloudflare.indexOf('\n  deploy:\n');
  const altered = cloudflare.slice(0, deployOffset) + cloudflare.slice(deployOffset)
    .replace('      CLOUDFLARE_APP_ORIGIN:', '      UNREVIEWED_DEPLOY_FLAG: 1\n      CLOUDFLARE_APP_ORIGIN:');
  assert.notEqual(altered, cloudflare);
  assert.match(checkProductionBuildSecrets(altered).join('; '), /deploy contains an unreviewed/);
  const build = cloudflare.replace('      LOGBOOK_BUILD_SHA:', '      UNREVIEWED_BUILD_FLAG: 1\n      LOGBOOK_BUILD_SHA:');
  assert.notEqual(build, cloudflare);
  assert.match(checkProductionBuildSecrets(build).join('; '), /build contains an unreviewed/);
});

void test('Cloudflare deploy accepts only the two locked installs without lifecycle scripts', () => {
  const runtime = '          npm ci --ignore-scripts --omit=dev\n';
  const wrangler = '          npm ci --ignore-scripts --prefix tools/wrangler\n';
  assert.ok(cloudflare.includes(runtime + wrangler));
  for (const altered of [
    cloudflare.replace(runtime, '          npm ci\n'),
    cloudflare.replace(runtime, '          npm ci --omit=dev\n'),
    cloudflare.replace(runtime, runtime + runtime),
    cloudflare.replace(wrangler, '          npm ci --prefix tools/wrangler\n'),
    cloudflare.replace(wrangler, '          npm install wrangler\n'),
    cloudflare.replace(wrangler, wrangler + '          npx --yes wrangler@4.159.0 --version\n'),
  ]) {
    assert.notEqual(altered, cloudflare);
    assert.match(checkProductionBuildSecrets(altered).join('; '), /must not install or compile app dependencies/);
  }
});

function* clientSources(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = directory + '/' + entry.name;
    if (entry.isDirectory()) yield* clientSources(path);
    else if (entry.isFile() && /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/.test(entry.name)) yield path;
  }
}

void test('client and production CSP do not contain diagnostic transport markers', () => {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const diagnosticPackage = /(?:error[-_]?monitor|exception[-_]?track|crash[-_]?report|session[-_]?replay)/i;
  for (const packages of [
    manifest.dependencies ?? {}, manifest.devDependencies ?? {},
  ]) {
    assert.deepEqual(Object.keys(packages).filter(name => diagnosticPackage.test(name)), []);
  }
  assert.deepEqual(Object.keys(lock.packages).filter(name => diagnosticPackage.test(name)), []);

  const forbidden = /\b(?:VITE_[A-Z0-9_]*(?:_DSN|_MONITOR_[A-Z0-9_]+)|captureException\s*\(|sendDiagnosticReport\s*\()|(?:ingest|envelope)\.error-monitor\./i;
  for (const source of [...clientSources('src'), ...clientSources('public')]) {
    assert.doesNotMatch(readFileSync(source, 'utf8'), forbidden, 'Unexpected diagnostic transport in ' + source);
  }
  assert.doesNotMatch(readFileSync('cloudflare/_headers', 'utf8'), forbidden,
    'Cloudflare CSP must not allow external diagnostic ingestion');
});

void test('public fitness admission expectation is confined to the privileged attestation step', () => {
  const binding = '          LOGBOOK_PUBLIC_FITNESS_ADMISSION: ${{ vars.LOGBOOK_PUBLIC_FITNESS_ADMISSION }}\n';
  assert.ok(cloudflare.includes(binding));
  const removed = cloudflare.replace(binding, '');
  for (const altered of [
    removed,
    removed.replace('      - name: Build origin-specific Static Assets',
      '      - name: Build origin-specific Static Assets\n        env:\n' + binding),
    removed.replace('      - name: Deploy Workers Static Assets on thelogbook.me',
      '      - name: Deploy Workers Static Assets on thelogbook.me\n        env:\n' + binding),
    cloudflare.replace(binding, binding.replace('vars.', 'secrets.')),
  ]) {
    assert.notEqual(altered, cloudflare);
    assert.match(checkProductionBuildSecrets(altered).join('; '),
      /public fitness admission expectation|unreviewed GitHub variable or secret binding/);
  }
});
