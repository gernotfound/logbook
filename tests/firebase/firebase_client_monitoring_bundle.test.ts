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
    '/work/node_modules/other/src/lib/db.ts',
    sourceAtRepoRoot('src/lib/auth/kindeCandidateClient.ts'),
    sourceAtRepoRoot('src/contexts/AuthContextDef.ts'),
    sourceAtRepoRoot('src/lib/healthConsentLegacyIdentity.ts'),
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
  sourceAtRepoRoot('src/lib/db.ts'),
  sourceAtRepoRoot('src/lib/_dbBase.ts'),
  sourceAtRepoRoot('src/lib/cloudPayloadLegacy.ts'),
  sourceAtRepoRoot('src/lib/healthConsentRecovery.ts'),
  sourceAtRepoRoot('src/lib/db/backupSnapshot.ts'),
  sourceAtRepoRoot('src/lib/db/backupSnapshotLegacy.ts'),
  sourceAtRepoRoot('src/lib/sync/transactionWriter.ts'),
  sourceAtRepoRoot('src/lib/sync/replicateJournal.ts'),
  sourceAtRepoRoot('src/lib/sync/cloudAccountKeyAccess.ts'),
  sourceAtRepoRoot('src/contexts/auth/legacyIdentityReader.ts'),
  sourceAtRepoRoot('src/contexts/auth/legacyJournalWriter.ts'),
  sourceAtRepoRoot('src/contexts/auth/migrateGuestAccount.ts'),
  sourceAtRepoRoot('src/lib/firebase.ts'),
  sourceAtRepoRoot('src/lib/appCheck.ts'),
  sourceAtRepoRoot('src/lib/backendApi.ts'),
  sourceAtRepoRoot('src/lib/healthConsentFirebaseTransport.ts'),
  sourceAtRepoRoot('src/lib/healthDataErasureTransport.ts'),
  sourceAtRepoRoot('src/lib/db/db_account.ts'),
  sourceAtRepoRoot('src/lib/db/accountDeletionTransport.ts'),
  sourceAtRepoRoot('src/lib/catalog/firestoreCatalogAdapter.ts'),
  sourceAtRepoRoot('src/lib/sync/firebaseReplicaProtocol.ts'),
  sourceAtRepoRoot('src/contexts/AuthContext.tsx'),
  sourceAtRepoRoot('api/account-deletion.ts'),
  sourceAtRepoRoot('server/accountDeletion/runner.ts'),
  sourceAtRepoRoot('tests/fixtures/firebaseReplica/server/accountDeletion/runner.ts'),
  sourceAtRepoRoot('tests/fixtures/firebaseReplica/server/healthConsent/erasure.ts'),
  sourceAtRepoRoot('server/accountDeletion/nested/cleanup.mjs'),
  sourceAtRepoRoot('api/deletion/legacy.ts'),
  sourceAtRepoRoot('src/lib/db.ts?rollup-module'),
  sourceAtRepoRoot('tests/fixtures/firebaseReplica/firebase.ts'),
  sourceAtRepoRoot('tests/fixtures/firebaseReplica/appCheck.ts'),
  sourceAtRepoRoot('tests/fixtures/firebaseReplica/backendApi.ts'),
  sourceAtRepoRoot('tests/fixtures/firebaseReplica/healthConsentFirebaseTransport.ts'),
  sourceAtRepoRoot('tests/fixtures/firebaseReplica/db.ts'),
  sourceAtRepoRoot('tests/fixtures/firebaseReplica/db/db_training.ts'),
  sourceAtRepoRoot('tests/fixtures/firebaseReplica/sync/replicateJournal.ts?rollup-module'),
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
  expect(() => guard!.generateBundle({}, {
    'assets/legacy-without-sdk.js': {
      type: 'chunk', modules: { [sourceAtRepoRoot('src/lib/cloudPayloadLegacy.ts')]: {} },
    },
  })).toThrow(/Firebase\/Vercel module forbidden in public Cloudflare bundle/);
  expect(() => guard!.generateBundle({}, {
    'assets/legacy-fixture.js': {
      type: 'chunk', modules: { [sourceAtRepoRoot('tests/fixtures/firebaseReplica/cloudPayloadLegacy.ts')]: {} },
    },
  })).toThrow(/Firebase\/Vercel module forbidden in public Cloudflare bundle/);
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

it('allows the mounted guest React context while rejecting the Firebase AuthProvider itself', () => {
  expect(() => assertNoRetiredPublicProviders([
    sourceAtRepoRoot('src/contexts/AuthContextDef.ts'),
  ])).not.toThrow();
  expect(() => assertNoRetiredPublicProviders([
    sourceAtRepoRoot('src/contexts/AuthContext.tsx'),
  ])).toThrow(/Firebase\/Vercel module forbidden/);
});

it('allows inert guest consent identity injection but not the Firebase transport', () => {
  expect(() => assertNoRetiredPublicProviders([
    sourceAtRepoRoot('src/lib/healthConsentLegacyIdentity.ts'),
  ])).not.toThrow();
  expect(() => assertNoRetiredPublicProviders([
    sourceAtRepoRoot('tests/fixtures/firebaseReplica/healthConsentFirebaseTransport.ts'),
  ])).toThrow(/Firebase\/Vercel module forbidden/);
});
