import { describe, expect, it } from 'vitest';
import { assertLoopbackE2eUrl, createIsolatedE2eEnvironment } from '../../scripts/e2e-environment.mjs';
import { needsAlternatePwaBuild } from '../../scripts/e2e-safari-workers.mjs';

describe('E2E runner isolation', () => {
  it('replaces inherited Production Firebase and API addresses and removes deployment secrets', () => {
    const inherited = {
      PATH: '/usr/bin',
      CI: 'true',
      VITE_FIREBASE_PROJECT_ID: 'production-project',
      VITE_ACCOUNT_DELETION_API_ORIGIN: 'https://production.example',
      VITE_EXTRA_FUTURE_ENDPOINT: 'https://production.example',
      FIREBASE_HOSTING_DEPLOY: 'production',
      FIREBASE_ADMIN_PRIVATE_KEY: 'private',
      GOOGLE_APPLICATION_CREDENTIALS: '/secrets/service-account.json',
      CRON_SECRET: 'secret',
      PUBLIC_CANDIDATE_APP_ORIGIN: 'https://thelogbook-frontend.example.workers.dev',
      LOGBOOK_E2E_NEXT_URL: 'https://production.example',
      LOGBOOK_E2E_NEXT_VERSION: 'inherited',
      LOGBOOK_TEST_URL: 'https://thelogbook.web.app',
    };
    const safe = createIsolatedE2eEnvironment(inherited);
    expect(safe.PATH).toBe('/usr/bin');
    expect(safe.CI).toBe('true');
    expect(safe.VITE_FIREBASE_PROJECT_ID).toBe('demo-logbook-audit');
    expect(safe.VITE_ACCOUNT_DELETION_API_ORIGIN).toBe('http://127.0.0.1:9');
    expect(safe.VITE_EXTRA_FUTURE_ENDPOINT).toBeUndefined();
    expect(safe.FIREBASE_HOSTING_DEPLOY).toBeUndefined();
    expect(safe.FIREBASE_ADMIN_PRIVATE_KEY).toBeUndefined();
    expect(safe.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
    expect(safe.CRON_SECRET).toBeUndefined();
    expect(safe.PUBLIC_CANDIDATE_APP_ORIGIN).toBeUndefined();
    expect(safe.LOGBOOK_TEST_URL).toBeUndefined();
    expect(safe.LOGBOOK_E2E_NEXT_URL).toBeUndefined();
    expect(safe.LOGBOOK_E2E_NEXT_VERSION).toBeUndefined();
    expect(inherited.VITE_FIREBASE_PROJECT_ID).toBe('production-project');
  });

  it('rejects Production, arbitrary paths, alternate hosts and URLs with credentials', () => {
    expect(assertLoopbackE2eUrl('http://127.0.0.1:4173')).toBe('http://127.0.0.1:4173');
    for (const unsafe of [
      'https://thelogbook.web.app', 'https://logbook-gnf.vercel.app',
      'http://production.example:4173', 'http://localhost:4173',
      'http://127.0.0.1:4173/api', 'http://127.0.0.1:4173/?target=production',
      'http://user:password@127.0.0.1:4173', 'http://127.0.0.1',
    ]) expect(() => assertLoopbackE2eUrl(unsafe)).toThrow();
  });
  it('selects the alternate PWA bundle only for the verified Chromium upgrade shard', () => {
    expect(needsAlternatePwaBuild(['--project=chromium', '--shard=1/4'])).toBe(false);
    expect(needsAlternatePwaBuild(['--project=chromium', '--shard=2/4'])).toBe(true);
    expect(needsAlternatePwaBuild(['--project=chromium', '--shard=3/4'])).toBe(false);
    expect(needsAlternatePwaBuild(['--project', 'chromium', '--shard', '4/4'])).toBe(false);
    expect(needsAlternatePwaBuild(['--project=chromium'])).toBe(true);
    expect(needsAlternatePwaBuild(['--project=chromium', '--shard=1/5'])).toBe(true);
    expect(needsAlternatePwaBuild(['--project=chromium', '--shard=1/4', '--grep', 'PWA'])).toBe(true);
    expect(needsAlternatePwaBuild(['--project=chromium', '--shard=1/4', 'e2e/pwa/pwa-upgrade.spec.ts'])).toBe(true);
    expect(needsAlternatePwaBuild(['--project=chromium', '--shard=1/4', '--shard=2/4'])).toBe(true);
    expect(needsAlternatePwaBuild([])).toBe(true);
    expect(needsAlternatePwaBuild(['--project=unknown'])).toBe(true);
    expect(needsAlternatePwaBuild(['--project=mobile-safari', '--shard=1/4'])).toBe(false);
  });

  it('only skips the alternate PWA build when the requested project is exclusively mobile-safari', () => {
    expect(needsAlternatePwaBuild([])).toBe(true);
    expect(needsAlternatePwaBuild(['--project=chromium', '--shard=1/4'])).toBe(false);
    expect(needsAlternatePwaBuild(['--project', 'chromium', '--shard=2/4'])).toBe(true);
    expect(needsAlternatePwaBuild(['--project=mobile-safari', '--shard=1/4'])).toBe(false);
    expect(needsAlternatePwaBuild(['--project', 'mobile-safari'])).toBe(false);
    expect(needsAlternatePwaBuild(['--project=mobile-safari', '--project=chromium'])).toBe(true);
    expect(needsAlternatePwaBuild(['--project=unknown'])).toBe(true);
  });

});
