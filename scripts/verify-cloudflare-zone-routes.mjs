import assert from 'node:assert/strict';

const FRONTEND_HOSTNAME = 'thelogbook.me';
const FRONTEND_WORKER = 'thelogbook-frontend';

export async function verifyNoZoneWorkerRoutes({ domains, bearer, request = fetch }) {
  // A Workers Route can publish a private service even when its workers.dev,
  // preview URLs and account-level custom domains are all disabled.
  const frontend = domains.filter(domain => domain?.hostname === FRONTEND_HOSTNAME
    && domain?.service === FRONTEND_WORKER);
  assert.equal(frontend.length, 1, 'canonical frontend custom domain missing or duplicated');
  const zone = frontend[0]?.zone_id;
  assert.match(zone ?? '', /^[a-f0-9]{32}$/, 'canonical frontend zone id unavailable');

  const response = await request('https://api.cloudflare.com/client/v4/zones/' + zone + '/workers/routes', {
    method: 'GET', headers: { Authorization: 'Bearer ' + bearer },
  });
  assert.ok(response.ok, 'Cloudflare Workers Routes readback HTTP ' + response.status);
  const body = await response.json();
  assert.ok(body?.success && Array.isArray(body.result), 'Cloudflare Workers Routes inventory unavailable');
  // This zone serves the frontend through its Custom Domain. No Workers Route
  // is approved, including one targeting the frontend or an unnamed script.
  assert.deepEqual(body.result, [], 'unapproved public Workers Route in canonical zone');
}
