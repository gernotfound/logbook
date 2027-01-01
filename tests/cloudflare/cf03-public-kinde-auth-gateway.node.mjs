import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { privilegedStaticDeploymentUsesSupportedNode } from '../../scripts/check-cloudflare-config.mjs';
import frontend from '../../cloudflare/auth-proxy.mjs';
import { PUBLIC_D1_ROUTES, RETIRED_ACCOUNT_SYNC_ROUTES } from '../../cloudflare/public-d1-route-list.mjs';

const ORIGIN = 'https://thelogbook.me';
const paths = [
  '/api/auth/kinde/start', '/api/auth/kinde/register', '/api/auth/kinde/callback',
    '/api/auth/kinde/transfer/status',
  '/api/auth/kinde/deletion/start', '/api/auth/kinde/deletion/callback',
  '/api/auth/kinde/deletion/status',
  '/api/auth/kinde/deletion/event',
  '/api/auth/session', '/api/auth/logout',
];

function harness(reply = async () => new Response(null, {
  status: 303, headers: {
    Location: 'https://thelogbook.kinde.com/oauth2/auth',
    'Cache-Control': 'no-store',
    'Set-Cookie': '__Host-logbook_oauth=synthetic; Secure; HttpOnly; SameSite=Lax',
  },
})) {
  const requests = [];
  const env = {
    APP_ORIGIN: ORIGIN,
    SESSION_RATE_LIMITER: { limit: async () => ({ success: true }) },
    KINDE_HTTP: {
      fetch: async request => {
        requests.push(request);
        return reply(request);
      },
    },
  };
  return { env, requests };
}
function post(path, headers = {}) {
  return new Request(ORIGIN + path, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', ...headers },
  });
}
function get(path, headers = {}) {
  return new Request(ORIGIN + path, { headers });
}

void test('frontend mounts only enumerated Kinde and private D1 routes, never a wildcard', () => {
  const config = JSON.parse(readFileSync(
    new URL('../../cloudflare/wrangler.jsonc', import.meta.url), 'utf8',
  ));
  assert.deepEqual(config.assets.run_worker_first, [
    '/api/auth/invite', ...paths, ...PUBLIC_D1_ROUTES, ...RETIRED_ACCOUNT_SYNC_ROUTES,
  ]);
  assert.deepEqual(config.services, [{
    binding: 'KINDE_HTTP', service: 'thelogbook-cf03-kinde-http-isolated',
  }, {
    binding: 'D1_API', service: 'thelogbook-api-isolated',
  }]);
  assert.deepEqual(config.vars, { APP_ORIGIN: ORIGIN });
  assert.deepEqual(config.ratelimits, [{
    name: 'SESSION_RATE_LIMITER', namespace_id: '31005', simple: { limit: 180, period: 60 },
  }]);
  assert.equal('D1_TEST_OWNER_SHA256' in config.vars, false);
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.routes.length, 1);
  assert.equal(config.routes[0].pattern, 'thelogbook.me');
});

void test('OAuth start passes only first-party headers and preserves browser 303 and host-only cookie', async () => {
  const { env, requests } = harness();
  const request = post(paths[0], {
    Cookie: '__Host-logbook_oauth=synthetic',
    Authorization: 'Bearer should-not-forward',
    'x-original-route': '/v1/consent/withdraw',
    'cf-connecting-ip': '127.0.0.1',
  });
  const response = await frontend.fetch(request, env);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), 'https://thelogbook.kinde.com/oauth2/auth');
  assert.match(response.headers.get('set-cookie') ?? '', /__Host-logbook_oauth=/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, ORIGIN + paths[0]);
  assert.equal(requests[0].method, 'POST');
  for (const field of ['authorization', 'x-original-route', 'cf-connecting-ip']) {
    assert.equal(requests[0].headers.has(field), false);
  }
  assert.equal(requests[0].headers.get('origin'), ORIGIN);
  assert.equal(requests[0].redirect, 'manual');
});

void test('signup forwards the distinct fixed route without redirect parameters or bypassing CSRF', async () => {
  const { env, requests } = harness();
  const response = await frontend.fetch(post(paths[1], { Authorization: 'Bearer no' }), env);
  assert.equal(response.status, 303);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, ORIGIN + '/api/auth/kinde/register');
  assert.equal(requests[0].headers.has('authorization'), false);
  assert.equal((await frontend.fetch(get(paths[1]), env)).status, 405);
  assert.equal((await frontend.fetch(post(paths[1] + '?next=/'), env)).status, 400);
  assert.equal((await frontend.fetch(post(paths[1], { Origin: 'https://evil.invalid' }), env)).status, 403);
  assert.equal(requests.length, 1);
});

void test('OAuth callback accepts cross-site navigation while preserving state and original cookies', async () => {
  const { env, requests } = harness();
  const query = '?code=synthetic&scope=openid%20email%20profile&state=' + 'A'.repeat(43);
  const response = await frontend.fetch(get(paths[2] + query, {
    'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', Accept: 'text/html',
    Cookie: '__Host-logbook_oauth=synthetic',
  }), env);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), 'https://thelogbook.kinde.com/oauth2/auth');
  assert.match(response.headers.get('set-cookie') ?? '', /__Host-logbook_oauth=/);
  assert.equal(response.body, null);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, ORIGIN + paths[2] + query);
  assert.equal(requests[0].headers.get('cookie'), '__Host-logbook_oauth=synthetic');
  assert.equal(requests[0].headers.get('sec-fetch-site'), 'cross-site');
});

void test('all unrecognized session/health/API boundaries fail closed', async () => {
  const { env, requests } = harness(async () => new Response('denied', {
    status: 401, headers: { 'Cache-Control': 'no-store' },
  }));
  for (const bad of [
    '/v1/sync/unknown', '/v1/consent/unknown', '/v1/cloud-key/unknown',
    '/v1/auth/logout',
    '/api/auth/kinde/unapproved', '/api/auth/kinde/start/extra',
    '/api/auth/provider', '/api/session',
  ]) {
    assert.equal((await frontend.fetch(post(bad), env)).status, 404, bad);
  }
  assert.equal(requests.length, 0);
  const auth = await frontend.fetch(post('/api/auth/session'), env);
  assert.equal(auth.status, 401);
  assert.equal(auth.headers.get('cache-control'), 'no-store');
  assert.equal(requests.length, 1);
});

void test('public session gets a network budget without sending network attributes to Kinde', async () => {
  const { env, requests } = harness(async () => new Response(null, {
    status: 401, headers: { 'Cache-Control': 'no-store' },
  }));
  const keys = [];
  env.SESSION_RATE_LIMITER.limit = async ({ key }) => {
    keys.push(key);
    return { success: true };
  };
  const path = '/api/auth/session';
  const client = (ip, cf, headers = {}) => {
    const req = post(path, { 'cf-connecting-ip': ip, ...headers });
    if (cf) Object.defineProperty(req, 'cf', { value: { colo: 'SYN' } });
    return req;
  };
  for (const request of [
    client('2001:db8:101:1::10', true),
    client('2001:0db8:0101:0001:2::11', true),
    client('2001:db8:101:2::10', true),
    client('192.0.2.21', false),
    client('192.0.2.22', true, { 'cf-worker': 'fixture.invalid' }),
  ]) {
    assert.equal((await frontend.fetch(request, env)).status, 401);
  }
  assert.equal(keys.length, 5);
  assert.match(keys[0], /^[0-9a-f]{64}$/);
  assert.equal(keys[0], keys[1], 'same attribution prefix shares the budget');
  assert.notEqual(keys[0], keys[2], 'unrelated prefix has its own budget');
  assert.deepEqual(keys.slice(3), ['unattributed', 'unattributed']);
  for (const req of requests) {
    for (const name of ['cf-connecting-ip', 'cf-worker', 'x-logbook-oauth-bucket']) {
      assert.equal(req.headers.has(name), false);
    }
    assert.ok([...req.headers.values()].every(value => !keys.includes(value)));
  }
});

void test('public session rate denial and unavailable limiter stop before the private service', async () => {
  const { env, requests } = harness();
  const path = '/api/auth/session';
  const calls = [];
  const limited = { limit: async params => { calls.push(params); return { success: false }; } };
  const gated = { ...env, SESSION_RATE_LIMITER: limited };
  assert.equal((await frontend.fetch(get(path), gated)).status, 405);
  assert.equal((await frontend.fetch(post(path, { Origin: 'https://other.invalid' }), gated)).status, 403);
  assert.equal(calls.length, 0, 'invalid outer requests do not consume the session budget');
  const denied = await frontend.fetch(post(path), gated);
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('cache-control'), 'no-store');
  assert.equal(calls.length, 1);
  for (const limiter of [
    undefined,
    { limit: async () => ({}) },
    { limit: async () => { throw Error('unavailable'); } },
  ]) {
    const response = await frontend.fetch(post(path), { ...env, SESSION_RATE_LIMITER: limiter });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.equal(requests.length, 0);
  assert.equal((await frontend.fetch(post(paths[0]), gated)).status, 303);
  assert.equal(calls.length, 1, 'OAuth start uses its own private limit');
});

void test('guest OAuth witness requires a public network budget before private AuthGate', async () => {
  const { env, requests } = harness(async () => new Response(null, {
    status: 401, headers: { 'Cache-Control': 'no-store' },
  }));
  const path = '/api/auth/kinde/transfer/status';
  const id = 'a'.repeat(32);
  const headers = { 'x-logbook-guest-transfer-intent': id,
    Authorization: 'Bearer untrusted', 'x-original-route': '/v1/sync/commit' };
  let limitCalls = 0;
  env.SESSION_RATE_LIMITER.limit = async () => {
    limitCalls += 1;
    return { success: false };
  };
  assert.equal((await frontend.fetch(post(path, headers), env)).status, 429);
  assert.equal(requests.length, 0);
  assert.equal(limitCalls, 1);
  assert.equal((await frontend.fetch(get(path), env)).status, 405);
  assert.equal((await frontend.fetch(post(path, { ...headers, Origin: 'https://attacker.invalid' }), env)).status, 403);
  assert.equal(limitCalls, 1, 'rejected outer requests never consume the budget');
  assert.equal((await frontend.fetch(post(path, headers), {
    ...env, SESSION_RATE_LIMITER: undefined,
  })).status, 503);
  assert.equal(requests.length, 0);

  env.SESSION_RATE_LIMITER.limit = async () => {
    limitCalls += 1;
    return { success: true };
  };
  const authorized = await frontend.fetch(post(path, headers), env);
  assert.equal(authorized.status, 401, 'unauthenticated request is never promoted to success');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers.get('x-logbook-guest-transfer-intent'), id);
  for (const forbidden of ['authorization', 'x-original-route', 'cf-connecting-ip']) {
    assert.equal(requests[0].headers.has(forbidden), false);
  }
  assert.equal(limitCalls, 2);
});

void test('missing service, wrong site, denied origins and unsupported methods never create OAuth state', async () => {
  const { env, requests } = harness();
  assert.equal((await frontend.fetch(post(paths[0]), {
    APP_ORIGIN: ORIGIN,
  })).status, 503);
  assert.equal((await frontend.fetch(post(paths[0]), {
    ...env, APP_ORIGIN: 'https://attacker.invalid',
  })).status, 503);
  assert.equal((await frontend.fetch(post(paths[0], {
    Origin: 'https://attacker.invalid',
  }), env)).status, 403);
  assert.equal((await frontend.fetch(post(paths[0], {
    'Sec-Fetch-Site': 'cross-site',
  }), env)).status, 403);
  assert.equal((await frontend.fetch(get(paths[0]), env)).status, 405);
  assert.equal((await frontend.fetch(post(paths[0] + '?next=/'), env)).status, 400);
  assert.equal((await frontend.fetch(get(paths[2], { 'Sec-Fetch-Site': 'cross-site' }), env)).status, 303);
  assert.equal(requests.length, 1);
});

void test('backend error or missing no-store cannot be promoted to frontend success', async () => {
  const bad = harness(async () => new Response('danger', {
    status: 200, headers: { 'Cache-Control': 'public, max-age=60' },
  }));
  assert.equal((await frontend.fetch(post(paths[0]), bad.env)).status, 502);
  const unavailable = harness(async () => { throw Error('backend unavailable'); });
  assert.equal((await frontend.fetch(post(paths[0]), unavailable.env)).status, 503);
});

void test('frontend preserves only non-sensitive callback phase after a private verified-state failure', async () => {
  const { env } = harness(async () => Response.json({
    error: 'authentication-unavailable', phase: 'id-claims',
  }, { status: 503, headers: { 'Cache-Control': 'no-store' } }));
  const response = await frontend.fetch(get(paths[2] +
    '?code=synthetic-opaque-code&scope=openid%20email%20profile&state=' + 'A'.repeat(43), {
    Cookie: '__Host-logbook_oauth=synthetic-browser',
    'Sec-Fetch-Site': 'cross-site',
  }), env);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: 'authentication-unavailable', phase: 'id-claims',
  });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.has('set-cookie'), false);
});

void test('browser callback failures are standalone non-cacheable HTML and never replay OAuth', async () => {
  const { env, requests } = harness(async () => Response.json({
    error: 'authentication-unavailable', phase: 'token-timeout', secret: 'private-provider-message',
  }, { status: 503, headers: {
    'Cache-Control': 'no-store', 'X-Logbook-Auth-Failure-Phase': 'token-timeout',
  } }));
  const response = await frontend.fetch(get(paths[2] + '?code=private-code&state=private-state', {
    Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'Sec-Fetch-Mode': 'navigate',
  }), env);
  assert.equal(response.status, 503);
  assert.match(response.headers.get('content-type'), /^text\/html/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
  for (const header of ['set-cookie', 'location', 'content-disposition']) {
    assert.equal(response.headers.has(header), false);
  }
  const html = await response.text();
  assert.match(html, /Accesso non completato/);
  assert.match(html, /Codice da comunicare se chiedi assistenza: token-timeout/);
  assert.match(html, /href="\/"[^>]*>Torna a TheLogBook/);
  assert.doesNotMatch(html, /private-code|private-state|private-provider-message|<script|<form/);
  assert.equal(requests.length, 1);
});

void test('browser callback handles a binding failure and excludes invalid diagnostic values', async () => {
  const { env } = harness(async () => new Response(null, { status: 503, headers: {
    'Cache-Control': 'no-store', 'X-Logbook-Auth-Failure-Phase': '<script>private</script>',
  } }));
  const request = get(paths[2], { 'Sec-Fetch-Mode': 'navigate' });
  const invalidPhase = await frontend.fetch(request, env);
  assert.equal(invalidPhase.status, 503);
  assert.doesNotMatch(await invalidPhase.text(), /private|Codice da comunicare/);
  const missing = await frontend.fetch(request, { ...env, KINDE_HTTP: undefined });
  assert.equal(missing.status, 503);
  assert.match(await missing.text(), /Torna a TheLogBook/);
  const limited = await frontend.fetch(request, harness(async () => new Response(null, {
    status: 429, headers: { 'Cache-Control': 'no-store' },
  })).env);
  assert.equal(limited.status, 429);
  assert.match(await limited.text(), /Troppi tentativi/);
});

void test('a refused sign-in or registration form is a readable page, never raw JSON', async () => {
  for (const path of ['/api/auth/kinde/start', '/api/auth/kinde/start?tab=training', '/api/auth/kinde/register']) {
    for (const [status, text] of [[429, /Troppi tentativi/], [503, /Accesso non completato/]]) {
      const refused = () => harness(async () => Response.json({ error: 'authentication-unavailable' }, {
        status, headers: { 'Cache-Control': 'no-store' },
      })).env;
      const page = await frontend.fetch(post(path, { 'Sec-Fetch-Mode': 'navigate' }), refused());
      assert.equal(page.status, status);
      assert.match(page.headers.get('content-type'), /^text\/html/);
      const html = await page.text();
      assert.match(html, text);
      assert.doesNotMatch(html, /authentication-unavailable|<script|<form/);
      // The guest transfer calls the same route with a fetch and reads JSON.
      const machine = await frontend.fetch(post(path, { Accept: 'application/json', 'Sec-Fetch-Mode': 'same-origin' }), refused());
      assert.equal((await machine.json()).error, 'authentication-unavailable');
    }
  }
  // Reopening the address left by a refused form is a GET of a POST route.
  const reopened = await frontend.fetch(get('/api/auth/kinde/start', { 'Sec-Fetch-Mode': 'navigate' }), harness(async () => assert.fail()).env);
  assert.equal(reopened.status, 405);
  assert.match(await reopened.text(), /Torna a TheLogBook/);
});

void test('a failed deletion return is a readable page that never denies a recorded request', async () => {
  const failure = async () => Response.json({ error: 'account-deletion-unavailable', secret: 'private-detail' }, {
    status: 503, headers: { 'Cache-Control': 'no-store' },
  });
  const path = '/api/auth/kinde/deletion/callback?code=private-code&state=private-state';
  const page = await frontend.fetch(get(path, { 'Sec-Fetch-Mode': 'navigate' }), harness(failure).env);
  assert.equal(page.status, 503);
  assert.match(page.headers.get('content-type'), /^text\/html/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  for (const header of ['set-cookie', 'location']) assert.equal(page.headers.has(header), false);
  const html = await page.text();
  assert.match(html, /Eliminazione non confermata/);
  assert.match(html, /Non è certo che la richiesta/);
  assert.match(html, /href="\/"[^>]*>Torna a TheLogBook/);
  assert.doesNotMatch(html, /private-|account-deletion-unavailable|<script|<form/);
  const machine = await frontend.fetch(get(path, { Accept: 'application/json' }), harness(failure).env);
  assert.equal((await machine.json()).error, 'account-deletion-unavailable');
});

void test('OAuth publication is gated by complete private Worker readback before edge deployment', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/cloudflare-candidate.yml', import.meta.url),
    'utf8',
  );
  const gate = workflow.indexOf(
    'node scripts/check-cloudflare-release-recovery.mjs frontend',
  );
  const deploy = workflow.indexOf('run: tools/wrangler/node_modules/.bin/wrangler deploy --config cloudflare/wrangler.jsonc');
  assert.ok(gate > 0 && deploy > gate, 'Recovery and OAuth provider gate must precede public deploy');
  assert.match(workflow, /for path in \/api\/auth\/kinde\/start \/api\/auth\/session \/api\/auth\/logout; do/);
  assert.match(workflow, /expect_auth_status 405 "\$\{path\}"/);
  assert.match(workflow, /expect_auth_status 401 \/api\/auth\/session /);
  assert.match(workflow, /expect_auth_status 404 \/api\/auth\/kinde\/unapproved/);
  assert.ok(workflow.indexOf('node scripts/verify-cloudflare-fitness-ingress.mjs') > deploy,
    'the complete anonymous fitness denial matrix must run after the real public deploy');
});

void test('CSP permits only the Kinde hosted form redirect, never a wildcard destination', () => {
  const headers = readFileSync(new URL('../../cloudflare/_headers', import.meta.url), 'utf8');
  const csp = headers.split('\n').find(line => line.startsWith('  Content-Security-Policy:'));
  assert.ok(csp);
  assert.ok(csp.includes("form-action 'self' https://thelogbook.kinde.com;"));
  assert.ok(csp.includes("frame-ancestors 'none';"));
  assert.ok(csp.includes("base-uri 'self';"));
  assert.doesNotMatch(csp, /form-action [^;]*\*/);
  assert.doesNotMatch(csp, /hosting\.app|account|google|gstatic/i);
  assert.match(csp, /(?:^|; )script-src 'self' https:\/\/challenges\.cloudflare\.com;/);
  assert.match(csp, /(?:^|; )connect-src 'self';/);
  assert.match(csp, /(?:^|; )frame-src 'self' https:\/\/challenges\.cloudflare\.com;/);
});

void test('Static Assets deploy follows exact-SHA completed private Kinde release, not Documenti', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/cloudflare-candidate.yml', import.meta.url), 'utf8',
  );
  assert.match(workflow, /workflows:\n      - Cloudflare Kinde HTTP Worker \(private, main-only\)/);
  assert.doesNotMatch(workflow, /Account Documenti Production|account-documenti-production\.yml\/runs/);
  for (const proof of [
    "github.event.workflow_run.conclusion == 'success'",
    "github.event.workflow_run.event == 'workflow_run'",
    "github.event.workflow_run.head_branch == 'main'",
    'github.event.workflow_run.head_repository.full_name == github.repository',
    'node scripts/cloudflare-private-deploy-plan.mjs --verify-main-release',
    'git ls-remote --exit-code origin refs/heads/main',
  ]) assert.ok(workflow.includes(proof), proof);
  const gate = workflow.indexOf('node scripts/cloudflare-private-deploy-plan.mjs --verify-main-release');
  assert.equal((workflow.match(/node scripts\/cloudflare-private-deploy-plan\.mjs --verify-frontend-upstream/g) ?? []).length, 2);
  const deploy = workflow.indexOf('run: tools/wrangler/node_modules/.bin/wrangler deploy --config cloudflare/wrangler.jsonc');
  assert.ok(gate >= 0 && deploy > gate);
  assert.match(workflow, /workflow_dispatch:\n    inputs:\n      expected_sha:/);
});

void test('Cloudflare main release reuses bounded exact-SHA Main Gate and CodeQL attestation', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/cloudflare-candidate.yml', import.meta.url), 'utf8',
  );
  const planner = readFileSync(
    new URL('../../scripts/cloudflare-private-deploy-plan.mjs', import.meta.url), 'utf8',
  );
  assert.doesNotMatch(workflow, /verification\.yml\/runs\?event=push&head_sha=/);
  assert.equal((workflow.match(/node scripts\/cloudflare-private-deploy-plan\.mjs --verify-main-release/g) ?? []).length, 1);
  assert.ok(planner.includes("const verificationJobs = ['Main Release Gate', 'Security / CodeQL'];"));
  assert.ok(planner.includes('for (let attempt = 0; attempt < 15; attempt += 1)'));
  assert.ok(planner.includes('if (successfulJobs(jobs, verificationJobs)) return;'));
  const lease = workflow.indexOf('git ls-remote --exit-code origin refs/heads/main');
  const verification = workflow.indexOf('node scripts/cloudflare-private-deploy-plan.mjs --verify-main-release');
  const build = workflow.indexOf('node scripts/build-cloudflare-assets.mjs');
  assert.ok(lease >= 0 && verification > lease && build > verification);
});

void test('privileged Static Assets deploy pins supported Node before Wrangler, not only before smoke', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/cloudflare-candidate.yml', import.meta.url), 'utf8',
  );
  assert.equal(privilegedStaticDeploymentUsesSupportedNode(workflow), true);
  const oldSetup = `      - name: Setup Node.js for privileged deploy and smoke
        uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: '24'
          package-manager-cache: false
`;
  assert.ok(workflow.includes(oldSetup));
  const tooLate = workflow.replace(oldSetup, '').replace(
    '      - name: Non-destructive smoke of thelogbook.me\n',
    oldSetup + '      - name: Non-destructive smoke of thelogbook.me\n',
  );
  assert.equal(privilegedStaticDeploymentUsesSupportedNode(tooLate), false,
    'a Node 24 setup only after the provider write must be rejected');
  const unsupported = workflow.replace(oldSetup,
    oldSetup.replace("node-version: '24'", "node-version: '22'"));
  assert.equal(privilegedStaticDeploymentUsesSupportedNode(unsupported), false);
  assert.equal(privilegedStaticDeploymentUsesSupportedNode(''), false);
});

void test('public gateway forwards only fixed PWA shortcuts on ordinary same-origin OAuth starts', async () => {
  const { env, requests } = harness();
  for (const [path, query] of [[paths[0], 'tab=training'], [paths[1], 'tab=nutrition'], [paths[0], 'account=other']]) {
    const target = path + '?' + query;
    assert.equal((await frontend.fetch(post(target), env)).status, 303);
    assert.equal(requests.at(-1).url, ORIGIN + target);
    assert.equal(requests.at(-1).body, null);
  }
  for (const path of [paths[0] + '?tab=home', paths[1] + '?account=other', paths[0] + '?tab=training&tab=nutrition',
    paths[1] + '?tab=https://evil.invalid', paths[4] + '?tab=training',
    paths[8] + '?tab=training', paths[9] + '?tab=nutrition']) {
    assert.equal((await frontend.fetch(post(path), env)).status, 400, path);
  }
  assert.equal((await frontend.fetch(post(paths[1] + '?tab=training', {
    'x-logbook-guest-transfer-intent': 'a'.repeat(32),
  }), env)).status, 400);
  assert.equal((await frontend.fetch(post(paths[0] + '?tab=training', {
    Origin: 'https://evil.invalid',
  }), env)).status, 403);
  assert.equal(requests.length, 3);
});
