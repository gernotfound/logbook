/// <reference types="vitest" />
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { VitePWA } from '@unplugin-pwa/vite'
import { visualizer } from 'rollup-plugin-visualizer'
import { parsePWARelease, releaseShellMarker, type PWARelease } from './src/lib/pwaReleaseIdentity';

// The public PWA is deployed through Cloudflare.

const appVersion = process.env.npm_package_version || '0.0.0-dev'
export function resolvePublicBuildSha(env: Record<string, string | undefined>): string {
  return env.LOGBOOK_BUILD_SHA || env.EXPECTED_SHA || env.GITHUB_SHA || 'dev';
}
const buildSha = resolvePublicBuildSha(process.env)
const buildHash = buildSha.slice(0, 7)
const buildTime = new Date().toISOString()
let releaseIdentity: PWARelease | null = null;

// Every emitted chunk, including lazy-loaded chunks, must reject diagnostics.
const forbiddenDiagnosticModule = /(?:^|\/)node_modules\/@opentelemetry\/(?!api(?:\/|$))[^/]+(?:\/|$)/i;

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
const testSource = /^tests\//i;
const projectRoot = process.cwd().replaceAll('\\', '/').replace(/\/$/, '');
const privateServerSource = /^(?:api|server)\/[^?]+\.[cm]?[jt]sx?(?:\?|$)/i;

export function assertNoRetiredPublicProviders(moduleIds: Iterable<string>): void {
  for (const id of moduleIds) {
    const normalized = id.replaceAll('\\', '/');
    const sourcePath = normalized.startsWith(projectRoot + '/')
      ? normalized.slice(projectRoot.length + 1) : normalized;
    if (testSource.test(sourcePath) || privateServerSource.test(sourcePath)) {
      throw new Error(`Test or private server module forbidden in public Cloudflare bundle: ${normalized}`);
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
        // Test fixtures and private server modules are rejected in every public build, not
        // merely excluded from the offline cache.
        globIgnores: ['social-share.png', 'version.json', '404.html'],
      },
      manifest: {
        id: basePath,
        name: 'TheLogBook',
        short_name: 'TheLogBook',
        description: "L'app definitiva per il tracciamento di allenamento, nutrizione e progressi. Modalità ospite disponibile anche offline; con l’account funzionano senza rete solo gli allenamenti.",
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
        // Vite 8/Rolldown: function-form chunk names can weld React into the
        // chartjs chunk, so the entry statically imports Chart.js at startup.
        // test + static name keeps React/jsx in vendor; chartjs stays lazy.
        codeSplitting: {
          groups: [
            {
              name: 'chartjs',
              test: /node_modules[\\/](?:chart\.js|react-chartjs-2)[\\/]/,
              priority: 1,
            },
            {
              name: 'vendor-zod',
              test: /node_modules[\\/]zod[\\/]/,
              priority: 2,
            },
            {
              name: 'vendor-dates',
              test: /node_modules[\\/]date-fns[\\/]/,
              priority: 2,
            },
            {
              name: 'vendor',
              test: /node_modules[\\/](?:react|react-dom|scheduler|zustand|lucide-react)[\\/]/,
              priority: 3,
            },
          ],
        },
      }
    }
  }
})
