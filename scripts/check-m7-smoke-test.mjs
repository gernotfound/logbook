import { readFileSync } from 'node:fs';
import { inspectRetiredDeploymentSources } from './retired-deployment-boundary.mjs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { validateErasureCandidate } from './check-cloudflare-erasure-candidate.mjs';
import { validateIsolatedWorkers } from './check-cloudflare-api-isolation.mjs';
import erasureWorker from '../cloudflare/jobs/health-erasure-worker.mjs';
import { routeCandidateFirstPartyApi } from '../cloudflare/first-party-api-candidate.mjs';

export function validateMandatoryPwaLeaf(scripts) {
  const command = scripts?.['test:pwa:m7'];
  return typeof command === 'string' &&
    command.startsWith('node scripts/check-m7-pwa-contract.mjs && ')
    ? []
    : ['mandatory M7 CI leaf must invoke the full provider-neutral PWA checker'];
}

export async function smokeRetiredProviderAndCloudflareCandidate() {
  const failures = inspectRetiredDeploymentSources();
  const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
  failures.push(...validateMandatoryPwaLeaf(scripts));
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
  console.log('M7 smoke: retired backend sources absent, Cloudflare erasure candidate private and paused, legacy HTTP denied.');
}
