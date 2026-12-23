import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectPublicAssetInventory } from '../../scripts/public-asset-inventory.mjs';

const build = readFileSync('scripts/build-cloudflare-assets.mjs', 'utf8');
const workflow = readFileSync('.github/workflows/cloudflare-candidate.yml', 'utf8');
const shell = readFileSync('index.html', 'utf8');
const sw = readFileSync('src/sw.ts', 'utf8');

void test('the retired migration diagnostic is absent from the source public assets and cannot be republished', () => {
  for (const file of ['verifica-accesso.html', 'verifica-accesso.js']) {
    assert.equal(existsSync('public/' + file), false);
    assert.match(build, /inspectPublicAssetInventory\('dist'\)/);
    assert.doesNotMatch(shell, new RegExp(file.replace('.', '\\.')));
    assert.equal(workflow.includes('dist/' + file), false);
  }
  assert.match(build, /if \(inventory.failures.length\) throw/);
});

void test('release smoke demands genuine 404s for every retired diagnostic URL and the SW excludes them', () => {
  const missingPaths = workflow.match(/for missing_path in ([^\n;]+); do/)?.[1]?.split(' ') ?? [];
  for (const path of ['/verifica-accesso', '/verifica-accesso.html', '/verifica-accesso.js']) {
    assert.ok(missingPaths.includes(path), path);
  }
  assert.ok(workflow.includes('test "${miss_status}" = 404'));
  assert.match(sw, /RETIRED_DIAGNOSTIC_NAVIGATION_DENYLIST/);
});


void test('the built inventory rejects independent public pages, debug scripts, maps and non-regular files', () => {
  const root = mkdtempSync(join(tmpdir(), 'logbook-public-artifact-'));
  try {
    const required = ['index.html', '404.html', 'about.html', 'privacy.html', 'terms.html',
      'appearance.css', 'appearance.js', 'legal-pages.css', 'loading-wait.svg', 'robots.txt', 'sitemap.xml',
      'googledf0490eff14159b5.html', 'icon.svg', 'favicon.png', 'favicon.ico', 'apple-touch-icon.png',
      'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'social-share.png',
      'sw.js', 'manifest.webmanifest', 'version.json', '_headers', '.assetsignore'];
    for (const name of required) writeFileSync(join(root, name), 'fixture');
    mkdirSync(join(root, 'assets'));
    mkdirSync(join(root, '.well-known'));
    writeFileSync(join(root, '.well-known', 'security.txt'), 'fixture');
    writeFileSync(join(root, 'assets', 'index-Abcd1234.js'), 'fixture');
    assert.deepEqual(inspectPublicAssetInventory(root).failures, []);
    for (const name of ['verifica-accesso.html', 'verifica-accesso.js', 'bundle-stats.html', 'debug.js',
      'assets/debug.html', 'assets/index-Abcd1234.js.map', 'assets/source.ts', '.well-known/debug.txt']) {
      writeFileSync(join(root, name), 'unexpected');
      assert.deepEqual(inspectPublicAssetInventory(root).failures, ['Unexpected public artifact: ' + name]);
      rmSync(join(root, name));
    }
    symlinkSync('missing', join(root, 'workbox-deadbeef.js'));
    assert.deepEqual(inspectPublicAssetInventory(root).failures, ['Unexpected public artifact: workbox-deadbeef.js']);
    rmSync(join(root, 'workbox-deadbeef.js'));
    rmSync(join(root, 'privacy.html'));
    assert.deepEqual(inspectPublicAssetInventory(root).failures, ['Missing public artifact: privacy.html']);
    rmSync(join(root, '.well-known'), { recursive: true });
    assert.ok(inspectPublicAssetInventory(root).failures.includes('Missing public artifact: .well-known/security.txt'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
