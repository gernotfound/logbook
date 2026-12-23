import { readFileSync } from 'node:fs';
import { assertCloudflareHtmlOrigin } from './cloudflare-seo.mjs';
import { PUBLIC_D1_ROUTES, RETIRED_ACCOUNT_SYNC_ROUTES } from '../cloudflare/public-d1-route-list.mjs';
import { CANDIDATE_API_ROUTE_PATHS, candidateApiRoutePolicy } from '../cloudflare/api-route-policy.mjs';

const failures = [];
const wrangler = JSON.parse(readFileSync('cloudflare/wrangler.jsonc', 'utf8'));
const headers = readFileSync('cloudflare/_headers', 'utf8');
const vite = readFileSync('vite.config.ts', 'utf8');
const sw = readFileSync('src/sw.ts', 'utf8');
const productionWorkflow = readFileSync('.github/workflows/cloudflare-candidate.yml', 'utf8');
const assetBuild = readFileSync('scripts/build-cloudflare-assets.mjs', 'utf8');
const publicFitnessCutover = JSON.parse(readFileSync('config/public-fitness-cutover.json', 'utf8'));
if (Object.keys(publicFitnessCutover).join(',') !== 'mode' || !['identity', 'fitness'].includes(publicFitnessCutover.mode)) {
  failures.push('Public fitness release mode must be an explicit reviewed identity or fitness mode');
}

const authorizedWorkerFirst = [
  '/api/auth/invite', '/api/auth/kinde/start', '/api/auth/kinde/register', '/api/auth/kinde/callback',
    '/api/auth/kinde/transfer/status',
  '/api/auth/kinde/deletion/start', '/api/auth/kinde/deletion/callback',
  '/api/auth/kinde/deletion/status',
  '/api/auth/kinde/deletion/event',
  '/api/auth/session', '/api/auth/logout',
  ...PUBLIC_D1_ROUTES, ...RETIRED_ACCOUNT_SYNC_ROUTES,
];
const reviewedTestGate = Object.keys(wrangler.vars ?? {}).join(',') === 'APP_ORIGIN';
const reviewedD1Routes = [...PUBLIC_D1_ROUTES, ...RETIRED_ACCOUNT_SYNC_ROUTES];
if (new Set(reviewedD1Routes).size !== reviewedD1Routes.length ||
    CANDIDATE_API_ROUTE_PATHS.filter(path => candidateApiRoutePolicy(path)?.public).sort().join(',') !==
      reviewedD1Routes.sort().join(',')) {
  failures.push('D1 gateway paths must match exactly the reviewed public Auth Gate policy');
}
if (wrangler.main !== './auth-proxy.mjs' || wrangler.assets?.directory !== '../dist' ||
    wrangler.assets?.binding !== 'ASSETS' || wrangler.assets?.not_found_handling !== '404-page' ||
    JSON.stringify(wrangler.assets?.run_worker_first) !== JSON.stringify(authorizedWorkerFirst) ||
    wrangler.services?.length !== 2 ||
    wrangler.services[0]?.binding !== 'KINDE_HTTP' ||
    wrangler.services[0]?.service !== 'thelogbook-cf03-kinde-http-isolated' ||
    wrangler.services[1]?.binding !== 'D1_API' ||
    wrangler.services[1]?.service !== 'thelogbook-api-isolated' ||
    wrangler.vars?.APP_ORIGIN !== 'https://thelogbook.me' ||
    !reviewedTestGate) {
  failures.push('Frontend must expose only the reviewed OAuth and private-D1 paths via exact bindings');
}
if (wrangler.ratelimits?.length !== 1
    || wrangler.ratelimits[0]?.name !== 'SESSION_RATE_LIMITER'
    || wrangler.ratelimits[0]?.namespace_id !== '31005'
    || wrangler.ratelimits[0]?.simple?.limit !== 180
    || wrangler.ratelimits[0]?.simple?.period !== 60) {
  failures.push('Frontend must configure the reviewed public session rate limiter');
}
if (wrangler.workers_dev !== false || wrangler.preview_urls !== false ||
    JSON.stringify(wrangler.routes) !== JSON.stringify([{ pattern: 'thelogbook.me', custom_domain: true }]) ||
    wrangler.route || wrangler.triggers) {
  failures.push('Frontend must use only thelogbook.me custom domain, with workers.dev and preview URLs disabled');
}
// The public development origin is also the only production route. A release
// must honor the verified exact-main release gate without requiring the
// independent Documenti reconciliation to finish before an identity-only PWA.
if (!productionWorkflow.includes('name: Cloudflare Workers Static Assets Production') ||
    !productionWorkflow.includes('CLOUDFLARE_APP_ORIGIN: https://thelogbook.me') ||
    !productionWorkflow.includes('workflows:\n      - Cloudflare Kinde HTTP Worker (private, main-only)') ||
    !productionWorkflow.includes("github.event.workflow_run.event == 'workflow_run'") ||
    !productionWorkflow.includes('node scripts/cloudflare-private-deploy-plan.mjs --verify-main-release') ||
    productionWorkflow.includes('verification.yml/runs?event=push&head_sha=') ||
    productionWorkflow.includes('actions/runs/${gate_run_id}/jobs') ||
    !productionWorkflow.includes("github.event.workflow_run.conclusion == 'success'") ||
    !productionWorkflow.includes("github.event.workflow_run.head_repository.full_name == github.repository") ||
    !productionWorkflow.includes('git ls-remote --exit-code origin refs/heads/main') ||
    !productionWorkflow.includes('ref: ${{ env.EXPECTED_SHA }}') ||
    !productionWorkflow.includes('node scripts/cloudflare-private-deploy-plan.mjs --verify-frontend-upstream') ||
    !productionWorkflow.includes('name: Attest private Worker bindings and Recovery release state') ||
    !productionWorkflow.includes('run: node scripts/check-cloudflare-release-recovery.mjs frontend') ||
    !productionWorkflow.includes('name: Confirm exact-main lease immediately before publishing') ||
    !productionWorkflow.includes("test \"$(git rev-parse HEAD)\" = \"${EXPECTED_SHA}\"")) {
  failures.push('Cloudflare release must publish exact verified current main to thelogbook.me');
}

if (/\bVITE_(?:RECAPTCHA_ENTERPRISE_SITE_KEY|ACCOUNT_(?:DELETION_API_ORIGIN|INACTIVITY_TRACKING))\b/.test(productionWorkflow) ||
    !assetBuild.includes('env: withoutLegacyBackend(process.env)') ||
    !productionWorkflow.includes('test -n "${expected_csp}"') ||
    !productionWorkflow.includes('test "${served_csp}" = "${expected_csp}"')) {
  failures.push('Cloudflare build must exclude private account settings and smoke must compare the exact live CSP');
}

// The reviewed public policy is independent of the retired Hosting manifest.
// Keep an explicit oracle so missing or weakened headers fail closed.
const requiredSecurityHeaders = [
  [
    "X-Content-Type-Options",
    "nosniff"
  ],
  [
    "X-Frame-Options",
    "DENY"
  ],
  [
    "Referrer-Policy",
    "strict-origin-when-cross-origin"
  ],
  [
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()"
  ],
  [
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data: blob:; frame-src 'self' https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://thelogbook.kinde.com; object-src 'none'; worker-src 'self'; upgrade-insecure-requests;"
  ]
];
const globalHeaders = headers.split(/\r?\n\s*\r?\n/, 1)[0].split(/\r?\n/);
if (globalHeaders[0] !== '/*') failures.push('Cloudflare security headers must apply globally');
for (const [key, value] of requiredSecurityHeaders) {
  const matches = globalHeaders.filter(header => header.trimStart().toLowerCase().startsWith(key.toLowerCase() + ':'));
  if (matches.length !== 1 || matches[0].trim() !== key + ': ' + value) {
    failures.push('Cloudflare headers must preserve reviewed security header: ' + key);
  }
}
for (const path of ['/', '/index.html', '/sw.js', '/manifest.webmanifest', '/version.json', '/appearance.js', '/appearance.css', '/workbox-*.js', '/privacy', '/terms']) {
  if (!headers.includes(path + '\n  Cache-Control: no-cache, no-store, must-revalidate')) {
    failures.push('No-store policy missing for ' + path);
  }
}
// Path rules also apply to the static 404 page: a long-lived rule here would let
// a browser keep a transient "not found" chunk after a release.
if (!headers.includes('/assets/*\n  Cache-Control: public, max-age=0, must-revalidate')) failures.push('Revalidated hashed assets required');
if (/immutable|max-age=[1-9]/.test(headers)) failures.push('Long-lived cache rules would also cover the static 404 page');
if (!headers.includes('X-Robots-Tag: noindex, nofollow')) failures.push('Candidate must not be indexed before authorized cutover');
if (!readFileSync('cloudflare/.assetsignore', 'utf8').split('\n').includes('_headers')) failures.push('Worker must not publicly expose _headers');
if (/Access-Control-Allow-Origin:\s*\*/i.test(headers)) failures.push('Wildcard CORS forbidden');
if (!sw.includes('denylist:') || !sw.includes('__')) failures.push('SW must exclude reserved helper paths');
try {
  assertCloudflareHtmlOrigin(readFileSync('index.html', 'utf8'), 'https://thelogbook.me');
} catch {
  failures.push('Canonical metadata must already use the public origin in the source app shell');
}
if (!assetBuild.includes("assertCloudflareHtmlOrigin(readFileSync('dist/index.html', 'utf8'), value)") ||
    !vite.includes("cloudflareOrigin !== 'https://thelogbook.me'")) {
  failures.push('Public build must enforce the canonical origin and validate the final HTML without repairing it');
}
if (!vite.includes('envDir: cloudflareOrigin ? false : undefined') ||
    !assetBuild.includes('env: withoutLegacyBackend(process.env)')) {
  failures.push('Cloudflare static build must disable dotenv and scrub private build environment');
}
// The current app routes by root query parameters, not pathname. Absent
// assets and unsupported deep links must fail on the static edge without
// consuming Worker invocations or returning the app shell to module loads.
if (!productionWorkflow.includes('"${CLOUDFLARE_APP_ORIGIN}/?tab=training"') ||
    !productionWorkflow.includes('shortcut_verified=false') ||
    !productionWorkflow.includes('if node scripts/verify-cloudflare-served-asset.mjs \\') ||
    !productionWorkflow.includes('/ dist/index.html /tmp/cloudflare-tab-shortcut; then') ||
    !productionWorkflow.includes('if [ "${shortcut_verified}" != true ]; then') ||
    !productionWorkflow.includes('dist/index.html /tmp/cloudflare-tab-shortcut /tmp/cloudflare-tab-headers') ||
    !productionWorkflow.includes('for missing_path in /assets/missing-synthetic.js /assets/missing-synthetic.css /training /verifica-accesso /verifica-accesso.html /verifica-accesso.js; do') ||
    !productionWorkflow.includes('test "${miss_status}" = 404') ||
    !productionWorkflow.includes("grep -q '<title>Pagina non trovata' /tmp/cloudflare-missing")) {
  failures.push('Cloudflare smoke must cover the real PWA shortcut and strict 404 for absent JS, CSS and pathnames');
}
export function privilegedStaticDeploymentUsesSupportedNode(workflow) {
  if (typeof workflow !== 'string') return false;
  const deploy = workflow.split('\n  deploy:\n')[1];
  if (!deploy) return false;
  const setup = deploy.indexOf('      - name: Setup Node.js for privileged deploy and smoke\n');
  const lease = deploy.indexOf('      - name: Confirm exact-main lease immediately before publishing\n');
  const publish = deploy.indexOf('      - name: Deploy Workers Static Assets on thelogbook.me\n');
  return setup >= 0 && lease > setup && publish > lease
    && deploy.slice(setup, lease).includes("node-version: '24'\n          package-manager-cache: false");
}

if (!privilegedStaticDeploymentUsesSupportedNode(productionWorkflow)) {
  failures.push('Cloudflare privileged Static Assets deployment must pin Node 24/npm 11 before Wrangler and preserve the final main lease');
}
const mismatchDiagnostics = readFileSync('scripts/cloudflare-asset-mismatch-diagnostics.sh', 'utf8');
const verifiedAsset = readFileSync('scripts/verify-cloudflare-served-asset.mjs', 'utf8');
const verifiedChunk = readFileSync('scripts/verify-cloudflare-served-chunk.sh', 'utf8');
if (!assetBuild.includes("const inventory = inspectPublicAssetInventory('dist');") ||
    !assetBuild.includes("if (inventory.failures.length) throw new Error(") ||
    productionWorkflow.includes('dist/verifica-accesso.html') || productionWorkflow.includes('dist/verifica-accesso.js')) {
  failures.push('Retired diagnostic must not be published; all former URLs must be tested as missing');
}
if (!productionWorkflow.includes('for path in / /index.html /about /privacy /terms /legal-pages.css') ||
    !productionWorkflow.includes('dist/about.html dist/privacy.html dist/terms.html dist/legal-pages.css') ||
    !productionWorkflow.includes('/index.html:200\\ text/html*') ||
    !productionWorkflow.includes('redirect_options=(--location --max-redirs 1)') ||
    !productionWorkflow.includes('%{url_effective}') ||
    !productionWorkflow.includes('Unexpected canonical index redirect') ||
    !productionWorkflow.includes('Unexpected public page status/MIME')) {
  failures.push('Public HTML must be verified byte-for-byte by the Cloudflare production smoke');
}
// The bootstrap theme script, stylesheet and loading mascot are consumed
// before React mounts. Check the release gate observes the actual CDN
// responses, including executable MIME and no-store for mutable entry files.
if (!productionWorkflow.includes('dist/appearance.js dist/appearance.css dist/loading-wait.svg') ||
    !productionWorkflow.includes('/appearance.js /appearance.css /loading-wait.svg') ||
    !productionWorkflow.includes('/appearance.js:200\\ text/javascript*') ||
    !productionWorkflow.includes('/appearance.js:200\\ application/javascript*') ||
    !productionWorkflow.includes('/appearance.css:200\\ text/css*') ||
    !productionWorkflow.includes('/loading-wait.svg:200\\ image/svg+xml*') ||
    !productionWorkflow.includes('node scripts/verify-cloudflare-cache-control.mjs /tmp/cloudflare-served-headers') ||
    !productionWorkflow.includes('node scripts/verify-cloudflare-cache-control.mjs /tmp/cloudflare-tab-headers') ||
    !productionWorkflow.includes('node scripts/verify-cloudflare-cache-control.mjs /tmp/cloudflare-headers') ||
    !productionWorkflow.includes('Missing no-store on verified public asset') ||
    !productionWorkflow.includes('/about|/privacy|/terms|/legal-pages.css|/sw.js') ||
    !productionWorkflow.includes('Missing no-store on verified PWA shortcut')) {
  failures.push('Cloudflare release must validate bootstrap script/style/mascot bytes, MIME and mutable no-store headers');
}
// A verified frontend release must observe every reviewed fitness path in
// the selected release mode. GET/HEAD never exercise health POST operations.
const fitnessDenySmoke = productionWorkflow.indexOf(
  'node scripts/verify-cloudflare-fitness-ingress.mjs',
);
if (fitnessDenySmoke < productionWorkflow.indexOf('name: Non-destructive smoke of thelogbook.me')
    || fitnessDenySmoke < 0
    || !readFileSync('scripts/verify-cloudflare-fitness-ingress.mjs', 'utf8')
      .includes("import { PUBLIC_D1_ROUTES, RETIRED_ACCOUNT_SYNC_ROUTES } from '../cloudflare/public-d1-route-list.mjs';")) {
  failures.push('Cloudflare release must probe the full reviewed fitness route list after deploy');
}

const transportSmoke = productionWorkflow.indexOf('node scripts/verify-cloudflare-public-transport.mjs');
if (transportSmoke < fitnessDenySmoke || transportSmoke < 0 ||
    !JSON.parse(readFileSync('package.json', 'utf8')).scripts['test:pwa:m7']
      .includes('tests/cloudflare/public-transport.node.mjs')) {
  failures.push('Cloudflare release must run the public HTTP/HTTPS/HSTS smoke after deploy and its synthetic regressions in CI');
}

// The PWA build generates launcher icons in prebuild, but the CDN still must
// deliver the matching files with image MIME instead of an HTML fallback.
if (!productionWorkflow.includes('/icon-192.png /icon-512.png /icon-maskable-512.png /icon.svg /apple-touch-icon.png /favicon.png /favicon.ico') ||
    !productionWorkflow.includes('dist/icon-192.png dist/icon-512.png dist/icon-maskable-512.png dist/icon.svg dist/apple-touch-icon.png dist/favicon.png dist/favicon.ico') ||
    !productionWorkflow.includes('/icon-192.png:200\\ image/png*') ||
    !productionWorkflow.includes('/icon.svg:200\\ image/svg+xml*') ||
    !productionWorkflow.includes('/favicon.ico:200\\ image/vnd.microsoft.icon*')) {
  failures.push('Cloudflare release must validate generated PWA launcher icons byte-exact with correct MIME');
}
if ((productionWorkflow.match(/for attempt in \$\(seq 1 8\); do/g) ?? []).length !== 2 ||
    (productionWorkflow.match(/if \[ "\$\{attempt\}" != 8 \]; then sleep 3; fi/g) ?? []).length !== 4 ||
    !productionWorkflow.includes('if node scripts/verify-cloudflare-served-asset.mjs') ||
    !productionWorkflow.includes('if [ "${verified}" != true ]; then') ||
    !productionWorkflow.includes('bash scripts/cloudflare-asset-mismatch-diagnostics.sh') ||
    !productionWorkflow.includes('"${CLOUDFLARE_APP_ORIGIN}${path}" "${EXPECTED_SHA}" "${initial_http}"') ||
    !verifiedAsset.includes('actual.subarray(prefixSize).equals(expected)') ||
    !verifiedAsset.includes("if (pathname !== '/robots.txt') return false;") ||
    !verifiedAsset.includes('MAX_MANAGED_PREFIX_BYTES = 8192') ||
    !mismatchDiagnostics.includes('sha256sum') ||
    !mismatchDiagnostics.includes('--dump-header') ||
    !mismatchDiagnostics.includes('for probe in exact cache-busted; do') ||
    !mismatchDiagnostics.includes('exit 1')) {
  failures.push('Cloudflare smoke must require byte-level asset verification, a bounded managed robots wrapper and fail-closed retries');
}
if (!productionWorkflow.includes('bash scripts/verify-cloudflare-served-chunk.sh') ||
    !productionWorkflow.includes('chunks=(dist/assets/**/*.{js,css})') ||
    !productionWorkflow.includes('for file in dist/workbox-*.js; do') ||
    !productionWorkflow.includes('|/workbox-*.js)') ||
    !verifiedChunk.includes('for attempt in 1 2 3 4 5 6 7 8; do') ||
    !verifiedChunk.includes('if cmp -s "$file" "$body" &&') ||
    !verifiedChunk.includes('cloudflare-asset-mismatch-diagnostics.sh') ||
    !verifiedChunk.includes('node "$script_dir/verify-cloudflare-cache-control.mjs" "$headers" --revalidate') ||
    !verifiedChunk.includes('exit 0')) {
  failures.push('Hashed JS/CSS smoke must use the exercised bounded exact-byte verifier, not a one-shot curl or status-only success');
}
if (failures.length) { for (const problem of failures) console.error(problem); process.exit(1); }
console.log('Cloudflare domain-only static assets, release workflow and Auth proxy configuration contract OK');
