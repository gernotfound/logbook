import { readdirSync } from 'node:fs';
import { join } from 'node:path';

// Vite copies public/ verbatim. Validate the output independently of its
// precache and module graph: an unreferenced HTML/JS file is still public.
const required = [
  'index.html', '404.html', 'about.html', 'privacy.html', 'terms.html',
  'appearance.css', 'appearance.js', 'legal-pages.css', 'loading-wait.svg',
  'robots.txt', 'sitemap.xml', 'googledf0490eff14159b5.html',
  'icon.svg', 'favicon.png', 'favicon.ico', 'apple-touch-icon.png',
  'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'social-share.png',
  'sw.js', 'manifest.webmanifest', 'version.json',
];
const wellKnown = ['security.txt'];
const uploadMetadata = ['_headers', '.assetsignore'];
const generatedChunk = /^[\w.-]+-[\w-]{8}\.(?:js|css)$/;

/** @param {string} root */
export function inspectPublicAssetInventory(root) {
  const failures = [];
  const files = [];
  const entries = readdirSync(root, { withFileTypes: true });
  const expected = new Set(required);
  for (const entry of entries) {
    if (entry.name === 'assets' && entry.isDirectory()) {
      const chunks = readdirSync(join(root, 'assets'), { withFileTypes: true });
      if (!chunks.length) failures.push('Missing generated chunks in assets/');
      for (const chunk of chunks) {
        const path = 'assets/' + chunk.name;
        if (!chunk.isFile() || !generatedChunk.test(chunk.name)) failures.push('Unexpected public artifact: ' + path);
        else files.push(path);
      }
    } else if (entry.name === '.well-known' && entry.isDirectory()) {
      for (const document of readdirSync(join(root, '.well-known'), { withFileTypes: true })) {
        const path = '.well-known/' + document.name;
        if (!document.isFile() || !wellKnown.includes(document.name)) failures.push('Unexpected public artifact: ' + path);
        else files.push(path);
      }
    } else if (entry.isFile() && (expected.has(entry.name) || uploadMetadata.includes(entry.name)
        || /^workbox-[\w-]+\.js$/.test(entry.name))) {
      files.push(entry.name);
      expected.delete(entry.name);
    } else {
      failures.push('Unexpected public artifact: ' + entry.name);
    }
  }
  if (!entries.some(entry => entry.name === 'assets' && entry.isDirectory())) failures.push('Missing assets/ directory');
  for (const name of wellKnown) {
    if (!files.includes('.well-known/' + name)) failures.push('Missing public artifact: .well-known/' + name);
  }
  for (const name of expected) failures.push('Missing public artifact: ' + name);
  return { failures, files: files.sort() };
}
