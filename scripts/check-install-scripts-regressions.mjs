import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import {
  approvedInstallScripts, approvedWranglerInstallScripts, checkInstallScripts, checkWranglerLockfile,
} from './check-install-scripts.mjs';

function expectedLockfile() {
  return {
    lockfileVersion: 3,
    packages: Object.fromEntries(
      Object.entries(approvedInstallScripts).map(([path, version]) => [path, { version, hasInstallScript: true }]),
    ),
  };
}

void test('accepts only approved lifecycle scripts at approved versions', () => {
  assert.deepEqual(checkInstallScripts(expectedLockfile()), []);
});

void test('rejects changes to previously approved script versions', () => {
  const lockfile = expectedLockfile();
  lockfile.packages['node_modules/fsevents'].version = '2.3.2';
  assert.match(checkInstallScripts(lockfile).join('\n'), /version changed/);
});

void test('rejects removal of a previously approved script', () => {
  const lockfile = expectedLockfile();
  lockfile.packages['node_modules/fsevents'].hasInstallScript = false;
  assert.match(checkInstallScripts(lockfile).join('\n'), /no longer present/);
});

void test('rejects malformed lockfiles', () => {
  assert.notDeepEqual(checkInstallScripts({ lockfileVersion: 2 }), []);
});

void test('rejects a root prepare or postinstall script', () => {
  assert.match(checkInstallScripts(expectedLockfile(), { scripts: { prepare: 'node arbitrary.js' } }).join('; '), /root npm ci lifecycle hook/);
});

void test('rejects a newly introduced unapproved dependency install script', () => {
  const lockfile = expectedLockfile();
  lockfile.packages['node_modules/unreviewed-install-hook'] = { version: '1.0.0', hasInstallScript: true };
  assert.match(checkInstallScripts(lockfile).join('\n'), /Unreviewed lifecycle script: node_modules\/unreviewed-install-hook/);
});

const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const WRANGLER = 'tools/wrangler/node_modules/.bin/wrangler';
const LOCKED_INSTALL = /^ +(?:run: )?npm ci --ignore-scripts --prefix tools\/wrangler$/m;

void test('Wrangler and every transitive package are exact registry bytes in their own lockfile', () => {
  const manifest = readJson('tools/wrangler/package.json');
  const lock = readJson('tools/wrangler/package-lock.json');
  assert.deepEqual(Object.keys(manifest.dependencies), ['wrangler']);
  assert.match(manifest.dependencies.wrangler, /^\d+\.\d+\.\d+$/);
  assert.equal(lock.packages['node_modules/wrangler'].version, manifest.dependencies.wrangler);
  assert.deepEqual(checkWranglerLockfile(lock, manifest), []);
  for (const [path, info] of Object.entries(lock.packages)) {
    if (path === '') continue;
    assert.match(info.resolved ?? '', /^https:\/\/registry\.npmjs\.org\//, path);
    assert.match(info.integrity ?? '', /^sha512-/, path);
  }
});

void test('rejects an unreviewed Wrangler lifecycle script before install', () => {
  const manifest = readJson('tools/wrangler/package.json');
  const lock = structuredClone(readJson('tools/wrangler/package-lock.json'));
  lock.packages['node_modules/unreviewed-wrangler-hook'] = {
    version: '1.0.0', resolved: 'https://registry.npmjs.org/unreviewed-wrangler-hook/-/unreviewed-wrangler-hook-1.0.0.tgz',
    integrity: 'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
    hasInstallScript: true,
  };
  assert.match(checkWranglerLockfile(lock, manifest).join('\n'), /Unreviewed Wrangler lifecycle script/);
  assert.equal(Object.keys(approvedWranglerInstallScripts).length, 3);
});

void test('no workflow, package script or operator tool downloads an unlocked Wrangler', () => {
  const directory = '.github/workflows/';
  let users = 0;
  for (const file of readdirSync(directory).filter(name => /\.ya?ml$/.test(name))) {
    const source = readFileSync(directory + file, 'utf8');
    assert.doesNotMatch(source, /\bnpx\b[^\n]*wrangler|wrangler-action|wrangler@/, file);
    for (const job of source.split(/^(?= {2}[\w-]+:\n {4}\S)/m).filter(part => part.includes(WRANGLER))) {
      users += 1;
      const install = job.search(LOCKED_INSTALL);
      assert.ok(install >= 0 && install < job.indexOf(WRANGLER), file + ': locked install must precede Wrangler');
      const step = job.split(/^(?= {6}- )/m).find(part => LOCKED_INSTALL.test(part));
      assert.doesNotMatch(step, /secrets\s*[.[]|^ {8}env:/m, file + ': install step must not hold credentials');
      assert.doesNotMatch(step, new RegExp(WRANGLER + ' (?:d1|deploy --config)'), file + ': install and publication are separate steps');
    }
  }
  assert.equal(users, 5);
  assert.doesNotMatch(JSON.stringify(readJson('package.json').scripts), /npx[^"]*wrangler|wrangler@/);
  assert.doesNotMatch(readFileSync('scripts/run-cf05-sec1c-ceremony.mjs', 'utf8'), /npx|wrangler@/);
});
