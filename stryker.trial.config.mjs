// Diagnostic mutation testing only. The normal M8 gate and production remain unchanged.
// This selection is deliberately bounded: Stryker's Vitest runner cannot run Playwright
// browser tests or the node:test Cloudflare suites.
const localRepositorySuites = [
  "tests/isolated/storage/localRepository.test.ts",
  "tests/isolated/storage/localRepository.commits.test.ts",
];

export const trialCases = {
  "secure-control-recovery": {
    "mutate": ["src/lib/sync/secureArchiveControlRecovery.ts"],
    "testFiles": ["tests/isolated/storage/secureArchiveControlRecovery.test.ts", "tests/isolated/storage/secure_archive_migration.test.ts"],
    "runner": "isolated"
  },
  "secure-archive-session": {
    "mutate": ["src/lib/sync/secureArchiveSession.ts"],
    "testFiles": ["tests/isolated/storage/secureArchiveSession.test.ts", "tests/isolated/storage/secure_archive_indexeddb.test.ts", "tests/isolated/storage/secureArchiveRepository.test.ts"],
    "runner": "isolated"
  },
  "secure-archive-repository": {
    "mutate": ["src/lib/sync/secureArchiveRepository.ts"],
    "testFiles": ["tests/isolated/storage/secure_archive_indexeddb.test.ts", "tests/isolated/storage/secureArchiveRepository.test.ts"],
    "runner": "isolated"
  },
  "archive-bootstrap": {
    "mutate": ["src/lib/sync/localArchiveBootstrap.ts"],
    "testFiles": [...localRepositorySuites, "tests/isolated/storage/localArchiveBootstrap.test.ts"],
    "runner": "isolated"
  },
  "csv": {
    "mutate": [
      "src/lib/csvExport.ts:7-25"
    ],
    "testFiles": [
      "tests/portability/csv_export_builder.test.ts",
      "tests/portability/csv_injection.test.tsx"
    ]
  },
  "meal-totals": {
    "mutate": [
      "src/lib/nutrition/calculateLoggedMealTotals.ts",
      "src/lib/utils/rounding.ts"
    ],
    "testFiles": [
      "src/lib/nutrition/calculateLoggedMealTotals.test.ts",
      "src/lib/nutrition/createLoggedMealItem.test.ts"
    ]
  },
  "meal-item": {
    "mutate": [
      "src/lib/nutrition/createLoggedMealItem.ts"
    ],
    "testFiles": [
      "src/lib/nutrition/createLoggedMealItem.test.ts"
    ]
  },
  "workout-duration": {
    "mutate": [
      "src/lib/calc/workoutDuration.ts"
    ],
    "testFiles": [
      "src/lib/calc/workoutDuration.test.ts"
    ]
  },
  "secure-id": {
    "mutate": [
      "src/lib/utils/date.ts:12-33"
    ],
    "testFiles": [
      "tests/schema/secure_id_generation.test.ts"
    ]
  },
  "cycle-limits": {
    "mutate": [
      "src/lib/calc/cycleLimits.ts"
    ],
    "testFiles": [
      "tests/training/cycles/training_cycle_limits.test.ts"
    ]
  },
  "last-write-merge": {
    "mutate": ["src/lib/sync/lastWriteMerge.ts"],
    "testFiles": ["tests/isolated/sync/lastWriteMerge.test.ts"],
    "runner": "isolated"
  },
  "local-tab-merge": {
    "mutate": ["src/lib/sync/localSnapshotCommit.ts"],
    "testFiles": ["tests/isolated/storage/localTabMerge.test.ts", "tests/isolated/storage/localRepository.commits.test.ts"],
    "runner": "isolated"
  },
  "business-normalization": {
    "mutate": ["src/lib/sync/businessNormalizationIntegrity.ts"],
    "testFiles": ["tests/isolated/domain/businessNormalizationIntegrity.test.ts"],
    "runner": "isolated"
  },
};
const area = process.env.STRYKER_AREA ?? 'csv';

if (!Object.hasOwn(trialCases, area)) {
  throw new Error('Unknown Stryker area: ' + area);
}
export default {
  testRunner: 'vitest',
  // Stryker 10.1.1 rewrites tsconfig.json via an API removed from TypeScript 7.
  // The non-existent optional path suppresses that rewrite in this trial only.
  // Keep TypeScript checking in the normal M8 gate, not in this mutation sandbox.
  tsconfigFile: 'coverage/stryker-no-tsconfig-rewrite.json',
  vitest: {
    configFile: 'vitest.mutation.config.mjs',
    related: false,
    pool: 'forks',
  },
  mutate: trialCases[area].mutate,
  coverageAnalysis: 'perTest',
  concurrency: 2,
  reporters: ['clear-text', 'progress', 'json', 'html'],
  jsonReporter: { fileName: 'coverage/mutation-trial/mutation.json' },
  htmlReporter: { fileName: 'coverage/mutation-trial/index.html' },
  tempDirName: 'coverage/stryker-sandbox',
  thresholds: { high: 80, low: 60, break: null },
};
