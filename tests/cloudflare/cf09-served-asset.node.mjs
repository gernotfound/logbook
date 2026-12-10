import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { matchesServedCloudflareAsset } from '../../scripts/verify-cloudflare-served-asset.mjs';
import { hasNoStoreInFinalResponse, hasImmutableCacheInFinalResponse } from '../../scripts/verify-cloudflare-cache-control.mjs';

const expected = Buffer.from('User-agent: *\nAllow: /\n\nSitemap: https://thelogbook.me/sitemap.xml\n');
const managed = [
  '# As a condition of accessing this website, you agree to abide by the following',
  '# content signals:',
  '',
  '# BEGIN Cloudflare Managed content',
  '',
  'User-agent: *',
  'Content-Signal: search=yes,ai-train=no,use=reference',
  'Allow: /',
  '',
  'User-agent: GPTBot',
  'Disallow: /',
  '',
  '# END Cloudflare Managed Content',
  '',
  '',
].join('\n');
const response = Buffer.concat([Buffer.from(managed), expected]);

void test('strict byte identity applies to HTML, SW, manifest and other static files', () => {
  for (const pathname of ['/', '/sw.js', '/manifest.webmanifest', '/sitemap.xml', '/assets/app-123.js']) {
    assert.equal(matchesServedCloudflareAsset(pathname, expected, expected), true);
    assert.equal(matchesServedCloudflareAsset(pathname, expected, response), false);
    assert.equal(matchesServedCloudflareAsset(pathname, expected, Buffer.concat([expected, Buffer.from('x')])), false);
  }
});

void test('HTML navigation rejects automatic Web Analytics beacon injection from the edge', () => {
  const shell = Buffer.from('<!DOCTYPE html><html><body><main>Training</main></body></html>');
  const injected = Buffer.from('<!DOCTYPE html><html><body><main>Training</main><script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon=\'{"token":"synthetic"}\'></script></body></html>');
  for (const pathname of ['/', '/index.html']) {
    assert.equal(matchesServedCloudflareAsset(pathname, shell, shell), true);
    assert.equal(matchesServedCloudflareAsset(pathname, shell, injected), false);
  }
});

void test('robots.txt permits the observed Cloudflare managed header only with exact app suffix', () => {
  assert.equal(matchesServedCloudflareAsset('/robots.txt', expected, expected), true);
  assert.equal(matchesServedCloudflareAsset('/robots.txt', expected, response), true);
});

void test('robots.txt rejects changed content, forged wrappers, missing markers and oversized prefixes', () => {
  const variants = [
    Buffer.concat([Buffer.from(managed), Buffer.from('User-agent: *\nDisallow: /\n')]),
    Buffer.concat([response, Buffer.from('\nUser-agent: *\nDisallow: /')]),
    Buffer.from(managed.replace('the following', 'the') + expected),
    Buffer.from(managed.replace('# BEGIN Cloudflare Managed content', '# BEGIN Other content') + expected),
    Buffer.from(managed.replace('# END Cloudflare Managed Content', '# END Other Content') + expected),
    Buffer.from(managed.replace('ai-train=no', 'ai-train=yes') + expected),
    Buffer.from(managed.replace('# END Cloudflare Managed Content', '# END Cloudflare Managed Content\n# END Cloudflare Managed Content') + expected),
    Buffer.from(managed.replace('# BEGIN Cloudflare Managed content', '# BEGIN Cloudflare Managed content\n# BEGIN Cloudflare Managed content') + expected),
    Buffer.concat([Buffer.from(managed), Buffer.alloc(9000, 0x20), expected]),
    Buffer.concat([Buffer.from(managed), Buffer.from([0xff]), expected]),
  ];
  for (const [index, variant] of variants.entries()) {
    assert.equal(matchesServedCloudflareAsset('/robots.txt', expected, variant), false, `rejected variant ${index}`);
  }
  assert.equal(matchesServedCloudflareAsset('/robots.txt', expected, Buffer.from('')), false);
});

void test('CLI preserves explicit exit codes for valid and corrupted served assets', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cf09-served-asset-'));
  const script = fileURLToPath(new URL('../../scripts/verify-cloudflare-served-asset.mjs', import.meta.url));
  const expectedFile = join(directory, 'expected.txt');
  const servedFile = join(directory, 'served.txt');
  try {
    writeFileSync(expectedFile, expected);
    writeFileSync(servedFile, response);
    const valid = spawnSync(process.execPath, [script, '/robots.txt', expectedFile, servedFile]);
    assert.equal(valid.status, 0, valid.stderr.toString());
    const invalidRoute = spawnSync(process.execPath, [script, '/sitemap.xml', expectedFile, servedFile]);
    assert.equal(invalidRoute.status, 1);
    writeFileSync(servedFile, Buffer.from('not the app'));
    const invalid = spawnSync(process.execPath, [script, '/robots.txt', expectedFile, servedFile]);
    assert.equal(invalid.status, 1);
    const missing = spawnSync(process.execPath, [script, '/robots.txt', expectedFile, join(directory, 'absent')]);
    assert.equal(missing.status, 1);
    const misuse = spawnSync(process.execPath, [script, '/robots.txt']);
    assert.equal(misuse.status, 2);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const chunkVerifier = fileURLToPath(new URL('../../scripts/verify-cloudflare-served-chunk.sh', import.meta.url));
const smokeSha = '0123456789abcdef0123456789abcdef01234567';

async function runChunkSmoke(responses, extension = '.js') {
  const directory = mkdtempSync(join(tmpdir(), 'cf09-chunk-'));
  const folder = join(directory, 'dist', 'assets');
  mkdirSync(folder, { recursive: true });
  const relative = 'dist/assets/synthetic' + extension;
  const payload = 'synthetic-bundle-bytes';
  writeFileSync(join(directory, relative), payload);
  const urls = [];
  const server = createServer((request, response) => {
    urls.push(request.url);
    const chosen = responses[Math.min(urls.length - 1, responses.length - 1)];
    if (chosen.drop) {
      request.socket.destroy();
      return;
    }
    const headers = { 'Content-Type': chosen.mime };
    if (chosen.cacheControl !== null) headers['Cache-Control'] = chosen.cacheControl ?? 'public, max-age=31536000, immutable';
    response.writeHead(chosen.status, headers);
    response.end(chosen.body);
  });
  try {
    await new Promise((done, fail) => {
      server.once('error', fail);
      server.listen(0, '127.0.0.1', done);
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const result = await new Promise((done, fail) => {
      const child = spawn('bash', [chunkVerifier, relative, origin, smokeSha], {
        cwd: directory,
        env: { ...process.env, CLOUDFLARE_CHUNK_RETRY_DELAY_SECONDS: '0',
          CLOUDFLARE_DIAG_RETRY_DELAY_SECONDS: '0' },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.once('error', fail);
      child.once('close', code => done({ code, stdout, stderr }));
    });
    return { ...result, urls };
  } finally {
    if (server.listening) await new Promise(done => server.close(done));
    rmSync(directory, { recursive: true, force: true });
  }
}

void test('chunk smoke requires immutable one-year cache on the same verified response', async () => {
  const result = await runChunkSmoke([
    { status: 200, mime: 'text/javascript', body: 'synthetic-bundle-bytes', cacheControl: 'public, max-age=60' },
    { status: 200, mime: 'text/javascript', body: 'synthetic-bundle-bytes', cacheControl: 'public, max-age=31536000, immutable' },
  ]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.urls.length, 2);
  assert.match(result.stdout, /attempt 2\/8/);
  const header = value => 'HTTP/2 200\r\nCache-Control: ' + value + '\r\n\r\n';
  assert.equal(hasImmutableCacheInFinalResponse(header('public, max-age=31536000, immutable')), true);
  for (const value of ['public, max-age=31536000', 'public, max-age=31536000, immutable, no-store',
    'public, max-age=31536000, immutable, max-age=0', 'public, max-age=31536000, immutable-fake']) {
    assert.equal(hasImmutableCacheInFinalResponse(header(value)), false);
  }
  assert.equal(hasImmutableCacheInFinalResponse(header('public, max-age=31536000, immutable') + header('no-store')), false);
});

void test('chunk smoke tolerates a transient 404 only after checking exact JS bytes and MIME', async () => {
  const result = await runChunkSmoke([
    { status: 404, mime: 'text/html', body: 'old deployment manifest' },
    { status: 200, mime: 'application/javascript', body: 'synthetic-bundle-bytes' },
  ]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.deepEqual(result.urls, ['/assets/synthetic.js', '/assets/synthetic.js']);
  assert.match(result.stdout, /verified on attempt 2\/8/);
});

void test('chunk smoke rejects wrong bytes and MIME until a later exact response', async () => {
  const result = await runChunkSmoke([
    { status: 200, mime: 'application/javascript', body: 'wrong bytes' },
    { status: 200, mime: 'text/html', body: 'synthetic-bundle-bytes' },
    { status: 200, mime: 'text/javascript', body: 'synthetic-bundle-bytes' },
  ]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.equal(result.urls.length, 3);
  assert.match(result.stdout, /verified on attempt 3\/8/);
});

void test('chunk smoke waits for late Cloudflare edge convergence with exact bytes', async () => {
  const result = await runChunkSmoke([
    ...Array.from({ length: 5 }, () => ({ status: 404, mime: 'text/html', body: '' })),
    { status: 200, mime: 'text/javascript', body: 'synthetic-bundle-bytes' },
  ]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.equal(result.urls.length, 6);
  assert.match(result.stdout, /verified on attempt 6\/8/);
});

void test('chunk smoke handles a broken connection without faking an ACK for the asset', async () => {
  const result = await runChunkSmoke([
    { drop: true },
    { status: 200, mime: 'application/javascript', body: 'synthetic-bundle-bytes' },
  ]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.equal(result.urls.length, 2);
});

void test('chunk smoke accepts exact CSS only with text/css and HTTP 200', async () => {
  const result = await runChunkSmoke([
    { status: 200, mime: 'text/css', body: 'synthetic-bundle-bytes' },
  ], '.css');
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.deepEqual(result.urls, ['/assets/synthetic.css']);
});

void test('chunk smoke fails closed after bounded 404 retries and reports the missing asset', async () => {
  const result = await runChunkSmoke([
    { status: 404, mime: 'text/html', body: 'still missing' },
  ]);
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.equal(result.urls.length, 10);
  assert.match(result.stdout, /Cloudflare initial asset mismatch on .*\/assets\/synthetic.js/);
  assert.match(result.stdout, /Initial HTTP: 404 text\/html/);
  assert.match(result.stdout, /Deployment rejected/);
  assert.doesNotMatch(result.stdout, /chunk verified on attempt/);
});

void test('chunk smoke fails closed for consistently incorrect MIME even with matching bytes', async () => {
  const result = await runChunkSmoke([
    { status: 200, mime: 'text/html', body: 'synthetic-bundle-bytes' },
  ]);
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.equal(result.urls.length, 10);
});

void test('diagnostic recovery after the last bounded retry cannot bypass the smoke gate', async () => {
  const result = await runChunkSmoke([
    ...Array.from({ length: 8 }, () => ({ status: 404, mime: 'text/html', body: '' })),
    { status: 200, mime: 'text/javascript', body: 'synthetic-bundle-bytes' },
  ]);
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.equal(result.urls.length, 10);
  assert.match(result.stdout, /exact: bytes recovered; the initial mismatch still fails/);
  assert.doesNotMatch(result.stdout, /chunk verified on attempt/);
});


// Execute the actual release-workflow shell snippets against a synthetic edge.
// Static assertions alone cannot catch set -e terminating before bounded retries.
const releaseWorkflow = readFileSync(new URL('../../.github/workflows/cloudflare-candidate.yml', import.meta.url), 'utf8');

function releaseShellSmoke(shortcut, targetPath = '/') {
  const beginning = shortcut
    ? '          shortcut_verified=false'
    : '          for path in / /index.html /about /privacy /terms /legal-pages.css /sw.js /manifest.webmanifest /version.json /release-identity.json /appearance.js /appearance.css /loading-wait.svg /robots.txt /sitemap.xml /icon-192.png /icon-512.png /icon-maskable-512.png /icon.svg /apple-touch-icon.png /favicon.png /favicon.ico /verifica-accesso /verifica-accesso.js "${workbox_paths[@]}"; do';
  const ending = shortcut ? '\n          # Missing static resources' : '\n          done';
  const start = releaseWorkflow.indexOf(beginning);
  assert.notEqual(start, -1, 'release smoke entry point must exist');
  const end = releaseWorkflow.indexOf(ending, start);
  assert.notEqual(end, -1, 'release smoke must have a finite shell boundary');
  const snippet = releaseWorkflow.slice(start, end + (shortcut ? 0 : ending.length));
  return shortcut ? snippet : snippet.replace(beginning, `          for path in ${targetPath}; do`);
}

async function runReleaseShellSmoke(responses, shortcut = false, targetPath = '/') {
  const directory = mkdtempSync(join(tmpdir(), 'cf09-release-shell-'));
  mkdirSync(join(directory, 'scripts'));
  mkdirSync(join(directory, 'dist'));
  writeFileSync(join(directory, 'dist', 'index.html'), 'synthetic-shell');
  // Exercise the real release shell without sleeping between synthetic edge responses.
  // Record every requested wait so a removed retry delay still fails this regression.
  const testBin = join(directory, 'test-bin');
  const sleepLog = join(directory, 'sleep-calls');
  mkdirSync(testBin);
  writeFileSync(join(testBin, 'sleep'),
    '#!/bin/sh\nprintf "%s\\n" "$*" >> "$LOGBOOK_TEST_SLEEP_LOG"\n', { mode: 0o755 });
  if (!shortcut && targetPath !== '/' && targetPath !== '/index.html') writeFileSync(join(directory, 'dist', targetPath.slice(1)), 'synthetic-icon-bytes');
  for (const script of ['verify-cloudflare-served-asset.mjs', 'verify-cloudflare-cache-control.mjs', 'cloudflare-asset-mismatch-diagnostics.sh']) {
    copyFileSync(fileURLToPath(new URL('../../scripts/' + script, import.meta.url)), join(directory, 'scripts', script));
  }
  const urls = [];
  const server = createServer((request, response) => {
    urls.push(request.url);
    const chosen = responses[Math.min(urls.length - 1, responses.length - 1)];
    if (chosen.drop) {
      request.socket.destroy();
      return;
    }
    const responseHeaders = { 'Content-Type': chosen.mime };
    if (chosen.cacheControl !== null) {
      responseHeaders['Cache-Control'] = chosen.cacheControl ?? 'no-cache, no-store, must-revalidate';
    }
    if (chosen.location !== undefined) responseHeaders.Location = chosen.location;
    response.writeHead(chosen.status, responseHeaders);
    response.end(chosen.body);
  });
  try {
    await new Promise((done, fail) => {
      server.once('error', fail);
      server.listen(0, '127.0.0.1', done);
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const result = await new Promise((done, fail) => {
      const child = spawn('bash', ['-c', 'set -euo pipefail\n' + releaseShellSmoke(shortcut, targetPath)], {
        cwd: directory,
        env: {
          ...process.env,
          PATH: testBin + ':' + process.env.PATH,
          LOGBOOK_TEST_SLEEP_LOG: sleepLog,
          CLOUDFLARE_APP_ORIGIN: origin,
          EXPECTED_SHA: smokeSha,
          CLOUDFLARE_DIAG_RETRY_DELAY_SECONDS: '0',
        },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.once('error', fail);
      child.once('close', code => done({ code, stdout, stderr, urls }));
    });
    const sleepCalls = existsSync(sleepLog)
      ? readFileSync(sleepLog, 'utf8').trim().split('\n') : [];
    assert.ok(sleepCalls.every(seconds => seconds === '3' || seconds === '0'),
      'release smoke must request only the reviewed retry/diagnostic delays');
    return { ...result, sleepCalls };
  } finally {
    if (server.listening) await new Promise(done => server.close(done));
    rmSync(directory, { recursive: true, force: true });
  }
}

void test('release HTML smoke retries a transient edge 404 and requires exact bytes', async () => {
  const result = await runReleaseShellSmoke([
    { status: 404, mime: 'text/html', body: 'old edge' },
    { status: 200, mime: 'text/html', body: 'synthetic-shell' },
  ]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.deepEqual(result.urls, ['/', '/']);
  assert.match(result.stdout, /Cloudflare asset verified/);
  assert.deepEqual(result.sleepCalls, ['3']);
});

void test('release HTML smoke accepts late edge convergence only with exact bytes', async () => {
  const result = await runReleaseShellSmoke([
    ...Array.from({ length: 4 }, () => ({ status: 404, mime: 'text/html', body: 'old edge' })),
    { status: 200, mime: 'text/html', body: 'synthetic-shell' },
  ]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.deepEqual(result.urls, ['/', '/', '/', '/', '/']);
  assert.match(result.stdout, /Cloudflare asset verified/);
  assert.deepEqual(result.sleepCalls, Array(4).fill('3'));
});

void test('release HTML smoke retries an interrupted transfer without accepting incomplete bytes', async () => {
  const result = await runReleaseShellSmoke([
    { drop: true },
    { status: 200, mime: 'text/html', body: 'synthetic-shell' },
  ]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.deepEqual(result.urls, ['/', '/']);
  assert.deepEqual(result.sleepCalls, ['3']);
});

void test('release HTML smoke rejects errors after eight attempts even if diagnostics recover', async () => {
  const result = await runReleaseShellSmoke([
    ...Array.from({ length: 8 }, () => ({ status: 404, mime: 'text/html', body: 'missing' })),
    { status: 200, mime: 'text/html', body: 'synthetic-shell' },
  ]);
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.equal(result.urls.length, 10);
  assert.match(result.stdout, /exact: bytes recovered; the initial mismatch still fails this deployment/);
  assert.deepEqual(result.sleepCalls, [...Array(7).fill('3'), '0', '0']);
  assert.match(result.stdout, /Deployment rejected/);
  assert.doesNotMatch(result.stdout, /Cloudflare asset verified/);
});

void test('release PWA shortcut smoke retries transient 404 and verifies the app shell', async () => {
  const result = await runReleaseShellSmoke([
    { status: 404, mime: 'text/html', body: 'not yet published' },
    { status: 200, mime: 'text/html', body: 'synthetic-shell' },
  ], true);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.deepEqual(result.urls, ['/?tab=training', '/?tab=training']);
  assert.deepEqual(result.sleepCalls, ['3']);
});

void test('release PWA icon smoke retries edge 404 then verifies exact PNG bytes and MIME', async () => {
  const result = await runReleaseShellSmoke([
    { status: 404, mime: 'text/html', body: 'old static edge' },
    { status: 200, mime: 'image/png', body: 'synthetic-icon-bytes' },
  ], false, '/icon-192.png');
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.deepEqual(result.urls, ['/icon-192.png', '/icon-192.png']);
  assert.deepEqual(result.sleepCalls, ['3']);
  assert.match(result.stdout, /Cloudflare asset verified/);
});

void test('release PWA icon smoke rejects matching bytes with invalid MIME', async () => {
  const result = await runReleaseShellSmoke([
    { status: 200, mime: 'text/html', body: 'synthetic-icon-bytes' },
  ], false, '/icon-192.png');
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /Unexpected public page status\/MIME/);
});


void test('release bootstrap JavaScript tolerates transient 404 only with exact bytes and executable MIME', async () => {
  const result = await runReleaseShellSmoke([
    { status: 404, mime: 'text/html', body: 'old edge' },
    { status: 200, mime: 'application/javascript', body: 'synthetic-icon-bytes' },
  ], false, '/appearance.js');
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.deepEqual(result.urls, ['/appearance.js', '/appearance.js']);
  assert.deepEqual(result.sleepCalls, ['3']);
});

void test('release checks optional Workbox runtime bytes, MIME and no-store', async () => {
  const result = await runReleaseShellSmoke([
    { status: 200, mime: 'text/javascript', body: 'synthetic-icon-bytes', cacheControl: null },
  ], false, '/workbox-synthetic.js');
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /Missing no-store on verified public asset: \/workbox-synthetic.js/);
});

void test('release metadata requires exact bytes, JSON MIME and no-store for both identities', async () => {
  for (const path of ['/version.json', '/release-identity.json']) {
    const good = await runReleaseShellSmoke([
      { status: 200, mime: 'application/json', body: 'synthetic-icon-bytes' },
    ], false, path);
    assert.equal(good.code, 0, good.stdout + good.stderr);
    assert.deepEqual(good.urls, [path]);
    for (const response of [
      { status: 200, mime: 'application/json', body: 'different-release' },
      { status: 200, mime: 'text/html', body: 'synthetic-icon-bytes' },
      { status: 200, mime: 'application/json', body: 'synthetic-icon-bytes', cacheControl: null },
    ]) {
      const failure = await runReleaseShellSmoke([response], false, path);
      assert.equal(failure.code, 1, failure.stdout + failure.stderr);
    }
  }
});

void test('release bootstrap CSS fails closed on wrong MIME even if all bytes match', async () => {
  const result = await runReleaseShellSmoke([
    { status: 200, mime: 'text/html', body: 'synthetic-icon-bytes' },
  ], false, '/appearance.css');
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /Unexpected public page status\/MIME/);
});

void test('release bootstrap SVG requires exact bytes with SVG MIME', async () => {
  const result = await runReleaseShellSmoke([
    { status: 200, mime: 'image/svg+xml', body: 'synthetic-icon-bytes' },
  ], false, '/loading-wait.svg');
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.deepEqual(result.urls, ['/loading-wait.svg']);
});

void test('release shell refuses cacheable HTML even when bytes and MIME are correct', async () => {
  const result = await runReleaseShellSmoke([
    { status: 200, mime: 'text/html', body: 'synthetic-shell', cacheControl: 'public, max-age=31536000' },
  ]);
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /Missing no-store on verified public asset: \/$/m);
});

void test('release bootstrap JavaScript refuses missing no-store even when bytes and MIME match', async () => {
  const result = await runReleaseShellSmoke([
    { status: 200, mime: 'text/javascript', body: 'synthetic-icon-bytes', cacheControl: null },
  ], false, '/appearance.js');
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /Missing no-store on verified public asset: \/appearance.js/);
});

void test('release validates direct precached /index.html bytes, MIME and no-store', async () => {
  const result = await runReleaseShellSmoke([
    { status: 200, mime: 'text/html', body: 'synthetic-shell' },
  ], false, '/index.html');
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.deepEqual(result.urls, ['/index.html']);
});

void test('release legal stylesheet rejects cacheable response despite matching bytes and MIME', async () => {
  const result = await runReleaseShellSmoke([
    { status: 200, mime: 'text/css', body: 'synthetic-icon-bytes', cacheControl: 'public, max-age=600' },
  ], false, '/legal-pages.css');
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /Missing no-store on verified public asset: \/legal-pages.css/);
});

void test('PWA deep-link shortcut must not accept cacheable shell response', async () => {
  const result = await runReleaseShellSmoke([
    { status: 200, mime: 'text/html', body: 'synthetic-shell', cacheControl: 'public, max-age=300' },
  ], true);
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.deepEqual(result.urls, ['/?tab=training']);
  assert.match(result.stdout, /Missing no-store on verified PWA shortcut/);
});

void test('no-store verifier reads only final HTTP response headers and exact directives', () => {
  const valid = 'HTTP/2 200\r\nCache-Control: no-cache, no-store, must-revalidate\r\n\r\n';
  assert.equal(hasNoStoreInFinalResponse(valid), true);
  assert.equal(hasNoStoreInFinalResponse('HTTP/2 200\r\nCache-Control: public, max-age=3600\r\n\r\n'), false);
  assert.equal(hasNoStoreInFinalResponse('HTTP/2 200\r\nCache-Control: x-no-store, max-age=3600\r\n\r\n'), false);
  assert.equal(hasNoStoreInFinalResponse('HTTP/2 200\r\nCache-Control: no-store-fake\r\n\r\n'), false);
  const redirect = 'HTTP/1.1 302 Found\r\nCache-Control: no-store\r\nLocation: /index.html\r\n\r\n' +
    'HTTP/2 200\r\nCache-Control: public, max-age=3600\r\n\r\n';
  assert.equal(hasNoStoreInFinalResponse(redirect), false);
  const proxy = 'HTTP/1.1 200 Connection established\r\nCache-Control: no-store\r\n\r\n' +
    'HTTP/2 200\r\nCache-Control: public, max-age=3600\r\n\r\n';
  assert.equal(hasNoStoreInFinalResponse(proxy), false);
  assert.equal(hasNoStoreInFinalResponse('HTTP/2 200\r\nX-Cache-Control: no-store\r\n\r\n'), false);
  assert.equal(hasNoStoreInFinalResponse('Cache-Control: no-store\r\n\r\n'), false);
});

void test('real release smoke rejects a no-store lookalike in Cache-Control', async () => {
  const result = await runReleaseShellSmoke([
    { status: 200, mime: 'text/html', body: 'synthetic-shell',
      cacheControl: 'public, max-age=3600, x-no-store' },
  ]);
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /Missing no-store on verified public asset: \/$/m);
});

void test('release /index.html accepts only a one-hop same-origin canonical redirect with verified shell', async () => {
  const result = await runReleaseShellSmoke([
    { status: 307, mime: 'text/html', location: '/', body: '' },
    { status: 200, mime: 'text/html', body: 'synthetic-shell' },
  ], false, '/index.html');
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.deepEqual(result.urls, ['/index.html', '/']);
});

void test('release /index.html rejects redirects to other same-origin HTML pages', async () => {
  const result = await runReleaseShellSmoke([
    { status: 307, mime: 'text/html', location: '/privacy', body: '' },
    { status: 200, mime: 'text/html', body: 'synthetic-shell' },
  ], false, '/index.html');
  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.deepEqual(result.urls, ['/index.html', '/privacy']);
  assert.match(result.stdout, /Unexpected canonical index redirect/);
});
