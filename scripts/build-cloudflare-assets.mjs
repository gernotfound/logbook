import { readFileSync, copyFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { assertCloudflareSeo, assertCloudflareHtmlOrigin, assertCloudflareLegalPageCanonical } from './cloudflare-seo.mjs';
import { withoutLegacyBackend } from './public-frontend-environment.mjs';

const value = process.env.CLOUDFLARE_APP_ORIGIN;
if (!value) throw new Error('CLOUDFLARE_APP_ORIGIN is required');
if (value !== 'https://thelogbook.me') {
  throw new Error('Cloudflare publication must use the reviewed canonical HTTPS origin');
}
const build = spawnSync('npm', ['run', 'build'], {
  env: withoutLegacyBackend(process.env),
  stdio: 'inherit',
});
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status || 1);

for (const file of ['robots.txt', 'sitemap.xml']) {
  assertCloudflareSeo(file, readFileSync('dist/' + file, 'utf8'), value);
}
copyFileSync('cloudflare/_headers', 'dist/_headers');
copyFileSync('cloudflare/.assetsignore', 'dist/.assetsignore');
for (const file of ['index.html', 'about.html', 'privacy.html', 'terms.html', 'legal-pages.css', 'sw.js', 'manifest.webmanifest', 'robots.txt', 'sitemap.xml', '_headers']) {
  if (!existsSync('dist/' + file)) throw new Error('Cloudflare artifact missing ' + file);
}
for (const file of ['verifica-accesso.html', 'verifica-accesso.js']) {
  if (existsSync('dist/' + file)) throw new Error('Retired diagnostic in public artifact: ' + file);
}
assertCloudflareHtmlOrigin(readFileSync('dist/index.html', 'utf8'), value);
for (const file of ['about.html', 'privacy.html', 'terms.html']) {
  assertCloudflareLegalPageCanonical(file, readFileSync('dist/' + file, 'utf8'), value);
}
console.log('Cloudflare static assets prepared without legacy Firebase/Vercel configuration');
