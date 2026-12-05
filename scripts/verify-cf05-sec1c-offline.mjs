// Run only on a custodian-controlled, offline machine. Never pass the KEK as
// argv, environment variable or an uploaded file. Only PASS/FAIL is printed.
import { readFileSync } from 'node:fs';
import { verifySec1cProof } from '../cloudflare/api/sec1c-kek-proof.mjs';

function hiddenKeyPrompt() {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
      reject(new Error('interactive terminal required'));
      return;
    }
    const bytes = [];
    const cleanup = () => {
      process.stdin.off('data', onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stderr.write('\n');
    };
    const fail = () => { cleanup(); bytes.fill(0); reject(new Error('input cancelled')); };
    function onData(chunk) {
      for (const byte of chunk) {
        if (byte === 3 || byte === 4 || byte === 27) return fail();
        if (byte === 13 || byte === 10) {
          cleanup();
          const text = Buffer.from(bytes).toString('ascii');
          bytes.fill(0);
          resolve(text);
          return;
        }
        if (byte === 8 || byte === 127) { bytes.pop(); continue; }
        if (byte < 33 || byte > 126 || bytes.length >= 128) return fail();
        bytes.push(byte);
      }
    }
    process.stderr.write('Incolla la copia KEK (input nascosto): ');
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', onData);
  });
}

if (process.argv.length !== 4) {
  process.stderr.write('Uso: node scripts/verify-cf05-sec1c-offline.mjs <challenge.json> <proof.json>\n');
  process.exitCode = 2;
} else {
  let secret;
  try {
    const challenge = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    const proof = JSON.parse(readFileSync(process.argv[3], 'utf8'));
    secret = await hiddenKeyPrompt();
    const valid = await verifySec1cProof(challenge, proof, secret);
    process.stdout.write(valid ? 'PASS: copia corrispondente al campione\n' : 'FAIL: prova non valida\n');
    if (!valid) process.exitCode = 1;
  } catch {
    process.stdout.write('FAIL: verifica non eseguita\n');
    process.exitCode = 1;
  } finally { secret = undefined; }
}
