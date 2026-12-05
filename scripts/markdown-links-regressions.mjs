import assert from 'node:assert/strict';
import test from 'node:test';
import { checkMarkdownLinks, markdownTargets } from './markdown-links.mjs';

function verify(sources, files) {
  const trackedMarkdown = [...new Set([...sources, ...files.keys()])].filter(path => path.endsWith('.md'));
  return checkMarkdownLinks(trackedMarkdown, {
    read: name => files.get(name),
    exists: name => files.has(name),
  });
}

await test('valid relative document, directory, image, and reference links resolve', () => {
  const files = new Map([
    ['docs/README.md', [
      '[archive](architecture/archive.md#safety)',
      '[folder](compliance/)',
      '![icon](../assets/icon.svg)',
      '[external](https://example.com/missing)',
      '[local reference]: <operations/guide%20book.md>',
    ].join('\n')],
    ['docs/architecture/archive.md', '# Safety'],
    ['docs/compliance/', ''],
    ['docs/operations/guide book.md', '# Guide'],
    ['assets/icon.svg', '<svg></svg>'],
  ]);
  assert.deepEqual(verify(['docs/README.md'], files), []);
});

await test('broken links and traversal report source filename and line', () => {
  const files = new Map([['docs/README.md', '[missing](nope.md)\n[outside](../../private.md)']]);
  const failures = verify(['docs/README.md'], files);
  assert.equal(failures.length, 2);
  assert.match(failures[0], /docs\/README.md:1: missing/);
  assert.match(failures[1], /docs\/README.md:2: missing or out-of-repository/);
});

await test('fenced and inline code containing links is not parsed', () => {
  const code = ['```md', '[example](missing.md)', '```', 'Use `[fake](missing.md)` inline.', '[real](real.md)'].join('\n');
  assert.deepEqual(markdownTargets(code), [{ target: 'real.md', line: 5 }]);
});

await test('reference definition and HTML href are checked', () => {
  const file = '[ref]: missing.md\n<a href="also-missing.md">read</a>';
  const failures = verify(['docs/a.md'], new Map([['docs/a.md', file]]));
  assert.equal(failures.length, 2);
});

await test('encoded URI errors fail closed; external URLs are excluded and valid anchors are checked', () => {
  const input = '[bad](%GG.md)\n[external](mailto:support@example.com)\n# Intro\n[anchor](#intro)';
  const failures = verify(['AGENTS.md'], new Map([['AGENTS.md', input]]));
  assert.equal(failures.length, 1);
  assert.match(failures[0], /malformed URL encoding/);
});

await test('missing local and cross-document Markdown anchors fail with source lines', () => {
  const files = new Map([
    ['docs/index.md', '# Intro\n[good](#intro)\n[missing](#gone)\n[cross](guide.md#absent)'],
    ['docs/guide.md', '# Present'],
  ]);
  const failures = verify(['docs/index.md'], files);
  assert.equal(failures.length, 2);
  assert.match(failures[0], /docs\/index\.md:3: missing Markdown anchor/);
  assert.match(failures[1], /docs\/index\.md:4: missing Markdown anchor/);
});

await test('GitHub heading punctuation, duplicate suffixes and explicit HTML anchors resolve', () => {
  const files = new Map([
    ['docs/index.md', [
      '[first](guide.md#host-1--dnssec--hsts-05122026)',
      '[second](guide.md#host-1--dnssec--hsts-05122026-1)',
      '[manual](guide.md#manual)',
      '[named](guide.md#install-kinde-worker)',
    ].join('\n')],
    ['docs/guide.md', [
      '# HOST-1 — DNSSEC / HSTS (05/12/2026)',
      '# HOST-1 — DNSSEC / HSTS (05/12/2026)',
      '## Install [Kinde](https://example.com) `Worker`',
      '<a id="manual"></a>',
    ].join('\n')],
  ]);
  assert.deepEqual(verify(['docs/index.md'], files), []);
});

await test('fenced headings are not anchors; malformed fragments fail closed', () => {
  const files = new Map([
    ['docs/index.md', [
      '[bad](#ghost)',
      '[bad-encoding](#%GG)',
      '[asset](icon.svg#layer-id)',
      '~~~md',
      '# Ghost',
      '~~~',
    ].join('\n')],
    ['docs/icon.svg', '<svg id="layer-id"></svg>'],
  ]);
  const failures = verify(['docs/index.md'], files);
  assert.equal(failures.length, 2);
  assert.match(failures[0], /missing Markdown anchor/);
  assert.match(failures[1], /malformed anchor encoding/);
});

await test('untracked Markdown is never read even when linked from a trusted source', () => {
  const sources = ['docs/index.md'];
  const files = new Map([
    ['docs/index.md', '[link](unsafe.md#heading)'],
    ['docs/unsafe.md', '# Heading'],
  ]);
  let reads = 0;
  const failures = checkMarkdownLinks(sources, {
    read: name => {
      reads += 1;
      assert.equal(name, 'docs/index.md');
      return files.get(name);
    },
    exists: name => files.has(name),
  });
  assert.equal(reads, 1);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /missing Markdown anchor/);
});

await test('HTML tags and Markdown links have stable headings without nested sanitization', () => {
  const files = new Map([
    ['docs/index.md', [
      '[inline](guide.md#title)',
      '[formatted](guide.md#hello-world)',
      '[nested](guide.md#title-1)',
    ].join('\n')],
    ['docs/guide.md', [
      '# Ti<s<em>tle</em>',
      '## Hello <strong>world</strong>',
      '# Title',
    ].join('\n')],
  ]);
  assert.deepEqual(verify(['docs/index.md'], files), []);
});
