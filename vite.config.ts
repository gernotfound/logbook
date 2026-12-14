/// <reference types="vitest" />
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { VitePWA } from '@unplugin-pwa/vite'
import { visualizer } from 'rollup-plugin-visualizer'
import { parsePWARelease, releaseShellMarker, type PWARelease } from './src/lib/pwaReleaseIdentity';

// The public PWA is deployed through Cloudflare. Legacy Firebase/Vercel modules
// remain only for isolated contract tests until their replacements are verified.

const appVersion = process.env.npm_package_version || '0.0.0-dev'
export function resolvePublicBuildSha(env: Record<string, string | undefined>): string {
  return env.LOGBOOK_BUILD_SHA || env.EXPECTED_SHA || env.GITHUB_SHA || 'dev';
}
const buildSha = resolvePublicBuildSha(process.env)
const buildHash = buildSha.slice(0, 7)
const buildTime = new Date().toISOString()
let releaseIdentity: PWARelease | null = null;

// Legacy SDKs remain available for isolated tests, not for the public Cloudflare PWA.
// Every emitted chunk, including lazy-loaded chunks, must reject diagnostics.
const forbiddenDiagnosticModule = /(?:^|\/)node_modules\/(?:(?:@firebase\/|firebase\/(?:compat\/)?)(?:analytics|crashlytics|performance)(?:-compat)?(?:\/|$)|@opentelemetry\/(?!api(?:\/|$))[^/]+(?:\/|$))/i;

export function assertNoBundledClientDiagnostics(moduleIds: Iterable<string>): void {
  for (const id of moduleIds) {
    const normalized = id.replaceAll('\\', '/');
    if (forbiddenDiagnosticModule.test(normalized)) {
      throw new Error(`External client error monitoring module forbidden in production bundle: ${normalized}`);
    }
  }
}

// Check Rollup's actual module IDs, not generated filenames: a lazy module can
// enter an asset upload even when the guest never navigates to it.
const retiredPublicProviderPackage = /(?:^|\/)node_modules\/(?:@firebase|firebase|firebase-admin|@vercel)(?:\/|$)/i;
const retiredPublicProviderSource = /^src\/(?:(?:contexts\/(?:AuthContext\.tsx|auth\/(?:legacyIdentityReader|legacyJournalWriter|migrateGuestAccount)\.ts))|lib\/(?:_dbBase|db|cloudPayloadLegacy|firebase|appCheck|backendApi|healthConsentFirebaseTransport|healthConsentRecovery|healthDataErasureTransport)\.ts|lib\/db\/(?:db_account|accountDeletionTransport|db_training|db_nutrition|backupSnapshotLegacy|backupSnapshot)\.ts|lib\/catalog\/firestoreCatalogAdapter\.ts|lib\/sync\/(?:firebaseReplicaProtocol|transactionWriter|replicateJournal|cloudAccountKeyAccess)\.ts)(?:\?|$)/i;
const historicalReplicaFixture = /^tests\/fixtures\/firebaseReplica\//i;
const projectRoot = process.cwd().replaceAll('\\', '/').replace(/\/$/, '');
const retiredVercelServerSource = /^(?:api|server)\/[^?]+\.[cm]?[jt]sx?(?:\?|$)/i;

export function assertNoRetiredPublicProviders(moduleIds: Iterable<string>): void {
  for (const id of moduleIds) {
    const normalized = id.replaceAll('\\', '/');
    const sourcePath = normalized.startsWith(projectRoot + '/')
      ? normalized.slice(projectRoot.length + 1) : normalized;
    if (retiredPublicProviderPackage.test(normalized) ||
        retiredPublicProviderSource.test(sourcePath) ||
        historicalReplicaFixture.test(sourcePath) ||
        retiredVercelServerSource.test(sourcePath)) {
      throw new Error(`Firebase/Vercel module forbidden in public Cloudflare bundle: ${normalized}`);
    }
  }
}

const basePath = '/'
const cloudflareOrigin = process.env.CLOUDFLARE_APP_ORIGIN;
if (cloudflareOrigin && cloudflareOrigin !== 'https://thelogbook.me') {
  throw new Error('CLOUDFLARE_APP_ORIGIN must match the canonical public origin');
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __BUILD_HASH__: JSON.stringify(buildHash),
    __BUILD_SHA__: JSON.stringify(buildSha),
    __BUILD_TIME__: JSON.stringify(buildTime),
  },

  base: basePath,
  // Public Cloudflare builds must not load a developer's .env into Vite.
  envDir: cloudflareOrigin ? false : undefined,
  plugins: [
    react(),
    {
      name: 'thelogbook-no-client-error-monitoring',
      generateBundle(_output, bundle) {
        const modules = Object.values(bundle).flatMap(entry =>
          entry.type === 'chunk' ? Object.keys(entry.modules) : [],
        );
        assertNoBundledClientDiagnostics(modules);
        assertNoRetiredPublicProviders(modules);
      },
    },
    {
      name: 'thelogbook-release-identity',
      apply: 'build',
      // Use the effective defines, including explicit overrides in the two-build E2E fixture.
      configResolved(config) {
        const version = JSON.parse(String(config.define?.__APP_VERSION__));
        const sha = JSON.parse(String(config.define?.__BUILD_SHA__));
        releaseIdentity = parsePWARelease({ version, sha });
        if (!releaseIdentity) throw new Error('Missing or invalid build release identity');
      },
      transformIndexHtml: {
        order: 'post',
        handler(html) {
          if (!releaseIdentity || !html.includes('</head>')) throw new Error('Missing release shell');
          return html.replace('</head>', '    ' + releaseShellMarker(releaseIdentity) + '\n</head>');
        },
      },
      generateBundle() {
        if (!releaseIdentity) throw new Error('Missing build release identity');
        this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify(releaseIdentity) });
      },
    },
    VitePWA({
      strategies: 'buildSW',
      filename: 'sw.js',
      swType: 'classic',
      registerType: 'prompt',
      // Manifest icon URLs include ?v, so avoid resolving them as disk paths.
      // The image files are already covered by the dist precache glob.
      includeManifestIcons: false,
      includeManifestShortcutIcons: false,
      maximumFileSizeToCacheInBytes: 3000000,
      buildSW: {
        swSrc: 'src/sw.ts',
        // The web manifest is added separately by the PWA plugin.
        globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
        // SDK Firebase/Vercel modules are rejected in every public build, not
        // merely excluded from the offline cache.
        globIgnores: ['social-share.png', 'version.json'],
      },
      manifest: {
        id: basePath,
        name: 'TheLogBook',
        short_name: 'TheLogBook',
        description: "L'app definitiva per il tracciamento di allenamento, nutrizione e progressi. Modalità ospite disponibile anche offline; l’account richiede una connessione.",
        theme_color: '#000000',
        background_color: '#000000',
        display: 'standalone',
        start_url: basePath,
        scope: basePath,
        lang: 'it-IT',
        categories: ['fitness', 'health', 'lifestyle'],
        shortcuts: [
          {
            name: "Allenamento",
            short_name: "Allenamento",
            description: "Vai alla sezione allenamento",
            url: "/?tab=training",
            icons: [{ src: "icon-192.png?v=20261006-vector-master", sizes: "192x192", type: "image/png" }]
          },
          {
            name: "Alimentazione",
            short_name: "Alimentazione",
            description: "Vai alla sezione nutrizione",
            url: "/?tab=nutrition",
            icons: [{ src: "icon-192.png?v=20261006-vector-master", sizes: "192x192", type: "image/png" }]
          }
        ],
        icons: [
          {
            src: 'icon-192.png?v=20261006-vector-master',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: 'icon-512.png?v=20261006-vector-master',
            sizes: '512x512',
            type: 'image/png'
          },
          {
            src: 'icon.svg?v=20261006-vector-master',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any'
          },
          {
            src: 'icon-maskable-512.png?v=20261006-vector-master',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable'
          }
        ]
      }
    }),
    process.env.npm_lifecycle_event === 'analyze' && visualizer({
      open: true,
      filename: 'bundle-stats.html',
      gzipSize: true,
      brotliSize: true
    })
  ],
  build: {
    modulePreload: false,
    sourcemap: false,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('chart.js') || id.includes('react-chartjs-2')) return 'chartjs';
          if (id.includes('node_modules/zod')) return 'vendor-zod';
          if (id.includes('node_modules/date-fns')) return 'vendor-dates';
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/') || id.includes('node_modules/zustand') || id.includes('node_modules/lucide-react')) return 'vendor';
        }
      }
    }
  }
})
