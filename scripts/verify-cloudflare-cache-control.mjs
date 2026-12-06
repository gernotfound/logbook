import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// curl --dump-header may contain multiple HTTP header blocks (proxy CONNECT,
// redirect, 1xx). Only the last HTTP response controls the browser cache.
function finalCacheDirectives(headersText) {
  if (typeof headersText !== 'string') return [];
  const blocks = headersText.split(/\r?\n\r?\n/);
  const httpResponses = blocks.filter(block =>
    /^HTTP\/\S+ [0-9]{3}(?:\s|$)/i.test(block.split(/\r?\n/, 1)[0]));
  const last = httpResponses.at(-1);
  if (!last) return [];
  return last.split(/\r?\n/).slice(1).flatMap(line => {
    const cacheHeader = /^cache-control:[ \t]*(.*)$/i.exec(line);
    return cacheHeader?.[1].split(',').map(token => token.trim().toLowerCase()) ?? [];
  });
}

export function hasNoStoreInFinalResponse(headersText) {
  return finalCacheDirectives(headersText).includes('no-store');
}

export function hasImmutableCacheInFinalResponse(headersText) {
  const directives = finalCacheDirectives(headersText);
  return directives.includes('public') && directives.includes('immutable')
    && directives.filter(token => /^max-age\s*=/.test(token)).join(',') === 'max-age=31536000'
    && !directives.some(token => /^(?:no-store|no-cache|private)(?:\s*=|$)/.test(token));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const immutable = process.argv[3] === '--immutable';
  if (process.argv.length !== 3 && !(process.argv.length === 4 && immutable)) {
    console.error('Usage: node scripts/verify-cloudflare-cache-control.mjs HEADER_FILE [--immutable]');
    process.exitCode = 2;
  } else {
    try {
      const headers = readFileSync(process.argv[2], 'latin1');
      if (!(immutable ? hasImmutableCacheInFinalResponse(headers) : hasNoStoreInFinalResponse(headers))) {
        console.error(immutable ? 'Final Cloudflare response is missing public immutable one-year Cache-Control' :
          'Final Cloudflare response is missing Cache-Control: no-store');
        process.exitCode = 1;
      }
    } catch (error) {
      console.error('Cannot verify Cloudflare response Cache-Control:', error.message);
      process.exitCode = 1;
    }
  }
}
