import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { relative, resolve, isAbsolute } from 'node:path';
import { createRequire } from 'node:module';
import { trialCases } from '../stryker.trial.config.mjs';
import { validateMutationSelection } from './check-mutation-selection.mjs';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const require = createRequire(import.meta.url);
const testFile = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const nativeNodeTestFile = /\.node\.mjs$/;

// Node's test runner is invoked by dedicated npm scripts rather than Vitest.
// Trace the canonical PWA gate, including nested npm run leaves, so a newly
// tracked Cloudflare suite cannot silently fall outside CI.
export function discoverNativeNodeTests(scripts, entry = 'test:pwa:m7') {
  const selected = [];
  const visit = (script, ancestors) => {
    if (ancestors.includes(script)) throw new Error('recursive Node test script: ' + [...ancestors, script].join(' -> '));
    const command = scripts[script];
    if (typeof command !== 'string') throw new Error('missing Node test script: ' + script);
    for (const step of command.split(/\s*&&\s*/)) {
      const npm = step.trim().match(/^npm run ([\w:-]+)$/);
      if (npm) {
        visit(npm[1], [...ancestors, script]);
        continue;
      }
      const node = step.trim().match(/^node --test (.+)$/);
      if (!node) continue;
      for (const argument of node[1].trim().split(/\s+/)) {
        if (nativeNodeTestFile.test(argument)) selected.push(argument.replace(/^\.\//, ''));
      }
    }
  };
  visit(entry, []);
  return selected;
}
const vitestExecutable = resolve(root, 'node_modules/vitest/vitest.mjs');
const execFileAsync = promisify(execFile);

export function compareAssignments(expectedItems, assignments, label) {
  const expected = new Set(expectedItems);
  const owners = new Map();
  const failures = [];
  for (const [runner, items] of Object.entries(assignments)) {
    if (!items.length) failures.push(label + ': empty runner ' + runner);
    for (const item of items) {
      if (!expected.has(item)) failures.push(label + ': unexpected ' + item + ' in ' + runner);
      const previous = owners.get(item);
      if (previous) failures.push(label + ': duplicate ' + item + ' in ' + previous + ' and ' + runner);
      else owners.set(item, runner);
    }
  }
  for (const item of expected) {
    if (!owners.has(item)) failures.push(label + ': undiscovered ' + item);
  }
  return failures;
}

// Keep shared setup at tests/ root, but require executable tests to have a domain owner.
export function validateStressAssignment(files, selected) {
  const shouldBeStress = files.filter(file => file.startsWith('tests/stress/'));
  const selectedSet = new Set(selected);
  const issues = shouldBeStress.filter(file => !selectedSet.has(file)).map(file => 'stress runner missed ' + file);
  issues.push(...selected.filter(file => !file.startsWith('tests/stress/')).map(file => 'stress runner owns non-stress ' + file));
  return issues;
}

// The math suites run with Node and the isolated storage-only setup, not
// jsdom's Firebase/browser fixture. They remain listed exactly once in CI.
export function validatePureNodeOwnership(assignments) {
  const pure = [
    "tests/analytics/r1_tdee_empirical_challenge.test.ts",
    "tests/analytics/r2_workout_report_empirical_challenge.test.ts",
    "tests/analytics/analytics.test.ts",
    "src/lib/calc/analytics.boundaries.test.ts",
    "src/lib/calc/analytics.combinations.test.ts",
    "src/lib/calc/analytics.regressions.test.ts",
    "src/lib/calc/analytics.test.ts",
    "src/lib/calc/bodyFat.test.ts",
    "src/lib/calc/dailyMacroTarget.test.ts",
    "src/lib/calc/foodSearch.test.ts",
    "src/lib/calc/homeHealthMetrics.test.ts",
    "src/lib/calc/homeTrainingMetrics.test.ts",
    "src/lib/calc/progression-history.test.ts",
    "src/lib/calc/progressionHistory.test.ts",
    "src/lib/calc/routineFromWorkout.test.ts",
    "src/lib/calc/searchPerformance.test.ts",
    "src/lib/calc/workout.volume.test.ts",
    "src/lib/calc/workoutReport.test.ts",
    "src/lib/utils/dateNavigator.test.ts",
    "src/components/Training/planning/cycleMacroVolume.test.ts",
    "src/lib/calc/progression-inputs.test.ts",
    "src/lib/calc/progression-records.test.ts",
    "src/lib/calc/progression-techniques.test.ts",
    "src/lib/calc/progression-timed.test.ts",
    "src/lib/calc/workout.search.test.ts",
    "src/lib/calc/workoutDuration.test.ts",
    "src/lib/logic.planning.test.ts",
    "src/lib/logic.test.ts",
    "src/lib/logic.workout.test.ts",
    "src/lib/nutrition/calculateCustomFoodKcal.test.ts",
    "src/lib/nutrition/calculateLoggedMealTotals.test.ts",
    "src/lib/nutrition/createLoggedMealItem.test.ts",
    "src/lib/nutrition/customFoodDraft.test.ts",
  ];
  return pure.flatMap(path => {
    const owners = Object.entries(assignments)
      .filter(([, files]) => files.includes(path))
      .map(([runner]) => runner);
    return owners.length === 1 && owners[0] === 'isolated'
      ? [] : ['Pure Node suite must be assigned only to isolated: ' + path
        + ' (found ' + (owners.join(', ') || 'none') + ')'];
  });
}

export function ungroupedMajorSuiteTests(files) {
  const large = new Set(['isolated', 'stress', 'training', 'ui', 'storage', 'system']);
  return files.filter(file => {
    const segments = file.split('/');
    if (segments[0] === 'e2e') return segments.length === 2 && /\.spec\.ts$/.test(file);
    return segments[0] === 'tests' && segments.length === 3 && large.has(segments[1]) && testFile.test(file);
  });
}

export function ungroupedTestFiles(files) {
  return files.filter(file => file.startsWith('tests/')
    && !file.slice('tests/'.length).includes('/') && testFile.test(file));
}

// Bound concurrency: discovery runs real CLI processes without competing unboundedly for CI resources.
export async function collectDiscoveryResults(tasks, concurrency = 2) {
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new RangeError('Invalid discovery concurrency');
  const results = new Array(tasks.length);
  const errors = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (next < tasks.length) {
      const index = next++;
      try { results[index] = await tasks[index](); }
      catch (error) { errors.push({ index, error }); }
    }
  }));
  if (errors.length) {
    errors.sort((a, b) => a.index - b.index);
    throw new Error(errors.map(({ index, error }) => 'Discovery task ' + index + ': '
      + (error instanceof Error ? error.message : String(error))).join('\n'), { cause: errors[0].error });
  }
  return results;
}

async function execute(label, command, args, lifecycle) {
  try {
    const { stdout } = await execFileAsync(command, args, {
      cwd: root,
      env: { ...process.env, npm_lifecycle_event: lifecycle, NO_COLOR: '1', FORCE_COLOR: '0' },
      encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    throw new Error(label + ': failed to list tests: '
      + (error instanceof Error ? error.message : String(error))
      + (error?.stderr ? '\n' + error.stderr : ''), { cause: error });
  }
}

function normalizeFile(file) {
  const unix = file.replaceAll('\\', '/').trim();
  return (isAbsolute(unix) ? relative(root, unix) : unix.replace(/^\.\//, '')).replaceAll('\\', '/');
}

async function vitestList(label, lifecycle, config, filters = []) {
  const output = await execute(label, process.execPath, [vitestExecutable, 'list', '--filesOnly', '--config', config, ...filters], lifecycle);
  const paths = output.split(/\r?\n/).map(normalizeFile).filter(path => testFile.test(path));
  if (!paths.length) throw new Error(label + ': Vitest reported no matching files: ' + output.slice(0, 1000));
  return paths;
}

function commandFiles(script) {
  const parts = script.trim().split(/\s+/);
  if (parts[0] !== 'vitest' || parts[1] !== 'run') throw new Error('unsupported explicit Vitest command: ' + script);
  const configIndex = parts.indexOf('--config');
  const config = configIndex === -1 ? 'vitest.config.ts' : parts[configIndex + 1];
  const files = parts.slice(2).filter((part, index, all) => part !== '--config' && (index === 0 || all[index - 1] !== '--config'));
  if (!files.length || files.some(file => !testFile.test(file))) throw new Error('explicit test list missing: ' + script);
  return { config, files };
}

// Every required real-SW journey must be selected exactly once. The existing
// P3 suite is Chromium-only; both browser engines must run the P4 journeys.
export function validateUpgradeShardAssignment(shards, project = 'chromium') {
  if (project !== 'chromium' && project !== 'mobile-safari') throw new Error('Unknown Playwright project');
  const failures = [];
  for (const path of [
    'e2e/pwa/pwa-upgrade.spec.ts › two real PWA builds wait, reject unsafe reload, then activate without losing data or reloading another tab',
    'e2e/pwa/pwa-upgrade.spec.ts › network release detects a stale signed-out tab even after another tab activated the new worker',
    'e2e/pwa/kinde-pwa-upgrade.spec.ts › real two-build PWA update protects an interrupted Kinde journal and confirms its exact D1 receipt once',
    'e2e/pwa/kinde-pwa-upgrade.spec.ts › recovers a journal written offline by the previous released account PWA after online-only upgrade',
    'e2e/pwa/kinde-online-pwa-upgrade.spec.ts › real P4 PWA update preserves unsaved editor ciphertext and blocks an unverifiable reload',
    'e2e/pwa/kinde-online-pwa-upgrade.spec.ts › real P4 PWA update reconciles a committed lost ACK without resending or clearing other drafts',
  ].filter(path => project === 'chromium' || path.startsWith('e2e/pwa/kinde-online-pwa-upgrade.spec.ts › '))) {
    const assigned = Object.entries(shards)
      .flatMap(([shard, tests]) => tests.filter(test => test === path).map(() => shard));
    if (assigned.length !== 1 || !new RegExp('^' + project + '-[1-4]$').test(assigned[0])) {
      failures.push('real PWA upgrade journey ' + path + ' requires exactly one ' + project + ' shard; observed '
        + (assigned.join(', ') || 'none'));
    }
  }
  return failures;
}

export function validateReleaseNoticeCoverage(projectListings) {
  const identity = 'e2e/pwa/pwa-release-notice.spec.ts › published release notice survives Safari-style restore and reconnect without navigation';
  return ['chromium', 'mobile-safari'].flatMap(project =>
    (projectListings[project] ?? []).filter(test => test === identity).length === 1
      ? [] : ['PWA release notice must run exactly once in ' + project]);
}

export function validateKindeReplicaSafariCoverage(browserFiles, safariTests) {
  const required = browserFiles.filter(file => /^e2e\/account\/kinde-replica-[a-z-]+\.spec\.ts$/.test(file));
  const included = new Set(safariTests.map(test => test.split(' › ')[0]));
  return required.filter(file => !included.has(file))
    .map(file => 'Playwright Mobile Safari missing Kinde replica suite: ' + file);
}

export function normalizePlaywrightLocation(location) {
  const normalized = location.replaceAll('\\', '/');
  return (normalized.startsWith('e2e/') ? '' : 'e2e/') + normalized;
}

// Transpiler source locations can differ between a full --list and a shard.
// Identify the same test by its file and complete title, not a line number.
export function normalizePlaywrightTestIdentity(location, title) {
  const file = normalizePlaywrightLocation(location).replace(/:\d+:\d+$/, '');
  return file + ' › ' + title.trim();
}

// CI normally enables Playwright's HTML reporter. Parallel --list processes
// must use a stdout-only reporter or they race on playwright-report/index.html.
export function playwrightDiscoveryArgs(project, shard) {
  const args = ['test', '--list', '--reporter=list', '--project=' + project];
  if (shard) args.push('--shard=' + shard + '/4');
  return args;
}

async function playwrightList(project, shard) {
  const args = [require.resolve('@playwright/test/cli'), ...playwrightDiscoveryArgs(project, shard)];
  const output = await execute('Playwright ' + project + (shard || 'all'), process.execPath, args, 'test:e2e');
  const tests = [];
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/^\s*\[(chromium|mobile-safari)\]\s+›\s+((?:e2e\/)?[^\s:]+\.spec\.ts:\d+:\d+)\s+›\s+(.+)$/);
    if (match) {
      if (match[1] !== project) throw new Error('Unexpected Playwright project ' + match[1]);
      tests.push(normalizePlaywrightTestIdentity(match[2], match[3]));
    }
  }
  if (!tests.length) throw new Error('No Playwright tests parsed for ' + project + ': ' + output.slice(0, 1500));
  return tests;
}

async function verify() {
  const trackedFiles = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0').filter(Boolean).map(normalizeFile);
  const tracked = trackedFiles.filter(file => testFile.test(file));
  const nodeTests = tracked.filter(file => !file.startsWith('e2e/'));
  const browserFiles = tracked.filter(file => file.startsWith('e2e/'));
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const m7 = commandFiles(pkg.scripts['test:m7']);
  const specs = [
    ['general', () => vitestList('general', 'test', 'vitest.config.ts')],
    ['isolated', () => vitestList('isolated', 'test:isolated', 'vitest.isolated.config.ts')],
    ['hardening', () => vitestList('hardening', 'test:hardening', 'vitest.hardening.config.ts')],
    ['stress', () => vitestList('stress', 'test:stress', 'vitest.stress.config.ts')],
    ['fuzz', () => vitestList('fuzz', 'test:fuzz', 'vitest.fuzz.config.ts')],
    ['recovery', () => vitestList('recovery', 'test:recovery', 'vitest.recovery.config.ts')],
    ['gc', () => vitestList('gc', 'test:gc', 'vitest.gc.config.ts')],
    ['emulator', () => vitestList('emulator', 'test:rules', 'vitest.emulator.config.ts')],
    ['m7', () => vitestList('m7', 'test:m7', m7.config, m7.files)],
    ...pkg.scripts['test:m8'].split(/\s*&&\s*/).map((script, index) => {
      const m8 = commandFiles(script);
      const name = 'm8-' + (index + 1);
      return [name, () => vitestList(name, 'test:m8', m8.config, m8.files)];
    }),
  ];
  const runners = Object.fromEntries(await collectDiscoveryResults(specs.map(
    ([name, run]) => async () => [name, await run()],
  )));
  const failures = compareAssignments(nodeTests, runners, 'Vitest/Node');
  failures.push(...validatePureNodeOwnership(runners));
  const nativeNodeTests = trackedFiles.filter(file => nativeNodeTestFile.test(file));
  failures.push(...compareAssignments(nativeNodeTests, {
    'node --test': discoverNativeNodeTests(pkg.scripts),
  }, 'Native Node'));
  failures.push(...validateStressAssignment(nodeTests, runners.stress));
  failures.push(...validateMutationSelection(trialCases, trackedFiles));
  const ungrouped = ungroupedTestFiles(nodeTests);
  const misplaced = ungroupedMajorSuiteTests(tracked);
  if (misplaced.length) failures.push('Large and specialized test suites need functional subfolders: ' + misplaced.join(', '));
  if (ungrouped.length) failures.push('Tests must be grouped under tests/<area>/: ' + ungrouped.join(', '));
  const browserSpecs = ['chromium', 'mobile-safari'].flatMap(project => [
    [project, () => playwrightList(project)],
    ...[1, 2, 3, 4].map(shard => [project + '-' + shard, () => playwrightList(project, shard)]),
  ]);
  const browserResults = Object.fromEntries(await collectDiscoveryResults(browserSpecs.map(
    ([name, run]) => async () => [name, await run()],
  )));
  const projectListings = {};
  for (const project of ['chromium', 'mobile-safari']) {
    const full = browserResults[project];
    projectListings[project] = full;
    const shards = Object.fromEntries([1, 2, 3, 4].map(shard => [project + '-' + shard, browserResults[project + '-' + shard]]));
    failures.push(...compareAssignments(full, shards, 'Playwright ' + project));
    failures.push(...validateUpgradeShardAssignment(shards, project));
  }
  failures.push(...validateKindeReplicaSafariCoverage(browserFiles, projectListings['mobile-safari']));
  failures.push(...validateReleaseNoticeCoverage(projectListings));
  const browserSeen = [...new Set(Object.values(projectListings).flat().map(test => test.split(' › ')[0]))];
  const browserMissing = browserFiles.filter(file => !browserSeen.includes(file));
  const browserUnexpected = browserSeen.filter(file => !browserFiles.includes(file));
  for (const file of browserMissing) failures.push('Playwright: spec without runnable tests ' + file);
  for (const file of browserUnexpected) failures.push('Playwright: untracked spec ' + file);
  if (failures.length) throw new Error(failures.join('\n'));
  console.log('Test discovery verified: ' + nodeTests.length + ' Vitest files and ' + nativeNodeTests.length + ' native Node test files assigned once; ' + browserFiles.length + ' Playwright spec files, ' + projectListings.chromium.length + ' Chromium tests, ' + projectListings['mobile-safari'].length + ' WebKit tests across 4 shards per browser.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verify().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
}
