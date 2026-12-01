import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// curl --dump-header may contain multiple HTTP header blocks (proxy CONNECT,
// redirect, 1xx). Only the last HTTP response controls the browser cache.
export function hasNoStoreInFinalResponse(headersText) {
  if (typeof headersText !== 'string') return false;
  const blocks = headersText.split(/\r?\n\r?\n/);
  const httpResponses = blocks.filter(block =>
    /^HTTP\/\S+ [0-9]{3}(?:\s|$)/i.test(block.split(/\r?\n/, 1)[0]));
  const last = httpResponses.at(-1);
  if (!last) return false;
  return last.split(/\r?\n/).slice(1).some(line => {
    const cacheHeader = /^cache-control:[ \t]*(.*)$/i.exec(line);
    return cacheHeader?.[1].split(',').some(token => token.trim().toLowerCase() === 'no-store') ?? false;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) {
    console.error('Usage: node scripts/verify-cloudflare-cache-control.mjs HEADER_FILE');
    process.exitCode = 2;
  } else {
    try {
      if (!hasNoStoreInFinalResponse(readFileSync(process.argv[2], 'latin1'))) {
        console.error('Final Cloudflare response is missing Cache-Control: no-store');
        process.exitCode = 1;
      }
    } catch (error) {
      console.error('Cannot verify Cloudflare response Cache-Control:', error.message);
      process.exitCode = 1;
    }
  }
}
