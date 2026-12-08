import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { validateErasureCandidate } from './check-cloudflare-erasure-candidate.mjs';
import { validateIsolatedWorkers } from './check-cloudflare-api-isolation.mjs';
import erasureWorker from '../cloudflare/jobs/health-erasure-worker.mjs';
import { routeCandidateFirstPartyApi } from '../cloudflare/first-party-api-candidate.mjs';

export function validateRetiredProviderSource({
  hasConfig = false, hasBuildPreparer = false, hasGitSelector = false,
  hasLegacyRegression = false, apiFiles = [],
} = {}) {
  const failures = [];
  if (hasConfig) failures.push('Vercel configuration must remain absent');
  if (hasBuildPreparer) failures.push('Vercel backend build must remain absent');
  if (hasGitSelector) failures.push('Vercel Git selector must remain absent');
  if (hasLegacyRegression) failures.push('retired Vercel build regression must remain absent');
  if (apiFiles.some(name => /\.[cm]?[jt]sx?$/.test(name))) {
    failures.push('Vercel API Functions must remain absent');
  }
  return failures;
}

export async function smokeRetiredProviderAndCloudflareCandidate() {
  const failures = validateRetiredProviderSource({
    hasConfig: existsSync('vercel.json'),
    hasBuildPreparer: existsSync('scripts/prepare-vercel-backend-static.mjs'),
    hasGitSelector: existsSync('scripts/vercel-ignore-build.mjs'),
    hasLegacyRegression: existsSync('scripts/vercel-ignore-build-regressions.mjs'),
    apiFiles: existsSync('api') ? readdirSync('api') : [],
  });
  const api = JSON.parse(readFileSync('cloudflare/api/wrangler.isolated.jsonc', 'utf8'));
  const gate = JSON.parse(readFileSync('cloudflare/auth/wrangler.isolated.jsonc', 'utf8'));
  const erasure = JSON.parse(readFileSync('cloudflare/jobs/wrangler.isolated.jsonc', 'utf8'));
  failures.push(...validateIsolatedWorkers(api, gate));
  failures.push(...validateErasureCandidate(erasure, api));
  const paused = await erasureWorker.scheduled(null, {});
  if (paused?.outcome !== 'paused') failures.push('unscheduled erasure candidate must start paused');
  const response = await routeCandidateFirstPartyApi(
    new Request('https://thelogbook.me/api/account-deletion', { method: 'POST',
      headers: { origin: 'https://thelogbook.me' } }),
    { APP_ORIGIN: 'https://thelogbook.me' },
  );
  if (response.status !== 404) failures.push('legacy deletion route must not be forwarded to Cloudflare');
  if (failures.length) throw new Error(failures.join('; '));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await smokeRetiredProviderAndCloudflareCandidate();
  console.log('M7 smoke: no Vercel source, Cloudflare erasure candidate private and paused, legacy HTTP denied.');
}
