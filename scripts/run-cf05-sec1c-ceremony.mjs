// Run on a custodian-controlled computer only, never on a hosted runner.
// A Cloudflare-scoped token stays on that computer; the external KEK is NEVER
// read by this process. The private signing key remains non-exportable in RAM.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { prepareLocalSec1cOperator } from '../cloudflare/api/sec1c-kek-proof.mjs';
import { verifyPrivateWorkerBindings } from './verify-cloudflare-api-provider.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const script = 'thelogbook-api-isolated';
const baseBindings = [
  'API_ORIGIN', 'AUTH_GATE', 'CLOUD_ACCOUNT_KEK_V1',
  'CONSENT_PRIVACY_VERSION', 'CONSENT_TERMS_VERSION', 'DB', 'RECOVERY_DB',
].sort();
const temporary = [
  'CF05_SEC1C_OPERATOR_PUBLIC_KEY', 'CF05_SEC1C_OPERATOR_SESSION',
  'CF05_SEC1C_SESSION_EXPIRES_AT_MS', 'CF05_SEC1C_ENABLED',
];
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
const command = process.argv[2] ?? '--preflight';
const allowed = ['--preflight', '--execute', '--cleanup-only'];
const assertValid = (ok, message) => { if (!ok) throw Error(message); };
const endpoint = () => `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${script}`;
const headers = () => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 }).trim();
}
function verifyLocalMain() {
  assertValid(git('branch', '--show-current') === 'main', 'Use a clean main checkout');
  assertValid(git('status', '--porcelain') === '', 'Local working tree is not clean');
  const current = git('rev-parse', 'HEAD');
  const remote = git('ls-remote', '--exit-code', 'origin', 'refs/heads/main').split(/\s/)[0];
  assertValid(current === remote, 'main advanced or local checkout is stale');
  return current;
}
async function provider(method, suffix, body) {
  const response = await fetch(endpoint() + suffix, {
    method, headers: headers(), ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.success !== true) throw Error('Cloudflare provider operation refused');
  return result.result;
}
async function bindings() {
  const settings = await provider('GET', '/settings');
  assertValid(Array.isArray(settings?.bindings), 'Missing Worker settings readback');
  return settings.bindings;
}
function assertBindings(items, temp = false) {
  const wanted = [...baseBindings, ...(temp ? temporary : [])].sort();
  assert.deepEqual(items.map(item => item.name).sort(), wanted,
    'Unreviewed Worker bindings: stop without replacing existing resources');
  assertValid(items.find(item => item.name === 'CLOUD_ACCOUNT_KEK_V1')?.type === 'secret_text',
    'KEK binding type changed');
  if (temp) assertValid(temporary.every(name =>
    items.find(item => item.name === name)?.type === 'secret_text'), 'Temporary bindings incomplete');
}
async function activeVersion() {
  const result = await provider('GET', '/deployments?per_page=10');
  const list = (Array.isArray(result) ? result : result?.deployments) ?? [];
  const top = [...list].sort((a, b) => String(b.created_on).localeCompare(String(a.created_on)))[0];
  assertValid(top?.versions?.length === 1 && top.versions[0].percentage === 100,
    'API Worker must have a single fully deployed version');
  return { deployment: top.id, version: top.versions[0].version_id };
}
async function verifyMainReleaseGate(sha) {
  const githubHeaders = {
    accept: 'application/vnd.github+json',
    'user-agent': 'thelogbook-sec1c-custodian',
    ...(process.env.GH_TOKEN ? { authorization: 'Bearer ' + process.env.GH_TOKEN } : {}),
  };
  async function get(path) {
    const response = await fetch('https://api.github.com/repos/gernotfound/logbook' + path, {
      headers: githubHeaders, signal: AbortSignal.timeout(15_000),
    });
    assertValid(response.ok, 'Cannot verify GitHub main release gate');
    return response.json();
  }
  const workflows = await get('/actions/runs?event=push&head_sha=' + sha + '&per_page=100');
  const success = workflows.workflow_runs?.filter(run =>
    run.name === 'Milestone Verification' && run.head_sha === sha
    && run.status === 'completed' && run.conclusion === 'success') ?? [];
  assertValid(success.length === 1, 'No unique successful exact-main Milestone Verification');
  const jobs = await get('/actions/runs/' + success[0].id + '/jobs?per_page=100');
  for (const name of ['Main Release Gate', 'Security / CodeQL']) {
    const found = jobs.jobs?.filter(job => job.name === name) ?? [];
    assertValid(found.length === 1 && found[0].conclusion === 'success',
      'Missing verified exact-main release gate: ' + name);
  }
}

// A missing or stale install must stop here, before any provider change.
// node_modules is ignored by git: compare every installed package with the lock,
// not only Wrangler. Optional entries belong to other platforms when absent.
export function verifyLockedWrangler(base = join(root, 'tools/wrangler')) {
  const { packages } = JSON.parse(readFileSync(join(base, 'package-lock.json'), 'utf8'));
  const matches = ([path, locked]) => {
    const manifest = join(base, path, 'package.json');
    if (!existsSync(manifest)) return locked.optional === true;
    return JSON.parse(readFileSync(manifest, 'utf8')).version === locked.version;
  };
  assertValid(existsSync(join(base, 'node_modules/wrangler/bin/wrangler.js'))
    && Object.entries(packages).filter(([path]) => path !== '').every(matches),
  'Run npm run wrangler:install first');
}
async function preflight() {
  verifyLockedWrangler();
  assertValid(/^[a-f0-9]{32}$/.test(account ?? '') && !!token,
    'Set Cloudflare account ID and a scoped token locally, never in chat');
  await verifyPrivateWorkerBindings({ account, bearer: token });
  assertBindings(await bindings());
  const sub = await provider('GET', '/subdomain');
  assertValid(sub.enabled === false && sub.previews_enabled === false,
    'Worker public or preview URLs are enabled');
  return activeVersion();
}
async function putSecret(name, value) {
  await provider('PUT', '/secrets', { name, type: 'secret_text', text: value });
}
async function removeSecrets() {
  const names = (await bindings()).map(b => b.name);
  for (const name of [...temporary].reverse()) {
    if (names.includes(name)) await provider('DELETE', '/secrets/' + name);
  }
  assertBindings(await bindings());
}
async function wrangler(args, { detached = false } = {}) {
  const child = spawn(process.execPath, ['tools/wrangler/node_modules/wrangler/bin/wrangler.js', ...args], {
    cwd: root, env: Object.fromEntries(Object.entries(process.env)
      .filter(([name]) => name !== 'GH_TOKEN')), stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  if (detached) {
    // All output remains local; never forward Worker responses into an agent.
    child.stdout.resume();
    child.stderr.resume();
    return child;
  }
  const timeout = new AbortController();
  try {
    return await Promise.race([
      new Promise((ok, reject) => {
        child.once('error', reject);
        child.once('exit', code => code === 0 ? ok(true) : reject(Error('Wrangler failed')));
      }),
      sleep(120_000, undefined, { signal: timeout.signal, ref: false }).then(() => {
        child.kill();
        throw Error('Wrangler timed out');
      }),
    ]);
  } finally { timeout.abort(); }
}
async function availablePort() {
  return new Promise((ok, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => ok(port));
    });
  });
}
async function waitForLoopback(port, processHandle) {
  for (let attempt = 0; attempt < 75; attempt++) {
    assertValid(processHandle.exitCode === null, 'Local Wrangler worker stopped');
    try {
      const result = await fetch(`http://127.0.0.1:${port}/__internal/sec1c/local-proof`, {
        method: 'GET', signal: AbortSignal.timeout(1000),
      });
      if (result.status === 404) return;
    } catch { /* Local worker has not started yet. */ }
    await sleep(500);
  }
  throw Error('Local remote binding did not become available');
}
function canonical(value, bytes) {
  assertValid(typeof value === 'string' && value.length <= 512
    && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value),
  'Untrusted attestation field');
  const data = Buffer.from(value, 'base64');
  assertValid(data.length === bytes && data.toString('base64') === value,
    'Untrusted attestation bytes');
  return value;
}

export function safeEvidence(request, proof, source, sha) {
  assertValid(request && typeof request === 'object' && !Array.isArray(request)
    && Object.keys(request).sort().join(',') === 'challenge,expiresAtMs,format,session,signature'
    && request.format === 'thelogbook-sec1c-challenge-v1'
    && Number.isSafeInteger(request.expiresAtMs), 'Untrusted challenge envelope');
  assertValid(proof && typeof proof === 'object' && !Array.isArray(proof)
    && Object.keys(proof).sort().join(',') ===
      'challenge,ciphertext,expiresAtMs,format,iv,session,tag'
    && proof.format === 'thelogbook-sec1c-proof-v1'
    && proof.session === request.session && proof.challenge === request.challenge
    && proof.expiresAtMs === request.expiresAtMs, 'Untrusted proof envelope');
  assertValid(/^[a-f0-9-]{36}$/.test(source?.deployment ?? '')
    && /^[a-f0-9-]{36}$/.test(source?.version ?? '')
    && /^[a-f0-9]{40}$/.test(sha), 'Untrusted provider identity');
  // Only these fixed, non-secret fields may cross from the remote response to
  // local evidence. Reject arbitrary provider JSON before any filesystem write.
  return {
    challenge: { format: request.format, session: canonical(request.session, 32),
      challenge: canonical(request.challenge, 32), expiresAtMs: request.expiresAtMs,
      signature: canonical(request.signature, 64) },
    proof: { format: proof.format, session: canonical(proof.session, 32),
      challenge: canonical(proof.challenge, 32), expiresAtMs: proof.expiresAtMs,
      iv: canonical(proof.iv, 12), ciphertext: canonical(proof.ciphertext, 32),
      tag: canonical(proof.tag, 16) },
    source: { worker: script, deployment: source.deployment, version: source.version,
      mainSha: sha, at: new Date().toISOString() },
  };
}

async function saveProof(request, proof, source, sha) {
  const safe = safeEvidence(request, proof, source, sha);
  const dir = join(homedir(), 'TheLogBook-SEC1C-' + Date.now());
  await mkdir(dir, { mode: 0o700 });
  const files = [
    ['challenge.json', safe.challenge], ['proof.json', safe.proof],
    ['source.json', safe.source],
  ];
  for (const [file, value] of files)
    await writeFile(join(dir, file), JSON.stringify(value, null, 2) + '\n',
      { flag: 'wx', mode: 0o600 });
  return dir;
}

async function run() {
  assertValid(allowed.includes(command), 'Use --preflight, --execute or --cleanup-only');
  if (command === '--cleanup-only') {
    assertValid(/^[a-f0-9]{32}$/.test(account ?? '') && !!token, 'Missing local credentials');
    await removeSecrets();
    process.stdout.write('SEC-1C: temporary secrets removed; restore normal API bundle only from verified current main.\n');
    return;
  }
  const sha = verifyLocalMain();
  await verifyMainReleaseGate(sha);
  const original = await preflight();
  if (command === '--preflight') {
    process.stdout.write('SEC-1C: provider preflight PASS. Current main ' + sha.slice(0, 8)
      + ', active API version ' + original.version + '. No changes made.\n');
    return;
  }
  const operator = await prepareLocalSec1cOperator();
  let child;
  let providerChanged = false;
  let complete = false;
  let saved;
  try {
    assertValid(verifyLocalMain() === sha, 'main moved before deploy');
    providerChanged = true;
    await wrangler(['deploy', '--config', 'cloudflare/api/wrangler.sec1c.jsonc']);
    assertBindings(await bindings());
    const port = await availablePort();
    child = await wrangler(['dev', '--config', 'cloudflare/sec1c-local-operator.jsonc',
      '--ip', '127.0.0.1', '--port', String(port)], { detached: true });
    await waitForLoopback(port, child);
    const expires = String(Date.now() + 8 * 60_000);
    await putSecret('CF05_SEC1C_OPERATOR_PUBLIC_KEY', operator.operatorPublicKey);
    await putSecret('CF05_SEC1C_OPERATOR_SESSION', operator.session);
    await putSecret('CF05_SEC1C_SESSION_EXPIRES_AT_MS', expires);
    await putSecret('CF05_SEC1C_ENABLED', 'one-off');
    assertBindings(await bindings(), true);
    const source = await activeVersion();
    const request = await operator.signChallenge();
    assertValid(request.expiresAtMs < Number(expires), 'Temporary session is too close to expiry');
    const response = await fetch(`http://127.0.0.1:${port}/__internal/sec1c/local-proof`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request), signal: AbortSignal.timeout(8_000),
    });
    assertValid(response.ok && response.headers.get('cache-control') === 'no-store',
      'Private binding proof request failed');
    const body = await response.text();
    assertValid(body.length < 1024, 'Proof response exceeded limit');
    const proof = JSON.parse(body);
    assertValid(proof.session === request.session
      && proof.challenge === request.challenge && proof.expiresAtMs === request.expiresAtMs,
    'Proof does not correspond to signed request');
    const after = await activeVersion();
    assert.deepEqual(after, source, 'API deployment changed during proof');
    saved = await saveProof(request, proof, source, sha);
    complete = true;
  } finally {
    child?.kill();
    if (providerChanged) {
      // Remove the enabling flag first; the Worker also enforces a hard TTL.
      await removeSecrets();
      if (verifyLocalMain() === sha) {
        await wrangler(['deploy', '--config', 'cloudflare/api/wrangler.isolated.jsonc']);
        await preflight();
      } else {
        process.stderr.write('SEC-1C: main changed; secrets removed, restore normal Worker via release workflow.\n');
      }
    }
  }
  assertValid(complete, 'No successful proof');
  process.stdout.write('SEC-1C: private sample acquired and temporary secrets removed.\n'
    + 'Transfer ONLY the challenge.json and proof.json files to the custodian offline.\n'
    + 'Local evidence directory: ' + saved + '\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
run().catch(() => {
  process.stderr.write('SEC-1C: STOP — verification or cleanup incomplete. '
    + 'Check provider bindings; execute --cleanup-only if needed. No KEK was read.\n');
  process.exitCode = 1;
});
}
