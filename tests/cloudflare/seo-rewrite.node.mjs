import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { assertCloudflareSeo, assertCloudflareHtmlOrigin } from '../../scripts/cloudflare-seo.mjs';

const target = 'https://thelogbook.me';
const robots = 'User-agent: *\nAllow: /\n\nSitemap: https://thelogbook.me/sitemap.xml\n';
const sitemap = '<?xml version="1.0"?><urlset><url><loc>https://thelogbook.me/</loc></url></urlset>';

void test('canonical SEO artifacts already point to the public origin without rewriting', () => {
  for (const [file, sample] of [['robots.txt', robots], ['sitemap.xml', sitemap]]) {
    assert.doesNotThrow(() => assertCloudflareSeo(file, sample, target));
    const source = readFileSync(new URL('../../public/' + file, import.meta.url), 'utf8');
    assert.doesNotThrow(() => assertCloudflareSeo(file, source, target));
  }
});

void test('reject retired or lookalike hosts, embedded URLs and duplicate canonical records', () => {
  for (const candidate of [
    'https://thelogbook.web.app/sitemap.xml',
    'https://thelogbook.me.evil.example/sitemap.xml',
    'https://evil.example/?next=https://thelogbook.me/sitemap.xml',
    'https://thelogbook.me@evil.example/sitemap.xml',
    'http://thelogbook.me/sitemap.xml',
  ]) {
    assert.throws(() => assertCloudflareSeo('robots.txt', 'Sitemap: ' + candidate + '\n', target));
  }
  assert.throws(() => assertCloudflareSeo('robots.txt', robots + robots, target));
  assert.throws(() => assertCloudflareSeo('robots.txt', robots + 'Sitemap:\n', target));
  assert.throws(() => assertCloudflareSeo('robots.txt', 'User-agent: *\n', target));
  assert.throws(() => assertCloudflareSeo('sitemap.xml', '<loc>https://evil.example/?next=https://thelogbook.me/</loc>', target));
  assert.throws(() => assertCloudflareSeo('sitemap.xml', sitemap + sitemap, target));
  assert.throws(() => assertCloudflareSeo('sitemap.xml', sitemap + '<loc/>', target));
  assert.throws(() => assertCloudflareSeo('sitemap.xml', sitemap.replace('thelogbook.me', 'thelogbook.web.app'), target));
  assert.throws(() => assertCloudflareSeo('robots.txt', robots, 'http://thelogbook.me'));
  assert.throws(() => assertCloudflareSeo('unknown.txt', robots, target));
});

void test('validate parsed HTML canonical and reject remaining old-origin attributes', () => {
  const htmlTarget = 'https://thelogbook.example';
  const valid = '<link rel="canonical" href="https://thelogbook.example/"><meta property="og:image" content="https://thelogbook.example/image.png">';
  assert.doesNotThrow(() => assertCloudflareHtmlOrigin(valid, htmlTarget));
  assert.throws(() => assertCloudflareHtmlOrigin(valid.replace('thelogbook.example/', 'thelogbook.web.app/'), htmlTarget));
  assert.throws(() => assertCloudflareHtmlOrigin(valid + '<meta content="https://thelogbook.web.app/icon.png">', htmlTarget));
  assert.doesNotThrow(() => assertCloudflareHtmlOrigin(valid + '<meta content="https://other.example/?next=https://thelogbook.web.app/">', htmlTarget));
});

void test('raw app-shell SEO tags use the live public origin even without a build override', () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  assert.match(html, /<link rel="canonical" href="https:\/\/thelogbook\.me\/">/);
  assert.match(html, /<meta property="og:url" content="https:\/\/thelogbook\.me\/">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/thelogbook\.me\/social-share\.png/);
  assert.match(html, /<meta property="og:image:secure_url" content="https:\/\/thelogbook\.me\/social-share\.png/);
  assert.match(html, /<meta name="twitter:image" content="https:\/\/thelogbook\.me\/social-share\.png/);
  assert.doesNotMatch(html, /https:\/\/thelogbook\.web\.app\//);
});
