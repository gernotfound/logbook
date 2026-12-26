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
 * Production boundary: Chart.js must stay off the startup graph, and React
 * must live in a single vendor chunk so the PWA shell cannot initialize a
 * second dispatcher. Inspect hashed dist files, not the Vite config text.
 *
 * @param {string} distDir
 * @returns {string[]}
 */
export function inspectChartjsStartupChunk(distDir) {
  const failures = [];
  const assetsDir = join(distDir, 'assets');
  if (!existsSync(assetsDir)) {
    failures.push('production assets directory missing');
    return failures;
  }

  const files = listJs(assetsDir);
  const indexName = findExactlyOne(files, name => name.startsWith('index-'), failures, 'index');
  const chartjsName = findExactlyOne(files, name => name.startsWith('chartjs-'), failures, 'chartjs');
  const vendorName = findExactlyOne(
    files,
    name => name.startsWith('vendor-') && !name.startsWith('vendor-zod-') && !name.startsWith('vendor-dates-'),
    failures,
    'vendor',
  );

  const htmlPath = join(distDir, 'index.html');
  if (!existsSync(htmlPath)) failures.push('production index.html missing');
  else if (readFileSync(htmlPath, 'utf8').includes('chartjs-')) {
    failures.push('index.html must not reference the chartjs chunk at startup');
  }

  if (!indexName || !chartjsName || !vendorName) return failures;

  const indexSource = readAsset(assetsDir, indexName);
  const chartjsSource = readAsset(assetsDir, chartjsName);
  const vendorSource = readAsset(assetsDir, vendorName);

  if (staticImports(indexSource).includes(chartjsName) || indexSource.includes(`./${chartjsName}`)) {
    failures.push('index chunk must not statically import chartjs');
  }
  if (chartjsSource.includes(REACT_RUNTIME)) {
    failures.push('chartjs chunk must not contain the React runtime');
  }
  if (!vendorSource.includes(REACT_RUNTIME)) {
    failures.push('vendor chunk must contain the React runtime');
  }
  if (staticImports(vendorSource).includes(chartjsName) || vendorSource.includes(`./${chartjsName}`)) {
    failures.push('vendor chunk must not import chartjs');
  }

  const reactChunks = files.filter(name => readAsset(assetsDir, name).includes(REACT_RUNTIME));
  if (reactChunks.length !== 1 || reactChunks[0] !== vendorName) {
    failures.push(`React runtime must live only in vendor, found: ${reactChunks.join(', ') || 'none'}`);
  }

  const startup = startupClosure(assetsDir, indexName);
  if (startup.has(chartjsName)) {
    failures.push('startup graph must not include the chartjs chunk');
  }

  for (const prefix of LAZY_CHART_PREFIXES) {
    const chartName = findExactlyOne(files, name => name.startsWith(prefix), failures, prefix.slice(0, -1));
    if (!chartName) continue;
    const chartSource = readAsset(assetsDir, chartName);
    if (!staticImports(chartSource).includes(chartjsName)) {
      failures.push(`${chartName} must statically import chartjs when the lazy chart mounts`);
    }
    if (startup.has(chartName)) {
      failures.push(`${chartName} must stay off the startup graph`);
    }
  }

  return failures;
}
