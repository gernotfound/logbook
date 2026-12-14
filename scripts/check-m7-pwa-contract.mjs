import { existsSync, readFileSync } from 'node:fs';
import { inspectRetiredDeploymentSources } from './retired-deployment-boundary.mjs';
import { inspectPublicAssetInventory } from './public-asset-inventory.mjs';
import { assertCloudflareHtmlOrigin, assertCloudflareSeo, assertCloudflareLegalPageCanonical } from './cloudflare-seo.mjs';

const failures = [];
const packageJson = JSON.parse(readFileSync('package.json', 'utf8'));
const firebase = JSON.parse(readFileSync('firebase.json', 'utf8'));
const firestoreWorkflow = readFileSync('.github/workflows/firebase-firestore-production.yml', 'utf8');
const firestoreVerifier = readFileSync('scripts/verify-firestore-production.mjs', 'utf8');
const firestoreProductionState = readFileSync('scripts/firestore-production-state.mjs', 'utf8');
const firestoreIndexes = JSON.parse(readFileSync('firestore.indexes.json', 'utf8'));
const vite = readFileSync('vite.config.ts', 'utf8');
const iconGenerator = readFileSync('scripts/resize_icons.mjs', 'utf8');
const swSource = readFileSync('src/sw.ts', 'utf8');
const accountClient = readFileSync('tests/fixtures/firebaseReplica/db/db_account.ts', 'utf8');

const allDeps = { ...packageJson.dependencies, ...packageJson.devDependencies };
if (!existsSync('assets/brand/thelogbook-icon-master.svg')) failures.push('missing canonical SVG brand master');
if (existsSync('public/icon-source.png')) failures.push('legacy raster icon source must not remain canonical or tracked');
if (!iconGenerator.includes("const source = 'assets/brand/thelogbook-icon-master.svg'")) failures.push('icon generator must consume the canonical SVG master');
if (!iconGenerator.includes("const publicVectorOutput = 'public/icon.svg'")) failures.push('icon generator must publish the scalable browser/PWA icon');
if (!iconGenerator.includes("const socialOutput = 'public/social-share.png'")) failures.push('social share card must be generated as lossless PNG');
for (const forbidden of ['nitro', 'workflow']) {
  if (allDeps[forbidden]) failures.push(`forbidden M7 dependency present: ${forbidden}`);
}
if (/workflow\/vite|nitro\/vite|\bnitro\s*\(/.test(vite)) failures.push('vite.config.ts must remain a plain Vite/PWA configuration without Nitro/Workflow');
if (!swSource.includes("createHandlerBoundToURL('/index.html')") || !swSource.includes('new NavigationRoute(')) failures.push('service worker must route document navigations to the precached SPA shell');
const navigationDenylist = swSource.match(/denylist:\s*\[([^\]]*)\]/)?.[1] ?? '';
if (!navigationDenylist.includes("/^\\/__\\//")) failures.push('service worker SPA navigation fallback must exclude Firebase /__/ helpers');

failures.push(...inspectRetiredDeploymentSources());
if (existsSync('server/accountDeletion') || existsSync('server/healthConsent')) {
  failures.push('retired Firebase Admin runners must stay in test fixtures');
}
if (existsSync('server/accountDeletion/deviceRecovery.ts') ||
    existsSync('src/lib/deletionDeviceRecovery.ts')) {
  failures.push('retired Firebase device-recovery registry and client must not reappear');
}
if (existsSync('src/components/AccountDeletionRecovery.tsx') ||
    existsSync('src/lib/deletionRecoveryDiagnostics.ts')) {
  failures.push('retired unmounted Firebase deletion-recovery UI and diagnostics must not reappear');
}
if (existsSync('src/lib/healthConsentRecovery.ts')) {
  failures.push('retired unmounted Firebase consent-recovery orchestrator must not reappear');
}
if (existsSync('server/accountDeletion/httpAuth.ts') ||
    existsSync('server/accountDeletion/cors.ts') ||
    existsSync('server/accountDeletion/readBoundedJson.ts')) {
  failures.push('retired Firebase HTTP-only adapters must not reappear');
}
if (existsSync('src/lib/healthDataErasure.ts') ||
    existsSync('src/lib/healthDataErasureTransport.ts')) {
  failures.push('retired Firebase health-erasure browser clients must not reappear');
}
if (existsSync('server/healthConsent/export.ts') ||
    existsSync('src/lib/db/withdrawnBackupTransport.ts')) {
  failures.push('retired Firebase withdrawn-health export transport must not reappear');
}
if (existsSync('src/lib/sync/cloudAccountKeyAccess.ts')) failures.push('retired Firebase client key access must stay out of src');
const legacyKeyFixture = 'tests/fixtures/firebaseReplica/sync/cloudAccountKeyAccess.ts';
if (existsSync(legacyKeyFixture)) {
  const legacyClient = readFileSync(legacyKeyFixture, 'utf8');
  if (/requireRightsExportAccountDataKey|purpose=rights-export/.test(legacyClient)) {
    failures.push('retired Firebase rights-export ADK bypass must not reappear');
  }
}
if (existsSync('server/cloudKeys/accountDataKey.ts') ||
    existsSync('server/cloudKeys/accountKeyEnvelope.ts')) {
  failures.push('retired Firebase ADK issuance and wrapping boundary must not reappear');
}
if (existsSync('server/accountDeletion/sessionRevocation.ts')) {
  failures.push('retired Firebase global-session-revocation endpoint must not reappear');
}
if (existsSync('server/accountInactivity.ts')) {
  failures.push('retired Firebase inactivity job writer must not reappear');
}
if (existsSync('src/lib/auth/recentAuth.ts') || existsSync('src/lib/auth/reauthError.ts')) {
  failures.push('retired Firebase sensitive reauthentication helpers must not reappear');
}

if (accountClient.includes("store/useAppStore")) failures.push('account deletion infrastructure must not import the Zustand store');
if (!accountClient.includes('context.cancelPendingSyncs()') || !accountClient.includes('context.resetStore()')) {
  failures.push('account deletion infrastructure must receive application lifecycle callbacks through its context');
}
if (Object.hasOwn(firebase, 'hosting')) failures.push('Retired Firebase Hosting configuration must not be reintroduced');
if (existsSync('.github/workflows/firebase-hosting-production.yml')) failures.push('Retired Firebase Hosting workflow must not be reintroduced');
const requiredFirestoreActionPins = [
  'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7',
  'actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7',
  'google-github-actions/auth@7c6bc770dae815cd3e89ee6cdf493a5fab2cc093 # v3',
];

if (!firestoreWorkflow.includes('    branches:\n      - main') || !firestoreWorkflow.includes("github.event.workflow_run.event == 'push'") || !firestoreWorkflow.includes("github.event.workflow_run.head_branch == 'main'")) {
  failures.push('Firestore Production workflow must only activate after the canonical push-to-main verification run');
}
if (!firestoreWorkflow.includes('git ls-remote --exit-code origin refs/heads/main') || !firestoreWorkflow.includes('Refusing to deploy a stale or mismatched main SHA')) {
  failures.push('Firestore Production workflow must re-check the exact current main SHA without mutating checkout history before any live operation');
}
if (!firestoreWorkflow.includes('GCP_FIRESTORE_DEPLOY_SERVICE_ACCOUNT') || firestoreWorkflow.includes('service_account: ${{ env.GCP_FIREBASE_DEPLOY_SERVICE_ACCOUNT }}')) {
  failures.push('Firestore Production must use a dedicated deployer identity instead of the Hosting service account');
}
if (firestoreWorkflow.includes('git rev-parse "${EXPECTED_SHA}^"') || firestoreWorkflow.includes('git diff --quiet "${parent}"')) {
  failures.push('Firestore Production must not use the immediate parent commit as the deployment baseline');
}
if (!firestoreWorkflow.includes('scripts/verify-firestore-production.mjs status') || !firestoreWorkflow.includes("steps.reconcile.outputs.deploy == 'true'")) {
  failures.push('Firestore Production workflow must reconcile the desired exact-main state against the live provider before deciding to deploy');
}
if (!firestoreWorkflow.includes('firebase-tools@15.30.2 deploy') || !firestoreWorkflow.includes('--only firestore:rules,firestore:indexes') || !firestoreWorkflow.includes('--non-interactive')) {
  failures.push('Firestore Production workflow must use the pinned Firebase CLI and deploy only Rules/indexes');
}
if (firestoreWorkflow.includes('--force')) {
  failures.push('Firestore Production workflow must never force-delete unmanaged indexes');
}
for (const actionPin of requiredFirestoreActionPins) {
  if (!firestoreWorkflow.includes(actionPin)) failures.push(`Firestore Production workflow must pin privileged action: ${actionPin}`);
}
if (!firestoreWorkflow.includes('scripts/verify-firestore-production.mjs status') || !firestoreWorkflow.includes('scripts/verify-firestore-production.mjs verify')) {
  failures.push('Firestore Production workflow must reconcile and verify the live target');
}
if (!firestoreVerifier.includes("process.exit(10)") || !firestoreVerifier.includes("process.exit(11)")) {
  failures.push('Firestore Production verifier must distinguish deploy-required drift from index convergence');
}
if (!firestoreVerifier.includes('releases/cloud.firestore') || !firestoreVerifier.includes('/indexes') || !firestoreVerifier.includes('Authorization:')) {
  failures.push('Firestore Production verifier must read back authenticated live Rules and composite indexes');
}
if (!firestoreVerifier.includes('/fields') || !firestoreVerifier.includes('fieldOverrideListParent') || !firestoreVerifier.includes('mismatchedFieldOverrides')) {
  failures.push('Firestore Production verifier must read back and compare explicit field exemptions');
}
if (!firestoreProductionState.includes('collectionGroups/-') || !firestoreProductionState.includes('indexConfig.usesAncestorConfig=false OR ttlConfig:*')) {
  failures.push('Firestore Production field exemption readback must use the database-wide explicit-override list scope');
}
if (!firestoreProductionState.includes('usesAncestorConfig !== true')) {
  failures.push('Firestore Production field exemption readback must tolerate omitted false protobuf booleans while rejecting inherited configs');
}
if (!firestoreVerifier.includes('/operations') || !firestoreVerifier.includes("filter', 'done:false'") || !firestoreVerifier.includes('pendingFieldOverrides')) {
  failures.push('Firestore Production verifier must distinguish active field-index convergence from stable field exemption drift');
}
if (!firestoreProductionState.includes('indexConfigDeltas') || !firestoreProductionState.includes("changeType === 'REMOVE'")) {
  failures.push('Firestore Production field convergence must be tied to an exact active REMOVE operation');
}
if (!firestoreWorkflow.includes('deadline=$((SECONDS + 2100))') || !firestoreWorkflow.includes('did not converge within 35 minutes')) {
  failures.push('Firestore Production must allow the documented bounded convergence window for field-index operations');
}
const requiredIndexExemptions = ['users', 'history_months', 'nutrition_months', 'sync_control', 'global_catalog'];
for (const collectionGroup of requiredIndexExemptions) {
  const exemption = firestoreIndexes.fieldOverrides?.find(item =>
    item.collectionGroup === collectionGroup
    && item.fieldPath === '*'
    && Array.isArray(item.indexes)
    && item.indexes.length === 0
  );
  if (!exemption) failures.push(`Firestore automatic-index exemption missing for path-read collection group: ${collectionGroup}`);
}
if (!firestoreVerifier.includes("status.state !== 'READY'")) {
  failures.push('Firestore Production verifier must require desired composite indexes to be READY');
}
if (firestoreVerifier.includes("searchParams.set('pageSize'")) {
  failures.push('Firestore Production verifier must not send unsupported pageSize when listing composite indexes');
}


for (const output of ['dist/sw.js', 'dist/manifest.webmanifest', 'dist/version.json', 'dist/index.html', 'dist/icon.svg', 'dist/favicon.ico', 'dist/social-share.png', 'dist/loading-wait.svg']) {
  if (!existsSync(output)) failures.push(`PWA build artifact missing after verify:m6 build: ${output}`);
}

if (existsSync('dist')) {
  const inventory = inspectPublicAssetInventory('dist');
  failures.push(...inventory.failures);
  console.log('Public build inventory (' + inventory.files.length + ' files): ' +
    inventory.files.filter(name => !name.startsWith('assets/')).join(', '));
}

if (existsSync('dist/version.json') && existsSync('dist/index.html')) {
  try {
    const release = JSON.parse(readFileSync('dist/version.json', 'utf8'));
    const html = readFileSync('dist/index.html', 'utf8');
    const markers = [...html.matchAll(/<meta name="logbook-release" content="([^"]*)">/g)];
    if (markers.length !== 1 || markers[0][1] !== release.version + ' ' + release.sha ||
        release.version !== packageJson.version ||
        !/^(?:[a-f0-9]{40}|dev)$/.test(release.sha) ||
        Object.keys(release).sort().join(',') !== 'sha,version') {
      failures.push('PWA network metadata and precached HTML must identify the exact same build');
    }
    const expectedSha = process.env.LOGBOOK_BUILD_SHA || process.env.EXPECTED_SHA || process.env.GITHUB_SHA;
    if (expectedSha && release.sha !== expectedSha) failures.push('PWA release metadata SHA differs from the verified build');
  } catch {
    failures.push('PWA release metadata must be valid JSON');
  }
}

if (existsSync('dist/sw.js')) {
  const sw = readFileSync('dist/sw.js', 'utf8');
  if (!sw.includes('logbook-release') || /["']version\.json["']/.test(sw)) {
    failures.push('PWA worker must read its cached HTML identity without precaching network version.json');
  }
  if (sw.length < 500) failures.push(`generated service worker is unexpectedly small (${sw.length} bytes)`);
  if (sw.includes('__WB_MANIFEST')) failures.push('generated service worker still contains raw __WB_MANIFEST placeholder');
  if (!sw.includes('index.html')) failures.push('generated service worker does not include index.html in its precache payload');
  if (!sw.includes('icon-maskable-512.png')) failures.push('generated service worker does not precache the dedicated maskable icon');
  if (!sw.includes('icon.svg')) failures.push('generated service worker does not precache the scalable icon');
  if (sw.includes('social-share.png')) failures.push('social share card should not be precached by the offline app shell');
  if (/assets\/firebase-[^"`]+\.js/.test(sw)) {
    failures.push('guest PWA precache must not download legacy Firebase SDK chunks');
  }
  // Preserve the former Workbox orphan-asset assertions in the build-dependent
  // checker. They were previously conditional on dist/ existing in a stress job.
  for (const obsoleteAsset of ['icon-cropped.png', 'test_manichino.html', 'foods.ts']) {
    if (sw.includes(obsoleteAsset)) failures.push(`generated service worker precaches an unintended asset: ${obsoleteAsset}`);
  }
}

if (existsSync('dist/index.html')) {
  const builtHtml = readFileSync('dist/index.html', 'utf8');
  const requiredBranding = [
    '<title>TheLogBook</title>',
    'name="apple-mobile-web-app-title" content="TheLogBook"',
    'name="description" content="Traccia i tuoi allenamenti, l\'alimentazione e i progressi corporei con TheLogBook."',
    'property="og:title" content="TheLogBook"',
    'property="og:site_name" content="TheLogBook"',
    'property="og:description" content="Traccia i tuoi allenamenti, l\'alimentazione e i progressi corporei con TheLogBook."',
    'property="og:image:alt" content="Icona TheLogBook con stickman chef su sfondo nero"',
    'name="twitter:title" content="TheLogBook"',
    'name="twitter:description" content="Traccia i tuoi allenamenti, l\'alimentazione e i progressi corporei con TheLogBook."',
    'name="twitter:image:alt" content="Icona TheLogBook con stickman chef su sfondo nero"',
  ];
  for (const branding of requiredBranding) {
    if (!builtHtml.includes(branding)) failures.push(`built HTML missing canonical TheLogBook branding: ${branding}`);
  }
  if (!builtHtml.includes('<h1>CARICAMENT<span class="brand-loading-screen__spinner" aria-hidden="true"></span></h1>')) failures.push('built HTML must render the approved monochrome loading wordmark');
  if (!builtHtml.includes('loading-wait.svg?v=20261007-waiting-mascot')) failures.push('built HTML must preload and render the approved waiting mascot');
  const socialOrigin = 'https://thelogbook.me';
  for (const file of ['robots.txt', 'sitemap.xml']) {
    try {
      assertCloudflareSeo(file, readFileSync('dist/' + file, 'utf8'), socialOrigin);
    } catch {
      failures.push('built ' + file + ' must declare the canonical public URL');
    }
  }
  for (const file of ['about.html', 'privacy.html', 'terms.html']) {
    try {
      assertCloudflareLegalPageCanonical(file, readFileSync('dist/' + file, 'utf8'), socialOrigin);
    } catch {
      failures.push('built ' + file + ' must declare its own canonical public URL');
    }
  }
  // Compare complete, parsed metadata URLs: a matching URL elsewhere in the HTML
  // must not mask a wrong social card or a retired canonical origin.
  try {
    assertCloudflareHtmlOrigin(builtHtml, socialOrigin);
  } catch {
    failures.push('built HTML must use the canonical public origin and no unapproved absolute URLs');
  }
  const expectedSocialCard = new URL('/social-share.png?v=20261006-vector-master', socialOrigin).href;
  for (const [label, tag] of [
    ['Open Graph image', /<meta\s+property="og:image"\s+content="([^"]+)"/i],
    ['Open Graph secure image', /<meta\s+property="og:image:secure_url"\s+content="([^"]+)"/i],
    ['Twitter image', /<meta\s+name="twitter:image"\s+content="([^"]+)"/i],
  ]) {
    const rawUrl = builtHtml.match(tag)?.[1];
    if (!rawUrl || !URL.canParse(rawUrl) || new URL(rawUrl).href !== expectedSocialCard) {
      failures.push(`built HTML must expose the revisioned ${label} URL on the build origin`);
    }
  }
  if (!builtHtml.includes('property="og:image:type" content="image/png"')) failures.push('built HTML must declare the lossless PNG social card type');
  if (!builtHtml.includes('name="twitter:card" content="summary_large_image"')) failures.push('built HTML must request a large Twitter/social preview card');
  if (!builtHtml.includes('apple-touch-icon.png?v=20261006-vector-master')) failures.push('built HTML must revision the Apple touch icon URL');
  if (!builtHtml.includes('icon.svg?v=20261006-vector-master')) failures.push('built HTML must expose the scalable SVG favicon');
  if (!builtHtml.includes('favicon.png?v=20261006-vector-master')) failures.push('built HTML must revision the PNG favicon URL');
  if (!builtHtml.includes('favicon.ico?v=20261006-vector-master')) failures.push('built HTML must expose the ICO favicon fallback');
}

if (existsSync('dist/manifest.webmanifest')) {
  try {
    const manifest = JSON.parse(readFileSync('dist/manifest.webmanifest', 'utf8'));
    if (manifest.name !== 'TheLogBook') failures.push(`PWA manifest name changed: ${String(manifest.name)}`);
    if (manifest.short_name !== 'TheLogBook') failures.push(`PWA manifest short_name changed: ${String(manifest.short_name)}`);
    if (manifest.start_url !== '/') failures.push(`PWA manifest start_url changed: ${String(manifest.start_url)}`);
    if (manifest.scope !== '/') failures.push(`PWA manifest scope changed: ${String(manifest.scope)}`);
    if (manifest.display !== 'standalone') failures.push(`PWA manifest display changed: ${String(manifest.display)}`);
    if ('orientation' in manifest) failures.push('PWA manifest must not lock the app to a single screen orientation');
    if ('display_override' in manifest) failures.push('PWA manifest must not request desktop display overrides');

    const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
    const hasStandard192 = icons.some(icon => icon?.src === 'icon-192.png?v=20261006-vector-master' && icon?.sizes === '192x192' && icon?.type === 'image/png');
    const standard512Icons = icons.filter(icon => icon?.src === 'icon-512.png?v=20261006-vector-master' && icon?.sizes === '512x512' && icon?.type === 'image/png' && icon?.purpose !== 'maskable');
    const hasScalableIcon = icons.some(icon => icon?.src === 'icon.svg?v=20261006-vector-master' && icon?.sizes === 'any' && icon?.type === 'image/svg+xml' && icon?.purpose === 'any');
    const hasDedicatedMaskable = icons.some(icon => icon?.src === 'icon-maskable-512.png?v=20261006-vector-master' && icon?.sizes === '512x512' && icon?.type === 'image/png' && icon?.purpose === 'maskable');
    if (!hasStandard192) failures.push('PWA manifest missing standard 192x192 PNG icon');
    if (standard512Icons.length !== 1) failures.push(`PWA manifest must contain exactly one standard 512x512 PNG icon; found ${standard512Icons.length}`);
    if (!hasScalableIcon) failures.push('PWA manifest missing scalable SVG icon with sizes any');
    if (!hasDedicatedMaskable) failures.push('PWA manifest missing dedicated 512x512 maskable PNG icon');
  } catch (error) {
    failures.push(`PWA manifest is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

if (failures.length) {
  console.error('M7 PWA and retired deployment source contract failed:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log('M7 PWA and retired provider boundary OK: manifest, SW precache, icons/scope, no obsolete Hosting or backend deployment sources. Live provider retirement is independent.');
