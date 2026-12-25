import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspectChartjsStartupChunk } from './inspect-chartjs-startup-chunk.mjs';

function writeDist(files) {
  const root = mkdtempSync(join(tmpdir(), 'logbook-chartjs-chunk-'));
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
  'chartjs-dddddddd.js': 'import{a}from"./vendor-bbbbbbbb.js";export{Chart as c};',
  'WeightChart-eeeeeeee.js': 'import{c}from"./chartjs-dddddddd.js";import{a}from"./vendor-bbbbbbbb.js";',
  'WeeklyVolumeChart-ffffffff.js': 'import{c}from"./chartjs-dddddddd.js";import{a}from"./vendor-bbbbbbbb.js";',
  'VolumeCaloriesCorrelationChart-gggggggg.js': 'import{c}from"./chartjs-dddddddd.js";import{a}from"./vendor-bbbbbbbb.js";',
  'rolldown-runtime-cccccccc.js': 'export{}',
};

void test('lazy chartjs split keeps React in vendor and off the startup graph', t => {
  const root = writeDist(validFiles);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(inspectChartjsStartupChunk(root), []);
});

void test('startup import of chartjs is rejected', t => {
  const root = writeDist({
    ...validFiles,
    'index-aaaaaaaa.js': 'import{a}from"./vendor-bbbbbbbb.js";import{h,m}from"./chartjs-dddddddd.js";',
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.match(inspectChartjsStartupChunk(root).join('\n'), /index chunk must not statically import chartjs|startup graph must not include the chartjs chunk/);
});

void test('React runtime welded into chartjs is rejected', t => {
  const root = writeDist({
    ...validFiles,
    'chartjs-dddddddd.js': 'var t=Symbol.for(`react.transitional.element`);export{t as h};',
    'vendor-bbbbbbbb.js': 'import{h}from"./chartjs-dddddddd.js";export{h as a};',
    'index-aaaaaaaa.js': 'import{h,m}from"./chartjs-dddddddd.js";',
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const failures = inspectChartjsStartupChunk(root).join('\n');
  assert.match(failures, /chartjs chunk must not contain the React runtime/);
  assert.match(failures, /vendor chunk must contain the React runtime/);
});

void test('a second React runtime copy is rejected', t => {
  const root = writeDist({
    ...validFiles,
    'chartjs-dddddddd.js': 'var t=Symbol.for(`react.transitional.element`);import{a}from"./vendor-bbbbbbbb.js";',
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.match(inspectChartjsStartupChunk(root).join('\n'), /React runtime must live only in vendor/);
});
