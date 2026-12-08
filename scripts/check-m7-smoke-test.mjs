import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { validateErasureCandidate } from './check-cloudflare-erasure-candidate.mjs';
import { validateIsolatedWorkers } from './check-cloudflare-api-isolation.mjs';
import erasureWorker from '../cloudflare/jobs/health-erasure-worker.mjs';
import { routeCandidateFirstPartyApi } from '../cloudflare/first-party-api-candidate.mjs';

export function validateRetiredVercelConfig(vercel, files) {
  const failures = [];
  if (vercel?.git?.deploymentEnabled !== false) failures.push('Vercel Git must remain disabled');
  if ((vercel?.crons ?? []).length !== 0) failures.push('Vercel cron must remain absent');
  if (Object.hasOwn(vercel ?? {}, 'ignoreCommand')) failures.push('Vercel selective Git deployment hook must remain retired');
  if (Object.keys(vercel?.functions ?? {}).length !== 0 || files.some(name => /\.[cm]?[jt]sx?$/.test(name))) {
    failures.push('Vercel API Function must remain absent');
  }
  if (vercel?.outputDirectory !== 'vercel-backend-static'
    || vercel?.buildCommand !== 'node scripts/prepare-vercel-backend-static.mjs') {
    failures.push('paused Vercel backend must not publish the PWA');
  }
  return failures;
}

export async function smokeRetiredVercelAndCloudflareCandidate() {
  const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));
  const apiFiles = existsSync('api') ? readdirSync('api') : [];
  const failures = validateRetiredVercelConfig(vercel, apiFiles);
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
  await smokeRetiredVercelAndCloudflareCandidate();
  console.log('M7 smoke: no deployable Vercel backend, Cloudflare erasure candidate private and paused, legacy HTTP denied.');
}
