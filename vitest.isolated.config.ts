import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import { assertIsolatedVitestEnvironment, TEST_BACKEND_ORIGIN } from './scripts/vitest-env-isolation';

// This runner bypasses the jsdom base config; enforce the same fail-closed
// environment boundary before isolated persistence tests can initialize SDKs.
assertIsolatedVitestEnvironment(loadEnv('test', fileURLToPath(new URL('.', import.meta.url)), 'VITE_'));

const appVersion = process.env.npm_package_version || '0.0.0-test';

// No UI setup: this runner covers IndexedDB/domain transactions and explicitly
// selected DOM-free calculation suites without the global jsdom/Firebase fixture.
export default defineConfig({
  // Collect import timings only for the canonical CI runner, never for local or focused M8 tests.
  ...(process.env.CI && process.env.npm_lifecycle_event === 'test:isolated'
    ? { experimental: { importDurations: { print: true, limit: 12 } } }
    : {}),
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  test: {
    env: { VITE_ACCOUNT_DELETION_API_ORIGIN: TEST_BACKEND_ORIGIN },
    environment: 'node',
    setupFiles: ['./tests/isolated/browserStorageSetup.ts'],
    include: [
      'tests/isolated/**/*.test.ts',
      'tests/analytics/r1_tdee_empirical_challenge.test.ts',
      'tests/analytics/r2_workout_report_empirical_challenge.test.ts',
      'tests/analytics/analytics.test.ts',
      'src/lib/calc/analytics.boundaries.test.ts',
      'src/lib/calc/analytics.combinations.test.ts',
      'src/lib/calc/analytics.regressions.test.ts',
      'src/lib/calc/analytics.test.ts',
      'src/lib/calc/bodyFat.test.ts',
      'src/lib/calc/dailyMacroTarget.test.ts',
      'src/lib/calc/foodSearch.test.ts',
      'src/lib/calc/homeHealthMetrics.test.ts',
      'src/lib/calc/homeTrainingMetrics.test.ts',
      'src/lib/calc/progression-history.test.ts',
      'src/lib/calc/progressionHistory.test.ts',
      'src/lib/calc/routineFromWorkout.test.ts',
      'src/lib/calc/searchPerformance.test.ts',
      'src/lib/calc/workout.volume.test.ts',
      'src/lib/calc/workoutReport.test.ts',
      'src/lib/utils/dateNavigator.test.ts',
      'src/components/Training/planning/cycleMacroVolume.test.ts',
      'src/lib/calc/progression-inputs.test.ts',
      'src/lib/calc/progression-records.test.ts',
      'src/lib/calc/progression-techniques.test.ts',
      'src/lib/calc/progression-timed.test.ts',
      'src/lib/calc/workout.search.test.ts',
      'src/lib/calc/workoutDuration.test.ts',
      'src/lib/logic.planning.test.ts',
      'src/lib/logic.test.ts',
      'src/lib/logic.workout.test.ts',
      'src/lib/nutrition/calculateCustomFoodKcal.test.ts',
      'src/lib/nutrition/calculateLoggedMealTotals.test.ts',
      'src/lib/nutrition/createLoggedMealItem.test.ts',
      'src/lib/nutrition/customFoodDraft.test.ts',
    ],
    exclude: process.env.npm_lifecycle_event === 'test:isolated' ? ['tests/isolated/domain/m8_domain_commit.test.ts'] : [],
    maxWorkers: 2,
  },
});
