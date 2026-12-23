import { defineConfig, devices } from '@playwright/test';
import { assertLoopbackE2eUrl } from './scripts/e2e-environment.mjs';

const testBaseURL = process.env.LOGBOOK_TEST_URL || 'http://127.0.0.1:4173';
assertLoopbackE2eUrl(testBaseURL);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // Browser contexts and the PWA upgrade proxy are test-scoped. Parallelize
  // independent journeys without changing cross-tab checks within each test.
  workers: process.env.CI ? 2 : undefined,
  // CI needs per-test durations to diagnose unbalanced shards, while preserving HTML evidence.
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'html',
  use: {
    baseURL: testBaseURL,
    // Journeys start on a device that already passed the invite page;
    // e2e/account/invite-gate.spec.ts starts without this.
    storageState: { cookies: [], origins: [{ origin: new URL(testBaseURL).origin,
      localStorage: [{ name: 'logbook_invite_entered', value: 'true' }] }] },
    trace: 'on-first-retry',
    // Capture a browser failure even when a suite intentionally disables retries.
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'mobile-safari',
      testMatch: /(accessibility|data-history-mobile|health-consent-suspended|secure-archive-device-key|refactoring-surfaces|domain-commit-multitab|guest-revocation|invite-gate|guest-network-isolation|brand-loading-layout|public-legal|pwa-release-notice|kinde-replica-(?:recovery|archive|nutrition|concurrency|exercises)|kinde-pwa-account(?:-drafts)?|kinde-online-pwa-upgrade|kinde-training-cycles|kinde-workout-session|kinde-history-edit|kinde-foreground-activity|kinde-activity-(?:steps|cardio))\.spec\.ts/,
      use: { ...devices['iPhone 13'] },
    },
  ],
});
