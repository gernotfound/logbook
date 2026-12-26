import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspectStartupChunks } from './inspect-startup-chunks.mjs';

function writeDist(files) {
  const root = mkdtempSync(join(tmpdir(), 'logbook-startup-chunks-'));
  mkdirSync(join(root, 'assets'));
  for (const [name, source] of Object.entries(files)) {
    const path = name === 'index.html' ? join(root, name) : join(root, 'assets', name);
    writeFileSync(path, source);
  }
  return root;
}

const validFiles = {
  'index.html': '<script type="module" src="/assets/index-aaaaaaaa.js"></script>',
  'index-aaaaaaaa.js': 'import{a}from"./vendor-bbbbbbbb.js";import{b}from"./rolldown-runtime-cccccccc.js";',
  'vendor-bbbbbbbb.js': 'var t=Symbol.for(`react.transitional.element`);export{t as a};',
  'WeightChart-eeeeeeee.js': 'import{a}from"./vendor-bbbbbbbb.js";',
  'WeeklyVolumeChart-ffffffff.js': 'import{a}from"./vendor-bbbbbbbb.js";',
  'VolumeCaloriesCorrelationChart-gggggggg.js': 'import{a}from"./vendor-bbbbbbbb.js";',
  'rolldown-runtime-cccccccc.js': 'export{}',
};

function inspect(t, files) {
  const root = writeDist({ ...validFiles, ...files });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return inspectStartupChunks(root).join('\n');
}

void test('lazy charts and a single React vendor chunk are accepted', t => {
  assert.equal(inspect(t, {}), '');
});

void test('a chart reached from the startup graph is rejected', t => {
  assert.match(inspect(t, {
    'rolldown-runtime-cccccccc.js': 'import{h}from"./WeightChart-eeeeeeee.js";',
  }), /WeightChart-eeeeeeee\.js must stay off the startup graph/);
});

void test('a duplicated lazy chart chunk is rejected', t => {
  assert.match(inspect(t, { 'WeeklyVolumeChart-hhhhhhhh.js': '' }), /exactly one WeeklyVolumeChart chunk, found 2/);
});

void test('React outside vendor is rejected', t => {
  const failures = inspect(t, {
    'WeightChart-eeeeeeee.js': 'var t=Symbol.for(`react.transitional.element`);export{t as h};',
    'vendor-bbbbbbbb.js': 'export{h as a};',
  });
  assert.match(failures, /vendor chunk must contain the React runtime/);
  assert.match(failures, /React runtime must live only in vendor/);
});

void test('a second React runtime copy is rejected', t => {
  assert.match(inspect(t, {
    'WeightChart-eeeeeeee.js': 'var t=Symbol.for(`react.transitional.element`);import{a}from"./vendor-bbbbbbbb.js";',
  }), /React runtime must live only in vendor/);
});
