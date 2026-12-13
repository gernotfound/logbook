import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';

const build = readFileSync('scripts/build-cloudflare-assets.mjs', 'utf8');
const workflow = readFileSync('.github/workflows/cloudflare-candidate.yml', 'utf8');
const shell = readFileSync('index.html', 'utf8');
const sw = readFileSync('src/sw.ts', 'utf8');

void test('the retired migration diagnostic is absent from the source public assets and cannot be republished', () => {
  for (const file of ['verifica-accesso.html', 'verifica-accesso.js']) {
    assert.equal(existsSync('public/' + file), false);
    assert.ok(build.includes("'" + file + "'"));
    assert.doesNotMatch(shell, new RegExp(file.replace('.', '\\.')));
    assert.equal(workflow.includes('dist/' + file), false);
  }
  assert.match(build, /existsSync\('dist\/' \+ file\).*Retired diagnostic in public artifact/);
});

void test('release smoke demands genuine 404s for every retired diagnostic URL and the SW excludes them', () => {
  const missingPaths = workflow.match(/for missing_path in ([^\n;]+); do/)?.[1]?.split(' ') ?? [];
  for (const path of ['/verifica-accesso', '/verifica-accesso.html', '/verifica-accesso.js']) {
    assert.ok(missingPaths.includes(path), path);
  }
  assert.ok(workflow.includes('test "${miss_status}" = 404'));
  assert.match(sw, /RETIRED_DIAGNOSTIC_NAVIGATION_DENYLIST/);
});
