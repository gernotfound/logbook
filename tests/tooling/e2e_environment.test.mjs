import { describe, expect, it } from 'vitest';
import { assertLoopbackE2eUrl, createIsolatedE2eEnvironment } from '../../scripts/e2e-environment.mjs';
import { needsAlternatePwaBuild } from '../../scripts/e2e-safari-workers.mjs';
import { withoutLegacyBackend } from '../../scripts/public-frontend-environment.mjs';

describe('E2E runner isolation', () => {
  it('replaces inherited Production Firebase and API addresses and removes deployment secrets', () => {
    const inherited = {
      PATH: '/usr/bin',
      CI: 'true',
      VITE_FIREBASE_PROJECT_ID: 'production-project',
      VITE_ACCOUNT_DELETION_API_ORIGIN: 'https://production.example',
      VITE_ACCOUNT_INACTIVITY_TRACKING: 'true',
      VITE_EXTRA_FUTURE_ENDPOINT: 'https://production.example',
      FIREBASE_HOSTING_DEPLOY: 'production',
      FIREBASE_ADMIN_PRIVATE_KEY: 'private',
      GOOGLE_APPLICATION_CREDENTIALS: '/secrets/service-account.json',
      CRON_SECRET: 'secret',
      PUBLIC_CANDIDATE_APP_ORIGIN: 'https://thelogbook-frontend.example.workers.dev',
      LOGBOOK_E2E_NEXT_URL: 'https://production.example',
      LOGBOOK_E2E_NEXT_VERSION: 'inherited',
      LOGBOOK_TEST_URL: 'https://retired.example',
      CLOUDFLARE_APP_ORIGIN: 'https://retired.example',
      PUBLIC_APP_ORIGIN: 'https://retired.example',
      FIREBASE_CONFIG: 'synthetic',
      GCLOUD_PROJECT: 'synthetic',
      GOOGLE_CLOUD_PROJECT: 'synthetic',
    };
    const safe = createIsolatedE2eEnvironment(inherited);
    expect(safe.PATH).toBe('/usr/bin');
    expect(safe.CI).toBe('true');
    expect(safe.VITE_FIREBASE_API_KEY).toBe('');
    expect(safe.VITE_FIREBASE_AUTH_DOMAIN).toBe('');
    expect(safe.VITE_FIREBASE_PROJECT_ID).toBe('');
    expect(safe.VITE_FIREBASE_APP_ID).toBe('');
    expect(safe.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY).toBe('');
    expect(safe.VITE_ACCOUNT_DELETION_API_ORIGIN).toBe('');
    expect(safe.VITE_ACCOUNT_INACTIVITY_TRACKING).toBe('false');
    expect(safe.VITE_EXTRA_FUTURE_ENDPOINT).toBeUndefined();
    expect(safe.FIREBASE_HOSTING_DEPLOY).toBeUndefined();
    expect(safe.FIREBASE_ADMIN_PRIVATE_KEY).toBeUndefined();
    expect(safe.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
    expect(safe.CRON_SECRET).toBeUndefined();
    expect(safe.PUBLIC_CANDIDATE_APP_ORIGIN).toBeUndefined();
    expect(safe.PUBLIC_APP_ORIGIN).toBeUndefined();
    expect(safe.FIREBASE_CONFIG).toBeUndefined();
    expect(safe.GCLOUD_PROJECT).toBeUndefined();
    expect(safe.GOOGLE_CLOUD_PROJECT).toBeUndefined();
    expect(safe.LOGBOOK_TEST_URL).toBeUndefined();
    expect(safe.CLOUDFLARE_APP_ORIGIN).toBeUndefined();
    expect(safe.LOGBOOK_E2E_NEXT_URL).toBeUndefined();
    expect(safe.LOGBOOK_E2E_NEXT_VERSION).toBeUndefined();
    expect(inherited.VITE_FIREBASE_PROJECT_ID).toBe('production-project');
  });

  it('scrubs retired provider env even when a Cloudflare asset build inherits local secrets', () => {
    const inherited = {
      PATH: '/usr/bin',
      CLOUDFLARE_APP_ORIGIN: 'https://thelogbook.me',
      LOGBOOK_BUILD_SHA: 'candidate',
      FIREBASE_HOSTING_DEPLOY: 'production',
      GCLOUD_PROJECT: 'synthetic',
      GOOGLE_CLOUD_PROJECT: 'synthetic',
      VITE_FIREBASE_DATABASE_URL: 'https://legacy.example',
      VITE_FIREBASE_APP_ID: 'legacy-id',
      VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: 'legacy-key',
      VITE_VERCEL_ANALYTICS_ID: 'legacy-analytics',
      VITE_ACCOUNT_DELETION_OTHER_SECRET: 'retired',
      VITE_ACCOUNT_INACTIVITY_TRACKING: 'true',
      FIREBASE_ADMIN_PRIVATE_KEY: 'secret',
      FIREBASE_CONFIG: '{"private":"legacy"}',
      VERCEL_GIT_COMMIT_SHA: 'legacy-commit',
      VERCEL_OIDC_TOKEN: 'secret',
      PUBLIC_APP_ORIGIN: 'https://legacy.example',
      PUBLIC_CANDIDATE_APP_ORIGIN: 'https://legacy.example',
      CRON_SECRET: 'secret',
      GOOGLE_APPLICATION_CREDENTIALS: '/private/key',
    };
    const safe = withoutLegacyBackend(inherited);
    expect(safe.PATH).toBe(inherited.PATH);
    expect(safe.CLOUDFLARE_APP_ORIGIN).toBe(inherited.CLOUDFLARE_APP_ORIGIN);
    expect(safe.LOGBOOK_BUILD_SHA).toBe('candidate');
    expect(safe.FIREBASE_HOSTING_DEPLOY).toBeUndefined();
    expect(safe.GCLOUD_PROJECT).toBeUndefined();
    expect(safe.GOOGLE_CLOUD_PROJECT).toBeUndefined();
    expect(safe.VITE_FIREBASE_DATABASE_URL).toBeUndefined();
    expect(safe.VITE_FIREBASE_APP_ID).toBe('');
    expect(safe.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY).toBe('');
    expect(safe.VITE_VERCEL_ANALYTICS_ID).toBeUndefined();
    expect(safe.VITE_ACCOUNT_DELETION_OTHER_SECRET).toBeUndefined();
    expect(safe.VITE_ACCOUNT_INACTIVITY_TRACKING).toBe('false');
    for (const key of [
      'FIREBASE_ADMIN_PRIVATE_KEY', 'FIREBASE_CONFIG', 'VERCEL_GIT_COMMIT_SHA',
      'VERCEL_OIDC_TOKEN', 'PUBLIC_APP_ORIGIN', 'PUBLIC_CANDIDATE_APP_ORIGIN',
      'CRON_SECRET', 'GOOGLE_APPLICATION_CREDENTIALS',
    ]) expect(safe[key]).toBeUndefined();
    expect(inherited.FIREBASE_ADMIN_PRIVATE_KEY).toBe('secret');
  });

  it('removes Vercel runtime variables from the E2E child process', () => {
    const safe = createIsolatedE2eEnvironment({
      CI: 'true', VERCEL_GIT_COMMIT_SHA: 'retired', VERCEL_OIDC_TOKEN: 'secret',
      VITE_FIREBASE_STORAGE_BUCKET: 'legacy', FIREBASE_CONFIG: 'legacy',
    });
    expect(safe.CI).toBe('true');
    expect(safe.VERCEL_GIT_COMMIT_SHA).toBeUndefined();
    expect(safe.VERCEL_OIDC_TOKEN).toBeUndefined();
    expect(safe.VITE_FIREBASE_STORAGE_BUCKET).toBeUndefined();
    expect(safe.FIREBASE_CONFIG).toBeUndefined();
  });

  it('rejects Production, arbitrary paths, alternate hosts and URLs with credentials', () => {
    expect(assertLoopbackE2eUrl('http://127.0.0.1:4173')).toBe('http://127.0.0.1:4173');
    for (const unsafe of [
      'https://thelogbook.me', 'https://retired.example',
      'http://production.example:4173', 'http://localhost:4173',
      'http://127.0.0.1:4173/api', 'http://127.0.0.1:4173/?target=production',
      'http://user:password@127.0.0.1:4173', 'http://127.0.0.1',
    ]) expect(() => assertLoopbackE2eUrl(unsafe)).toThrow();
  });
  it('selects the alternate build from actual discovered PWA tests, not historical shard numbers', () => {
    const guest = '  [chromium] › e2e/pwa/pwa-upgrade.spec.ts:22:1 › guest update';
    const kinde = '  [chromium] › e2e/pwa/kinde-pwa-upgrade.spec.ts:26:1 › Kinde update';
    const unrelated = '  [chromium] › e2e/ui/refactoring-surfaces.spec.ts:38:5 › training';
    const listing = (...lines) => ['Listing tests:', ...lines, 'Total: 1 test in 1 file'].join('\n');

    expect(needsAlternatePwaBuild(['--project=chromium', '--shard=1/4'], listing(guest))).toBe(true);
    expect(needsAlternatePwaBuild(['--project=chromium', '--shard=4/4'], listing(kinde))).toBe(true);
    expect(needsAlternatePwaBuild(['--project=chromium', '--shard=2/4'], listing(unrelated))).toBe(false);
    expect(needsAlternatePwaBuild(['--project=chromium'], listing(guest, kinde))).toBe(true);
    expect(needsAlternatePwaBuild(['--project=chromium', '--grep', 'layout'], listing(unrelated))).toBe(false);
    expect(needsAlternatePwaBuild(['--project=mobile-safari'], listing(
      '  [mobile-safari] › e2e/pwa/pwa-upgrade.spec.ts:22:1 › not a Chromium journey',
    ))).toBe(false);
    expect(needsAlternatePwaBuild(['--project=chromium'], listing(
      '  [chromium] › e2e\\pwa\\kinde-pwa-upgrade.spec.ts:26:1 › Windows path',
    ))).toBe(true);
    expect(needsAlternatePwaBuild([], listing(
      'Note: e2e/pwa/kinde-pwa-upgrade.spec.ts:26:1 is not an assigned test',
      unrelated,
    ))).toBe(false);
  });

  it('refuses missing or unparsable discovery rather than guessing shard 2/4', () => {
    expect(() => needsAlternatePwaBuild(['--project=chromium', '--shard=2/4'])).toThrow(/--list output required/);
    expect(() => needsAlternatePwaBuild(['--project=chromium'], '')).toThrow(/--list output required/);
    expect(() => needsAlternatePwaBuild(['--project=chromium'], 'Total: 0 tests')).toThrow(/recognized test identities/);
  });

});
