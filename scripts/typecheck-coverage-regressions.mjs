import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('./check-typecheck-coverage.mjs', import.meta.url));
const nodeTsconfig = fileURLToPath(new URL('../tsconfig.node.json', import.meta.url));
const compiler = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url));

function writeFixture(root, path, content = 'export {};\n') {
  const destination = join(root, path);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, content);
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'logbook-ts-coverage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  writeFixture(root, 'tsconfig.m5-tests.json', JSON.stringify({
    compilerOptions: { noEmit: true },
    include: ['src/**/*.ts', 'src/**/*.tsx', 'tests/**/*.ts', 'tests/**/*.tsx', 'e2e/**/*.ts', '*.config.ts'],
  }));
  writeFixture(root, 'tsconfig.cloudflare.json', JSON.stringify({
    compilerOptions: { noEmit: true, allowJs: true, checkJs: true },
    include: ['cloudflare/**/*.mjs'],
  }));
  for (const path of [
    'src/app.tsx',
    'src/types.d.ts',
    'tests/app.test.ts',
    'e2e/smoke.ts',
    'vite.config.ts',
    'cloudflare/api/worker.mjs',
  ]) writeFixture(root, path);

  execFileSync('git', ['init', '--quiet'], { cwd: root });
  execFileSync('git', ['add', '--all'], { cwd: root });

  return root;
}

function run(root) {
  return spawnSync(process.execPath, [checker], { cwd: root, encoding: 'utf8' });
}

await test('accepts tracked files covered by the TypeScript projects', t => {
  const root = fixture(t);
  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /all 5 tracked/);
});

await test('rejects a Cloudflare module not included in the JavaScript typecheck', t => {
  const root = fixture(t);
  writeFixture(root, 'cloudflare/auth/session-gate.mjs');
  execFileSync('git', ['add', 'cloudflare/auth/session-gate.mjs'], { cwd: root });
  writeFixture(root, 'tsconfig.cloudflare.json', JSON.stringify({
    compilerOptions: { noEmit: true, allowJs: true, checkJs: true },
    include: ['cloudflare/api/**/*.mjs'],
  }));
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /cloudflare\/auth\/session-gate\.mjs/);
});

await test('refuses to disable semantic checking of Cloudflare JavaScript', t => {
  const root = fixture(t);
  writeFixture(root, 'tsconfig.cloudflare.json', JSON.stringify({
    compilerOptions: { noEmit: true, allowJs: true, checkJs: false },
    include: ['cloudflare/**/*.mjs'],
  }));
  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Cloudflare TypeScript project must check JS modules/);
});

await test('the TypeScript compiler rejects a wrong operation inside a Cloudflare JS module', t => {
  const root = fixture(t);
  writeFixture(root, 'cloudflare/api/worker.mjs', "const value = 'wrong'; value.toFixed(2);\n");
  const result = spawnSync(process.execPath, [compiler, '--noEmit', '-p', join(root, 'tsconfig.cloudflare.json')], { cwd: root, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stdout + result.stderr, /toFixed/);
});

await test('rejects a tracked TypeScript file in an unconfigured directory', t => {
  const root = fixture(t);
  writeFixture(root, 'scripts/new-helper.ts');
  execFileSync('git', ['add', 'scripts/new-helper.ts'], { cwd: root });

  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /scripts\/new-helper\.ts/);
});

await test('rejects new TypeScript extensions not selected by existing globs', t => {
  const root = fixture(t);
  writeFixture(root, 'src/new-module.mts');
  execFileSync('git', ['add', 'src/new-module.mts'], { cwd: root });

  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /src\/new-module\.mts/);
});

await test('rejects same-basename .ts and .tsx files when one is shadowed by TypeScript', t => {
  const root = fixture(t);
  writeFixture(root, 'tests/app.test.tsx');
  execFileSync('git', ['add', 'tests/app.test.tsx'], { cwd: root });

  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /tests\/app\.test\.tsx/);
});

await test('rejects changes that silently remove existing files from a project', t => {
  const root = fixture(t);
  writeFixture(root, 'tsconfig.m5-tests.json', JSON.stringify({
    compilerOptions: { noEmit: true },
    include: ['tests/**/*.ts'],
  }));

  const result = run(root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /src\/app\.tsx/);
  assert.match(result.stderr, /vite\.config\.ts/);
});

await test('ignores untracked TypeScript scratch files', t => {
  const root = fixture(t);
  writeFixture(root, 'scripts/untracked.ts');

  const result = run(root);
  assert.equal(result.status, 0, result.stderr);
});

await test('the referenced Node TypeScript project never emits a competing Vite configuration', t => {
  const root = mkdtempSync(join(tmpdir(), 'logbook-ts-node-build-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  writeFixture(root, 'tsconfig.node.json', readFileSync(nodeTsconfig, 'utf8'));
  writeFixture(root, 'vite.config.ts', 'export const configSentinel = 42;\n');

  // Exercise the actual compiler, not an approximation of composite's emit rules.
  const result = spawnSync(process.execPath, [compiler, '--build', 'tsconfig.node.json'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(existsSync(join(root, 'vite.config.js')), false, 'emitted JS could shadow vite.config.ts');
  assert.equal(existsSync(join(root, 'vite.config.d.ts')), false, 'declarations must not pollute the Vite config directory');
  assert.equal(existsSync(join(root, 'tsconfig.node.tsbuildinfo')), false, 'incremental metadata must remain outside the root');
  assert.equal(
    existsSync(join(root, 'node_modules/.tmp/tsconfig-node/vite.config.d.ts')),
    true,
    'composite project must still build declarations in its ignored output directory',
  );
});
