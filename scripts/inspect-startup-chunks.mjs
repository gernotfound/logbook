import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const REACT_RUNTIME = 'react.transitional.element';
const STATIC_SPECIFIER = /(?:from|import)\s*["']\.\/([^"']+)["']/g;
const LAZY_CHART_PREFIXES = ['WeightChart-', 'WeeklyVolumeChart-', 'VolumeCaloriesCorrelationChart-'];

function listJs(assetsDir) {
  return readdirSync(assetsDir).filter(name => name.endsWith('.js'));
}

function findExactlyOne(files, predicate, failures, label) {
  const matches = files.filter(predicate);
  if (matches.length !== 1) {
    failures.push(`expected exactly one ${label} chunk, found ${matches.length}`);
    return null;
  }
  return matches[0];
}

function staticImports(source) {
  return [...source.matchAll(STATIC_SPECIFIER)].map(match => match[1]);
}

function readAsset(assetsDir, name) {
  return readFileSync(join(assetsDir, name), 'utf8');
}

function startupClosure(assetsDir, entryName) {
  const seen = new Set();
  const stack = [entryName];
  while (stack.length) {
    const name = stack.pop();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const path = join(assetsDir, name);
    if (!existsSync(path)) continue;
    for (const imported of staticImports(readFileSync(path, 'utf8'))) stack.push(imported);
  }
  return seen;
}

/**
 * Production boundary: the Home charts must stay off the startup graph, and
 * React must live in a single vendor chunk so the PWA shell cannot initialize
 * a second dispatcher. Inspect hashed dist files, not the Vite config text.
 *
 * @param {string} distDir
 * @returns {string[]}
 */
export function inspectStartupChunks(distDir) {
  const failures = [];
  const assetsDir = join(distDir, 'assets');
  if (!existsSync(assetsDir)) {
    failures.push('production assets directory missing');
    return failures;
  }

  const files = listJs(assetsDir);
  const indexName = findExactlyOne(files, name => name.startsWith('index-'), failures, 'index');
  const vendorName = findExactlyOne(
    files,
    name => name.startsWith('vendor-') && !name.startsWith('vendor-zod-') && !name.startsWith('vendor-dates-'),
    failures,
    'vendor',
  );

  const htmlPath = join(distDir, 'index.html');
  if (!existsSync(htmlPath)) failures.push('production index.html missing');

  if (!indexName || !vendorName) return failures;

  const vendorSource = readAsset(assetsDir, vendorName);

  if (!vendorSource.includes(REACT_RUNTIME)) {
    failures.push('vendor chunk must contain the React runtime');
  }

  const reactChunks = files.filter(name => readAsset(assetsDir, name).includes(REACT_RUNTIME));
  if (reactChunks.length !== 1 || reactChunks[0] !== vendorName) {
    failures.push(`React runtime must live only in vendor, found: ${reactChunks.join(', ') || 'none'}`);
  }

  const startup = startupClosure(assetsDir, indexName);

  for (const prefix of LAZY_CHART_PREFIXES) {
    const chartName = findExactlyOne(files, name => name.startsWith(prefix), failures, prefix.slice(0, -1));
    if (chartName && startup.has(chartName)) {
      failures.push(`${chartName} must stay off the startup graph`);
    }
  }

  return failures;
}
