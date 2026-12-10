import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { assertCloudflareSeo, assertCloudflareHtmlOrigin, assertCloudflareLegalPageCanonical } from '../../scripts/cloudflare-seo.mjs';

const target = 'https://thelogbook.me';
const robots = 'User-agent: *\nAllow: /\n\nSitemap: https://thelogbook.me/sitemap.xml\n';
const sitemap = '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://thelogbook.me/</loc></url></urlset>';

void test('canonical SEO artifacts already point to the public origin without rewriting', () => {
  for (const [file, sample] of [['robots.txt', robots], ['sitemap.xml', sitemap]]) {
    assert.doesNotThrow(() => assertCloudflareSeo(file, sample, target));
    const source = readFileSync(new URL('../../public/' + file, import.meta.url), 'utf8');
    assert.doesNotThrow(() => assertCloudflareSeo(file, source, target));
  }
});

void test('reject retired or lookalike hosts, embedded URLs and duplicate canonical records', () => {
  for (const candidate of [
    'https://retired.example/sitemap.xml',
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
  assert.throws(() => assertCloudflareSeo('sitemap.xml', sitemap.replace('thelogbook.me', 'retired.example'), target));
  assert.throws(() => assertCloudflareSeo('robots.txt', robots, 'http://thelogbook.me'));
  assert.throws(() => assertCloudflareSeo('unknown.txt', robots, target));
});

void test('sitemap validation reads the actual XML location, not comments or malformed markup', () => {
  const canonical = '<loc>https://thelogbook.me/</loc>';
  const commented = '<!--' + canonical + '-->';
  const namespace = 'http://www.sitemaps.org/schemas/sitemap/0.9';
  const prefixed = '<s:urlset xmlns:s="' + namespace + '"><s:url><s:loc>https://thelogbook.me/</s:loc></s:url></s:urlset>';
  assert.doesNotThrow(() => assertCloudflareSeo('sitemap.xml', prefixed, target));
  assert.doesNotThrow(() => assertCloudflareSeo('sitemap.xml', sitemap.replace(canonical, '<!-- note -->' + canonical), target));
  for (const malformed of [
    sitemap.replace(canonical, commented),
    sitemap.replace(canonical, commented + '<s:loc xmlns:s="' + namespace + '">https://retired.example/</s:loc>'),
    sitemap.replace(canonical, canonical + '<s:loc xmlns:s="urn:other">https://retired.example/</s:loc>'),
    sitemap.replace(canonical, '<loc xmlns="">https://thelogbook.me/</loc>'),
    sitemap.replace(canonical, '<wrapper>' + canonical + '</wrapper>'),
    sitemap.replace(canonical, '<loc><nested>https://thelogbook.me/</nested></loc>'),
    sitemap.replace('</urlset>', '<url></url></urlset>'),
    sitemap.replace('</urlset>', ''),
    sitemap.replace(namespace, 'urn:other'),
    sitemap.replace('?><urlset', '?><!DOCTYPE urlset><urlset'),
  ]) assert.throws(() => assertCloudflareSeo('sitemap.xml', malformed, target));
});

void test('validate canonical and social metadata and reject every unapproved absolute URL', () => {
  const valid = '<link rel="canonical" href="https://thelogbook.me/">' +
    '<meta property="og:url" content="https://thelogbook.me/">' +
    '<meta property="og:image" content="https://thelogbook.me/social-share.png?v=revision">' +
    '<meta property="og:image:secure_url" content="https://thelogbook.me/social-share.png?v=revision">' +
    '<meta name="twitter:image" content="https://thelogbook.me/social-share.png?v=revision">';
  assert.doesNotThrow(() => assertCloudflareHtmlOrigin(valid, target));
  assert.doesNotThrow(() => assertCloudflareHtmlOrigin(valid + '<script src="/assets/app.js"></script>', target));
  for (const bad of [
    valid.replaceAll(target, 'https://retired.example'),
    valid.replace('property="og:url" content="https://thelogbook.me/"', 'property="og:url" content="/"'),
    valid.replace('https://thelogbook.me/social-share.png', 'https://thelogbook.me/other.png'),
    valid.replace('https://thelogbook.me/social-share.png', 'https://thelogbook.me.evil.example/social-share.png'),
    valid + '<meta content="https://retired.example/icon.png">',
    valid + '<meta content="https://other.example/?next=https://thelogbook.me/">',
    valid + '<script src="//other.example/app.js"></script>',
    valid + '<script src=https://other.example/app.js></script>',
    valid + '<link href="https:&#47;&#47;other.example/style.css">',
    valid + '<link href="https://other.example/style.css" rel="stylesheet">',
    valid + '<link href="https://other.example/" rel="CANONICAL">',
    valid + '<meta content="https://thelogbook.me/" property="OG:URL">',
    valid + '<link href="https://other.example/style.css"\n rel="stylesheet">',
    valid + '<link href="https://user@thelogbook.me/style.css">',
    valid + '<link rel="canonical" href="https://thelogbook.me/">',
    valid + '<meta property="og:url" content="https://thelogbook.me/">',
    valid.replace(/<meta name="twitter:image"[^>]+>/, ''),
  ]) assert.throws(() => assertCloudflareHtmlOrigin(bad, target));
});

void test('raw app-shell SEO tags use the live public origin even without a build override', () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  assert.match(html, /<link rel="canonical" href="https:\/\/thelogbook\.me\/">/);
  assert.match(html, /<meta property="og:url" content="https:\/\/thelogbook\.me\/">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/thelogbook\.me\/social-share\.png/);
  assert.match(html, /<meta property="og:image:secure_url" content="https:\/\/thelogbook\.me\/social-share\.png/);
  assert.match(html, /<meta name="twitter:image" content="https:\/\/thelogbook\.me\/social-share\.png/);
  assert.doesNotThrow(() => assertCloudflareHtmlOrigin(html, target));
});

void test('public legal pages have one canonical URL for their own route', () => {
  for (const file of ['about.html', 'privacy.html', 'terms.html']) {
    const html = readFileSync(new URL('../../public/' + file, import.meta.url), 'utf8');
    const expected = target + '/' + file.slice(0, -5);
    assert.doesNotThrow(() => assertCloudflareLegalPageCanonical(file, html, target));
    const valid = '<head><link rel="canonical" href="' + expected + '"></head>';
    assert.doesNotThrow(() => assertCloudflareLegalPageCanonical(file, valid + '<body><a href="https://authority.example/">External authority</a></body>', target));
    for (const bad of [
      valid.replace(expected, 'https://retired.example/'),
      valid.replace(expected, target + '/'),
      valid.replace(expected, expected + '.html'),
      valid.replace(expected, expected + '?source=legacy'),
      '<head><!--' + valid + '--></head>',
      '<body><link rel="canonical" href="' + expected + '"></body>',
      valid.replace('</head>', '<link href="' + expected + '" rel="CANONICAL"></head>'),
    ]) assert.throws(() => assertCloudflareLegalPageCanonical(file, bad, target));
  }
  assert.throws(() => assertCloudflareLegalPageCanonical('index.html', '', target));
});
