import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { open, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { captureRecoveryEvidence, compareRecoveryEvidence, inspectRecoveryEvidence,
  MAX_RECOVERY_EVIDENCE_BYTES, RECOVERY_EVIDENCE_FORMAT, requireExpectedRecoveryGeneration,
} from './cloudflare-recovery-evidence.mjs';

const MAGIC = Buffer.from(RECOVERY_EVIDENCE_FORMAT + '\n');
const HEADER_BYTES = MAGIC.length + 16 + 12;
const TAG_BYTES = 16;
const MAX_BYTES = MAX_RECOVERY_EVIDENCE_BYTES;

// Standard scrypt and AES-256-GCM; the version fixes KDF parameters and the
// header is authenticated. The passphrase must be independent of KEK and pin.
function requirePassphrase(passphrase) {
  assert.ok(typeof passphrase === 'string' && passphrase.length >= 20
    && Buffer.byteLength(passphrase) <= 1024, 'use a strong independent passphrase (20+ characters)');
}
function deriveKey(passphrase, salt) {
  requirePassphrase(passphrase);
  return scryptSync(passphrase, salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
}
export function encryptRecoveryEvidence(plaintext, passphrase) {
  assert.ok(Buffer.isBuffer(plaintext) && plaintext.length > 0 && plaintext.length <= MAX_BYTES);
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const header = Buffer.concat([MAGIC, salt, nonce]);
  const key = deriveKey(passphrase, salt);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(header);
    return Buffer.concat([header, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  } finally { key.fill(0); }
}
export function decryptRecoveryEvidence(archive, passphrase) {
  assert.ok(Buffer.isBuffer(archive) && archive.length > HEADER_BYTES + TAG_BYTES
    && archive.length <= HEADER_BYTES + TAG_BYTES + MAX_BYTES && archive.subarray(0, MAGIC.length).equals(MAGIC), 'invalid archive');
  const salt = archive.subarray(MAGIC.length, MAGIC.length + 16);
  const nonce = archive.subarray(MAGIC.length + 16, HEADER_BYTES);
  const key = deriveKey(passphrase, salt);
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(archive.subarray(0, HEADER_BYTES));
    cipher.setAuthTag(archive.subarray(-TAG_BYTES));
    return Buffer.concat([cipher.update(archive.subarray(HEADER_BYTES, -TAG_BYTES)), cipher.final()]);
  } finally { key.fill(0); }
}

async function outsideRepository(path) {
  const absolute = resolve(path);
  const parent = await realpath(dirname(absolute));
  const root = await realpath(fileURLToPath(new URL('../', import.meta.url)));
  const location = relative(root, parent);
  assert.ok(location === '..' || location.startsWith('..' + sep) || isAbsolute(location), 'archive must be outside repository');
  return resolve(parent, basename(absolute));
}
async function readArchive(path) {
  const info = await stat(path);
  assert.ok(info.isFile() && info.size <= MAX_BYTES + HEADER_BYTES + TAG_BYTES, 'invalid archive file');
  return readFile(path);
}
export async function readPreviousRecoveryEvidence(path, passphrase, generation, expectedSha256, expected) {
  assert.match(expectedSha256 ?? '', /^[a-f0-9]{64}$/, 'missing independent previous archive digest');
  const archive = await readArchive(path);
  assert.equal(createHash('sha256').update(archive).digest('hex'), expectedSha256, 'previous archive digest mismatch');
  const plaintext = decryptRecoveryEvidence(archive, passphrase);
  try {
    const evidence = JSON.parse(plaintext.toString('utf8'));
    inspectRecoveryEvidence(evidence, generation, expected);
    return evidence;
  } finally { plaintext.fill(0); }
}
export async function verifyRecoveryEvidenceFile(path, passphrase, generation, expected) {
  const archive = await readArchive(path);
  const plaintext = decryptRecoveryEvidence(archive, passphrase);
  try {
    const summary = inspectRecoveryEvidence(JSON.parse(plaintext.toString('utf8')), generation, expected);
    return { ...summary, sha256: createHash('sha256').update(archive).digest('hex') };
  } finally { plaintext.fill(0); }
}
export async function writeRecoveryEvidenceFile(path, passphrase, evidence, generation, expected) {
  inspectRecoveryEvidence(evidence, generation, expected);
  const plaintext = Buffer.from(JSON.stringify(evidence));
  try {
    const archive = encryptRecoveryEvidence(plaintext, passphrase);
    // Never replace an earlier independent witness, even if capture fails.
    const file = await open(path, 'wx', 0o600);
    try { await file.writeFile(archive); await file.sync(); } finally { await file.close(); }
    const persisted = await readArchive(path);
    assert.ok(persisted.equals(archive), 'archive changed during write');
    const decrypted = decryptRecoveryEvidence(persisted, passphrase);
    try { assert.ok(decrypted.equals(plaintext), 'archive readback mismatch'); } finally { decrypted.fill(0); }
    return { ...inspectRecoveryEvidence(evidence, generation, expected), sha256: createHash('sha256').update(persisted).digest('hex') };
  } finally { plaintext.fill(0); }
}

async function cli() {
  const [command, generation, path, ...rest] = process.argv.slice(2);
  assert.ok(['capture', 'verify'].includes(command) && path, 'invalid command');
  requireExpectedRecoveryGeneration(generation);
  const requiresPrevious = command === 'capture' && generation !== '1';
  assert.equal(rest.length, requiresPrevious ? 3 : 0,
    'capture after generation 1 requires previous generation, file and independently retained digest');
  assert.ok(process.stdin.isTTY && process.stderr.isTTY, 'use an interactive local terminal');
  const target = await outsideRepository(path);
  const muted = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const input = createInterface({ input: process.stdin, output: muted, terminal: true, historySize: 0 });
  const abort = new AbortController();
  input.on('SIGINT', () => abort.abort());
  input.on('close', () => abort.abort());
  async function ask(label) {
    process.stderr.write(label + ': ');
    try { return await input.question('', { signal: abort.signal }); }
    finally { process.stderr.write('\n'); }
  }
  try {
    const passphrase = await ask('Independent archive passphrase (hidden)');
    requirePassphrase(passphrase);
    if (command === 'verify') {
      console.log(JSON.stringify({ result: 'archive-integrity-only', ...await verifyRecoveryEvidenceFile(target, passphrase, generation) }));
      return;
    }
    assert.equal(await ask('Repeat archive passphrase (hidden)'), passphrase);
    let previous;
    if (requiresPrevious) {
      const [previousGeneration, previousPath, previousDigest] = rest;
      previous = await readPreviousRecoveryEvidence(await outsideRepository(previousPath), passphrase, previousGeneration, previousDigest);
    }
    const account = await ask('Cloudflare account ID');
    const token = await ask('Existing Cloudflare D1 Read token (hidden)');
    const evidence = await captureRecoveryEvidence({ account, token, generation });
    if (previous) compareRecoveryEvidence(previous, evidence, rest[0], generation);
    console.log(JSON.stringify({ result: 'capture-and-readback-only', ...await writeRecoveryEvidenceFile(target, passphrase, evidence, generation) }));
  } finally { input.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  cli().catch(() => {
    // Error objects can contain a response body or private record. Never print them.
    console.error('STOP: Recovery evidence capture/verification failed; no readiness claimed.');
    process.exitCode = 1;
  });
}
