import { expect, it } from 'vitest';
import viteConfig, { assertNoBundledClientDiagnostics, assertNoRetiredPublicProviders, resolvePublicBuildSha } from '../../vite.config';

const sourceAtRepoRoot = (path: string) => process.cwd().replaceAll('\\', '/') + '/' + path;

it('allows only the ordinary Firebase client SDK and inert OpenTelemetry API', () => {
  expect(() => assertNoBundledClientDiagnostics([
    '/work/node_modules/@firebase/auth/dist/esm/index.esm.js',
    '/work/node_modules/@firebase/firestore/dist/index.esm.js',
    '/work/node_modules/firebase/app/dist/index.esm.js',
    '/work/node_modules/@opentelemetry/api/build/esm/index.js',
    '/work/src/lib/firebase.ts',
  ])).not.toThrow();
});

it.each([
  '/work/node_modules/@firebase/crashlytics/dist/index.esm.js',
  '/work/node_modules/firebase/crashlytics/dist/index.js',
  '/work/node_modules/@firebase/crashlytics-compat/dist/index.js',
  '/work/node_modules/firebase/compat/crashlytics/dist/index.js',
  '/work/node_modules/@firebase/analytics/dist/index.js',
  '/work/node_modules/@firebase/analytics-compat/dist/index.js',
  '/work/node_modules/firebase/analytics/dist/index.js',
  '/work/node_modules/firebase/compat/analytics/dist/index.js',
  '/work/node_modules/@firebase/performance/dist/index.js',
  '/work/node_modules/@firebase/performance-compat/dist/index.js',
  '/work/node_modules/firebase/performance/dist/index.js',
  '/work/node_modules/firebase/compat/performance/dist/index.js',
  'C:\\work\\node_modules\\firebase\\compat\\analytics\\dist\\index.js',
  '/work/node_modules/@opentelemetry/browser-instrumentation/build/index.js',
  '/work/node_modules/@opentelemetry/exporter-logs-otlp-http/build/index.js',
  '/work/node_modules/@opentelemetry/instrumentation-fetch/build/index.js',
  '/work/node_modules/@opentelemetry/sdk-trace-web/build/index.js',
  'C:\\work\\node_modules\\@firebase\\crashlytics\\dist\\index.js',
  '/work/node_modules/mixed/node_modules/@opentelemetry/sdk-logs/build/index.js',
])('rejects diagnostic SDK module in generated bundle: %s', id => {
  expect(() => assertNoBundledClientDiagnostics([id])).toThrow(
    /External client error monitoring module forbidden in production bundle/,
  );
});

it('also rejects the diagnostic module when mixed with ordinary chunks', () => {
  expect(() => assertNoBundledClientDiagnostics([
    '/work/node_modules/firebase/auth/dist/index.js',
    '/work/node_modules/@firebase/crashlytics/dist/index.js',
    '/work/node_modules/firebase/firestore/dist/index.js',
  ])).toThrow(/@firebase\/crashlytics/);
});


it('accepts provider-free public application and third-party modules', () => {
  expect(() => assertNoRetiredPublicProviders([
    '/work/src/main.tsx',
    '/work/src/lib/auth/kindeCandidateClient.ts',
    '/work/src/lib/auth/kindeCandidateFitnessRealm.ts',
    '/work/src/lib/catalog/staticCatalogAdapter.ts',
    '/work/src/lib/sync/cloudflareJournalCandidate.ts',
    '/work/node_modules/@opentelemetry/api/build/esm/index.js',
    '/work/node_modules/@noble/ciphers/aes.js',
    '/work/node_modules/@firebaseish/not-a-provider/index.js',
    '/work/node_modules/@vercelish/not-a-provider/index.js',
    '/work/vendor/firebase-not-sdk.js',
    '/work/src/lib/api/client.ts',
    '/work/src/lib/serverClient.ts',
  ])).not.toThrow();
});

it.each([
  '/work/node_modules/firebase/app/dist/index.mjs',
  '/work/node_modules/firebase/compat/auth/dist/index.js',
  '/work/node_modules/@firebase/auth/dist/esm/index.esm.js',
  '/work/node_modules/@firebase/app-check/dist/index.js',
  '/work/node_modules/firebase-admin/app/index.js',
  '/work/node_modules/@vercel/analytics/dist/index.js',
  '/work/node_modules/deep/node_modules/@vercel/edge-config/dist/index.mjs',
  '/work/node_modules/nested/node_modules/@firebase/firestore/dist/index.js',
  'C:\\work\\node_modules\\firebase\\firestore\\dist\\index.js',
  '/work/src/lib/db.ts',
  '/work/src/lib/_dbBase.ts',
  '/work/src/lib/cloudPayloadLegacy.ts',
  '/work/src/lib/healthConsentRecovery.ts',
  '/work/src/lib/healthConsentLegacyIdentity.ts',
  '/work/src/lib/db/backupSnapshot.ts',
  '/work/src/lib/db/backupSnapshotLegacy.ts',
  '/work/src/lib/sync/transactionWriter.ts',
  '/work/src/lib/sync/replicateJournal.ts',
  '/work/src/lib/sync/cloudAccountKeyAccess.ts',
  '/work/src/contexts/AuthContextDef.ts',
  '/work/src/contexts/auth/legacyIdentityReader.ts',
  '/work/src/contexts/auth/legacyJournalWriter.ts',
  '/work/src/contexts/auth/migrateGuestAccount.ts',
  '/work/src/lib/firebase.ts',
  '/work/src/lib/appCheck.ts',
  '/work/src/lib/backendApi.ts',
  '/work/src/lib/healthConsentFirebaseTransport.ts',
  '/work/src/lib/healthDataErasureTransport.ts',
  '/work/src/lib/db/db_account.ts',
  '/work/src/lib/db/accountDeletionTransport.ts',
  '/work/src/lib/catalog/firestoreCatalogAdapter.ts',
  '/work/src/lib/sync/firebaseReplicaProtocol.ts',
  '/work/src/contexts/AuthContext.tsx',
  sourceAtRepoRoot('api/account-deletion.ts'),
  sourceAtRepoRoot('server/accountDeletion/runner.ts'),
  sourceAtRepoRoot('server/accountDeletion/nested/cleanup.mjs'),
  sourceAtRepoRoot('api/deletion/legacy.ts'),
  '/work/src/lib/db.ts?rollup-module',
])('rejects retired provider module in a public emitted chunk: %s', id => {
  expect(() => assertNoRetiredPublicProviders([id]))
    .toThrow(/Firebase\/Vercel module forbidden in public Cloudflare bundle/);
});

it('rejects a retired SDK even after unrelated and lazy-loaded modules', () => {
  expect(() => assertNoRetiredPublicProviders([
    '/work/src/main.tsx',
    '/work/src/lib/auth/kindeCandidateFitnessRealm.ts',
    '/work/node_modules/firebase/auth/dist/index.js',
  ])).toThrow(/node_modules\/firebase\/auth/);
});


it('wires the public provider guard into the actual Rollup generateBundle hook', () => {
  const plugins = (viteConfig as { plugins?: unknown[] }).plugins ?? [];
  const guard = plugins.find((plugin): plugin is {
    name: string;
    generateBundle: (output: unknown, bundle: unknown) => void;
  } => typeof plugin === 'object' && plugin !== null &&
    'name' in plugin && plugin.name === 'thelogbook-no-client-error-monitoring' &&
    'generateBundle' in plugin && typeof plugin.generateBundle === 'function');
  expect(guard).toBeDefined();
  const cleanBundle = {
    'assets/app.js': {
      type: 'chunk',
      modules: { '/work/src/main.tsx': {}, '/work/src/lib/auth/kindeCandidateClient.ts': {} },
    },
  };
  expect(() => guard!.generateBundle({}, cleanBundle)).not.toThrow();
  const injectedLazyBundle = {
    ...cleanBundle,
    'assets/legacy-lazy.js': {
      type: 'chunk',
      modules: { '/work/node_modules/@firebase/auth/dist/index.js': {} },
    },
  };
  expect(() => guard!.generateBundle({}, injectedLazyBundle))
    .toThrow(/Firebase\/Vercel module forbidden in public Cloudflare bundle/);
});

it('uses only GitHub or explicitly supplied Cloudflare release revisions, never a Vercel SHA', () => {
  expect(resolvePublicBuildSha({ VERCEL_GIT_COMMIT_SHA: 'retired-deploy' })).toBe('dev');
  expect(resolvePublicBuildSha({ VERCEL_GIT_COMMIT_SHA: 'retired-deploy', GITHUB_SHA: 'github-commit' }))
    .toBe('github-commit');
  expect(resolvePublicBuildSha({
    LOGBOOK_BUILD_SHA: 'verified-main',
    EXPECTED_SHA: 'candidate',
    GITHUB_SHA: 'github-commit',
    VERCEL_GIT_COMMIT_SHA: 'retired-deploy',
  })).toBe('verified-main');
  expect(resolvePublicBuildSha({ EXPECTED_SHA: 'exact-candidate', GITHUB_SHA: 'github-commit' }))
    .toBe('exact-candidate');
});

it('does not mistake similarly named nested modules for root-level Vercel functions', () => {
  expect(() => assertNoRetiredPublicProviders([
    sourceAtRepoRoot('src/lib/api/client.ts'),
    sourceAtRepoRoot('src/server/apiClient.ts'),
    '/work/node_modules/other/api/utility.js',
  ])).not.toThrow();
  expect(() => assertNoRetiredPublicProviders([
    sourceAtRepoRoot('api/deletion/legacy.ts'),
  ])).toThrow(/Firebase\/Vercel module forbidden/);
});
