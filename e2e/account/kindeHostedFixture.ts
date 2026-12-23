import type { Browser, BrowserContext, Page } from '@playwright/test';
import { createServer, type OutgoingHttpHeaders } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createConnection, type Socket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import api from '../../cloudflare/api/worker.mjs';
import retiredApi from '../../tests/cloudflare/retired-document-api-fixture.mjs';
import healthErasureWorker from '../../cloudflare/jobs/health-erasure-worker.mjs';
import { runOneKindeAccountErasureStep } from '../../cloudflare/jobs/kinde-account-erasure-runner.mjs';
import { createKindeErasureKeyring } from '../../cloudflare/jobs/kinde-erasure-keyring.mjs';
import { createPublicAuthProxy } from '../../cloudflare/auth-proxy.mjs';
import { routePublicFitnessFirstPartyApi } from '../../cloudflare/first-party-api-candidate.mjs';
import { RETIRED_ACCOUNT_SYNC_ROUTES } from '../../cloudflare/public-d1-route-list.mjs';
import {
    CALLBACK, ISSUER, ORIGIN, START, fixture as createKindeHttpFixture,
} from '../../tests/cloudflare/kinde-http-worker-fixture.mjs';
import { assertLoopbackE2eUrl } from '../../scripts/e2e-environment.mjs';
import { invitedDevice } from '../invited-device';
import { buildClient, proxyPwaAsset, startHttpsFixture } from './kindeReplicaFixture';

const entry = '/kinde-account-app.mjs';
const stylesheet = '/kinde-account-app.css';
const registerPath = '/api/auth/kinde/register';
type OAuthStatus = { route: 'start' | 'register' | 'callback'; status: number };

async function startCanonicalOriginsProxy(app: string, issuer: string, fixtureIssuer: string) {
    // Preserve canonical browser origins and real HTTP redirects without ever
    // opening a connection to either virtual host or any other destination.
    const ports = new Map([
        [new URL(ORIGIN).hostname + ':443', Number(new URL(app).port)],
        [new URL(fixtureIssuer).hostname + ':443', Number(new URL(issuer).port)],
    ]);
    const connections = new Set<Socket>();
    const proxy = createServer((_request, response) => { response.writeHead(403).end(); });
    proxy.on('connection', socket => {
        connections.add(socket);
        socket.on('close', () => connections.delete(socket));
    });
    proxy.on('connect', (request, browserSocket, head) => {
        const port = ports.get(request.url ?? '');
        if (!port) {
            browserSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            return;
        }
        const loopback = createConnection({ host: '127.0.0.1', port }, () => {
            browserSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (head.length) loopback.write(head);
            browserSocket.pipe(loopback).pipe(browserSocket);
        });
        browserSocket.on('error', () => loopback.destroy());
        browserSocket.on('close', () => loopback.destroy());
        loopback.on('error', () => browserSocket.destroy());
        loopback.on('close', () => browserSocket.destroy());
    });
    await new Promise<void>((resolve, reject) => {
        proxy.once('error', reject);
        proxy.listen(0, '127.0.0.1', resolve);
    });
    const address = proxy.address();
    if (!address || typeof address === 'string') throw new Error('Missing local app and issuer proxy');
    return {
        origin: 'http://127.0.0.1:' + address.port,
        close: () => new Promise<void>((resolve, reject) => {
            for (const socket of connections) socket.destroy();
            proxy.close(error => { if (error) reject(error); else resolve(); });
        }),
    };
}

// The browser navigates through the real first-party gateway and Worker.
// Only TLS loopback is forwarded to an actual network server.
export async function withKindeHostedPwa<T>(
    browser: Browser,
    run: (devices: {
        first: Page; second: Page; sessions: () => number;
        tokenExchanges: () => number; receipts: () => number; oauthStatuses: readonly OAuthStatus[];
        setSubject: (subject: string) => void;
        additionalDevice: () => Promise<Page>;
        activeReplicaCount: () => number;
        onlineActivationReceipts: () => number;
        switchPwaBuild: () => void;
        loseOnlineCommitReply: () => void;
        restoreOnlineReceiptReadback: () => void;
        onlineCommitRequests: readonly string[];
        activityMarkers: () => number;
        finishHealthErasure: () => Promise<void>;
        finishAccountErasure: () => Promise<void>;
        holdNextForegroundAccess: () => { observed: () => boolean; release: () => void };
        holdNextLogoutReply: () => { observed: () => boolean; release: () => void };
    }) => Promise<T>,
    { guestTransfer = false, authGateBudget, onlineAccount = false, accountDeletion = false, pwaBuilds }: {
        guestTransfer?: boolean; authGateBudget?: number; onlineAccount?: boolean; accountDeletion?: boolean;
        pwaBuilds?: { previous: string; next: string };
    } = {},
): Promise<T> {
    if (pwaBuilds && (!onlineAccount || guestTransfer)) throw new Error('Real P4 upgrade fixture requires the ordinary account origin');
    const client = pwaBuilds ? null : await buildClient(onlineAccount ? 'online-account-app' : 'account-app');
    let pwaPreview = pwaBuilds ? assertLoopbackE2eUrl(pwaBuilds.previous) : null;
    const nextPwaPreview = pwaBuilds ? assertLoopbackE2eUrl(pwaBuilds.next) : null;
    let loseCommitReply = false;
    let blockReceipt = false;
    const onlineCommitRequests: string[] = [];
    // These are the same first-paint assets loaded by index.html in production.
    // The isolated app bundle alone does not include them.
    const appearanceAssets = new Map(await Promise.all([
        ['/appearance.css', 'text/css; charset=utf-8'],
        ['/appearance.js', 'text/javascript; charset=utf-8'],
        ['/loading-wait.svg', 'image/svg+xml'],
    ].map(async ([path, contentType]) => [path, {
        contentType, content: await readFile(new URL('../../public' + path, import.meta.url)),
    }] as const)));
    const fixtureIssuer = accountDeletion ? 'https://thelogbook.kinde.com' : ISSUER;
    const canonicalOrigins = guestTransfer || accountDeletion;
    const provider = await createKindeHttpFixture({ publicFitness: true, authGateBudget, issuer: fixtureIssuer });
    if (accountDeletion) Object.assign(provider.env, { CF06_MANUAL_DELETION_ENABLED: 'enabled' });
    const frontend = createPublicAuthProxy({ fitnessEnabled: true });
    const apiEnv = {
        API_ORIGIN: ORIGIN, DB: provider.env.DB, RECOVERY_DB: provider.env.RECOVERY_DB,
        AUTH_GATE: provider.env.AUTH_GATE, CLOUD_ACCOUNT_KEK_V1: provider.env.CLOUD_ACCOUNT_KEK_V1,
        CONSENT_PRIVACY_VERSION: provider.env.CONSENT_PRIVACY_VERSION,
        CONSENT_TERMS_VERSION: provider.env.CONSENT_TERMS_VERSION,
        CF07_PUBLIC_FITNESS_ACCESS: 'enabled',
        CF06_FOREGROUND_ACTIVITY_ENABLED: 'enabled',
    };
    const contexts: BrowserContext[] = [];
    const oauthStatuses: OAuthStatus[] = [];
    let foregroundAccess: { entered: boolean; wait: Promise<void>; release: () => void } | undefined;
    let logoutReply: typeof foregroundAccess;
    type TlsFixture = Awaited<ReturnType<typeof startHttpsFixture>>;
    let server: TlsFixture | undefined;
    let issuerServer: TlsFixture | undefined;
    let proxy: Awaited<ReturnType<typeof startCanonicalOriginsProxy>> | undefined;
    try {
        // Use an actual second TLS origin for the hosted redirect. A synthetic
        // origin fulfilled by Playwright does not exercise browser navigation.
        const issuerListening = issuerServer = await startHttpsFixture(async (incoming, outgoing) => {
            const url = new URL(incoming.url ?? '/', fixtureIssuer);
            if (incoming.method !== 'GET' || url.pathname !== '/oauth2/auth' || url.origin !== fixtureIssuer || !server) {
                outgoing.writeHead(404).end();
                return;
            }
            if (accountDeletion && url.searchParams.get('prompt') === 'login') {
                // A provider with whole-second auth_time cannot attest an
                // interaction until a full second starts after the attempt.
                await delay(1_000 - (Date.now() % 1_000) + 10);
            }
            const location = provider.authorizeBrowser(url, canonicalOrigins ? ORIGIN : server.origin);
            outgoing.writeHead(303, { Location: location, 'Cache-Control': 'no-store' }).end();
        });
        const browserIssuer = new URL(issuerListening.origin);
        // Same loopback address, different site for the browser's cookie policy.
        browserIssuer.hostname = 'localhost';
        const listening = server = await startHttpsFixture(async (incoming, outgoing) => {
            const origin = server!.origin;
            const url = new URL(incoming.url ?? '/', origin);
            if (url.origin !== origin) { outgoing.writeHead(400).end(); return; }
            if (incoming.method === 'GET') {
                // Authentication and private API requests must never receive a
                // Vite fallback or be forwarded to the static asset preview.
                if (pwaPreview && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/v1/')) {
                    await proxyPwaAsset(pwaPreview, incoming, outgoing, url.pathname + url.search);
                    return;
                }
                const appearance = appearanceAssets.get(url.pathname);
                if (appearance) {
                    outgoing.writeHead(200, { 'Content-Type': appearance.contentType }).end(appearance.content);
                    return;
                }
                if (url.pathname === '/') {
                    outgoing.writeHead(200, {
                        'Content-Type': 'text/html; charset=utf-8',
                        'Referrer-Policy': 'same-origin',
                    }).end(`<!doctype html><html lang="it"><meta name="viewport" content="width=device-width, initial-scale=1"><title>TheLogBook</title><script src="/appearance.js"></script><link rel="stylesheet" href="/appearance.css"><link rel="stylesheet" href="${stylesheet}"><div id="root"></div><script type="module" src="${entry}"></script></html>`);
                    return;
                }
                if (url.pathname === entry && client) {
                    outgoing.writeHead(200, { 'Content-Type': 'text/javascript' }).end(client.code);
                    return;
                }
                if (url.pathname === stylesheet && client) {
                    outgoing.writeHead(200, { 'Content-Type': 'text/css' }).end(client.css);
                    return;
                }
            }

            // Delay transport in the local fixture, not authorization or
            // Playwright routing: the real Worker still evaluates the request.
            if (url.pathname === '/v1/consent/status' && foregroundAccess && !foregroundAccess.entered) {
                const probe = foregroundAccess;
                probe.entered = true;
                await probe.wait;
            }

            const headers = new Headers();
            for (const [name, value] of Object.entries(incoming.headers)) {
                if (typeof value === 'string') headers.set(name, value);
            }
            if (headers.get('origin') === origin) headers.set('origin', ORIGIN);
            let body = '';
            incoming.setEncoding('utf8');
            for await (const chunk of incoming) body += chunk;
            const commit = url.pathname === '/v1/sync/online/commit';
            if (commit) {
                const batch = JSON.parse(body);
                if (typeof batch.batchId !== 'string') throw new Error('Missing P4 batch identity');
                onlineCommitRequests.push(batch.batchId);
            }
            if (url.pathname === '/v1/sync/online/receipt' && blockReceipt) {
                outgoing.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end('{"error":"unavailable"}');
                return;
            }
            const request = new Request(ORIGIN + url.pathname + url.search, {
                method: incoming.method, headers, body: body || null,
            });
            const bindings = {
                APP_ORIGIN: ORIGIN,
                SESSION_RATE_LIMITER: { limit: async () => ({ success: true }) },
                KINDE_HTTP: { fetch: (request: Request) => provider.handler(request, provider.env) },
                D1_API: { fetch: (request: Request) => api.fetch(request, apiEnv) },
            };
            const response = !onlineAccount && RETIRED_ACCOUNT_SYNC_ROUTES.includes(url.pathname)
                ? await routePublicFitnessFirstPartyApi(request, {
                    ...bindings, D1_API: { fetch: (input: Request) => retiredApi.fetch(input, apiEnv) },
                }, { enforcePublicSessionLimit: true })
                : await frontend.fetch(request, bindings);
            if (commit && loseCommitReply && response.status === 200) {
                // D1 really committed. Hide only the response and subsequent
                // receipt readback, not the authorization or write itself.
                loseCommitReply = false;
                blockReceipt = true;
                outgoing.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end('{"error":"unavailable"}');
                return;
            }
            // Hold the real response after D1 revoked the old session, but
            // before the browser can apply its headers.
            if (url.pathname === '/api/auth/logout' && logoutReply && !logoutReply.entered) {
                const probe = logoutReply;
                probe.entered = true;
                await probe.wait;
            }
            const route = url.pathname === START ? 'start'
                : url.pathname === CALLBACK ? 'callback' : url.pathname === registerPath ? 'register' : null;
            if (route) oauthStatuses.push({ route, status: response.status });
            const outgoingHeaders: OutgoingHttpHeaders = Object.fromEntries(response.headers);
            const cookies = response.headers.getSetCookie();
            if (cookies.length > 0) outgoingHeaders['set-cookie'] = cookies;
            const location = response.headers.get('location');
            if (location && !canonicalOrigins) {
                const target = new URL(location, ORIGIN);
                if (target.origin === ORIGIN) {
                    outgoingHeaders.location = new URL(target.pathname + target.search, origin).href;
                } else if (target.origin === fixtureIssuer) {
                    outgoingHeaders.location = new URL(target.pathname + target.search, browserIssuer).href;
                }
            }
            outgoing.writeHead(response.status, outgoingHeaders).end(Buffer.from(await response.arrayBuffer()));
        });

        if (canonicalOrigins) proxy = await startCanonicalOriginsProxy(listening.origin, issuerListening.origin, fixtureIssuer);
        const createDevice = async () => {
            const context = await browser.newContext({
                storageState: invitedDevice(canonicalOrigins ? ORIGIN : listening.origin),
                serviceWorkers: pwaBuilds ? 'allow' : 'block', ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 },
                ...(proxy && { proxy: { server: proxy.origin } }),
            });
            contexts.push(context);
            if (canonicalOrigins) {
                context.setDefaultTimeout(12_000);
                context.setDefaultNavigationTimeout(12_000);
            }
            await context.route('**/*', route => {
                const request = route.request();
                const url = new URL(request.url());
                const isApp = url.origin === (canonicalOrigins ? ORIGIN : listening.origin);
                const isIssuer = url.origin === (canonicalOrigins ? fixtureIssuer : browserIssuer.origin)
                    && url.pathname === '/oauth2/auth' && request.isNavigationRequest();
                return isApp || isIssuer ? route.continue() : route.abort('blockedbyclient');
            });
            const page = await context.newPage();
            await page.goto(canonicalOrigins ? ORIGIN : listening.origin, {
                waitUntil: canonicalOrigins ? 'domcontentloaded' : 'load',
            });
            return page;
        };
        const first = await createDevice();
        const second = await createDevice();
        const countRows = (table: 'auth_sessions' | 'sync_receipts' | 'online_sync_receipts' | 'online_conversion_receipts' | 'kinde_account_activity') => {
            const count = provider.sqlite.prepare('SELECT COUNT(*) AS count FROM ' + table).get()?.count;
            if (typeof count !== 'number') throw new Error('D1 count unavailable for ' + table);
            return count;
        };
        const finishHealthErasure = async () => {
            const jobs = provider.sqlite.prepare('SELECT uid FROM health_erasure_jobs').all();
            if (jobs.length !== 1 || typeof jobs[0]?.uid !== 'string') {
                throw new Error('Expected exactly one synthetic health erasure job');
            }
            const expireLease = provider.sqlite.prepare(
                "UPDATE health_erasure_jobs SET lease_until_ms=? WHERE uid=? AND status='processing'",
            );
            const env = {
                ...provider.env, CF06_ERASURE_RUN_ENABLED: 'enabled',
                CF06_ERASURE_RUN_MODE: 'health', CF06_RECOVERY_GENERATION: '2',
            };
            for (let step = 0; step < 24; step++) {
                const result = await healthErasureWorker.scheduled({}, env);
                if (result.outcome === 'complete') return;
                if (result.outcome !== 'progress' && result.outcome !== 'awaiting-keys') {
                    throw new Error('Synthetic health erasure stopped with ' + result.outcome);
                }
                // Advance the lease only in this test's disposable application D1.
                expireLease.run(Date.now() - 1_000, jobs[0].uid);
            }
            throw new Error('Synthetic health erasure did not reach a terminal receipt');
        };
        return await run({
            first, second, tokenExchanges: provider.calls, oauthStatuses,
            additionalDevice: createDevice,
            switchPwaBuild: () => {
                if (!nextPwaPreview) throw new Error('No alternate P4 PWA build configured');
                pwaPreview = nextPwaPreview;
            },
            loseOnlineCommitReply: () => {
                if (!onlineAccount || loseCommitReply || blockReceipt) throw new Error('Cannot arm commit fault');
                loseCommitReply = true;
            },
            restoreOnlineReceiptReadback: () => { blockReceipt = false; },
            onlineCommitRequests,
            holdNextForegroundAccess: () => {
                if (foregroundAccess) throw new Error('A foreground access check is already held');
                let resume!: () => void;
                const wait = new Promise<void>(resolve => { resume = resolve; });
                const probe = {
                    entered: false, wait,
                    release: () => {
                        if (foregroundAccess === probe) foregroundAccess = undefined;
                        resume();
                    },
                };
                foregroundAccess = probe;
                return { observed: () => probe.entered, release: probe.release };
            },
            holdNextLogoutReply: () => {
                if (logoutReply) throw new Error('A logout reply is already held');
                let resume!: () => void;
                const wait = new Promise<void>(resolve => { resume = resolve; });
                const probe = { entered: false, wait, release: () => {
                    if (logoutReply === probe) logoutReply = undefined;
                    resume();
                } };
                logoutReply = probe;
                return { observed: () => probe.entered, release: probe.release };
            },
            activeReplicaCount: () => {
                const row = provider.sqlite.prepare("SELECT COUNT(*) AS count FROM sync_replicas WHERE status='active'").get();
                if (typeof row?.count !== 'number') throw new Error('D1 active replica count unavailable');
                return row.count;
            },
            sessions: () => countRows('auth_sessions'),
            receipts: () => countRows(onlineAccount ? 'online_sync_receipts' : 'sync_receipts'),
            onlineActivationReceipts: () => countRows('online_conversion_receipts'),
            activityMarkers: () => countRows('kinde_account_activity'),
            setSubject: provider.setSubject,
            finishHealthErasure,
            finishAccountErasure: async () => {
                if (!accountDeletion) throw new Error('Account erasure fixture is inactive');
                const codec = await createKindeErasureKeyring(fixtureIssuer, provider.env, false);
                const subject = 'kp_synthetic_user_20261114';
                let present = true;
                const dependencies = {
                    issuer: fixtureIssuer, codec, accessToken: 'synthetic.worker.token',
                    fetchImpl: (async (request: Request) => {
                        const url = new URL(request.url);
                        if (url.origin !== fixtureIssuer || !['GET', 'DELETE'].includes(request.method)
                            || provider.sqlite.prepare("SELECT COUNT(*) AS count FROM sync_documents").get()?.count !== 0
                            || provider.sqlite.prepare("SELECT COUNT(*) AS count FROM online_sync_receipts").get()?.count !== 0
                            || provider.sqlite.prepare("SELECT COUNT(*) AS count FROM cloud_account_keys").get()?.count !== 0
                            || countRows('auth_sessions') !== 0) throw new Error('Provider cleanup preceded application erasure');
                        if (request.method === 'DELETE') {
                            if (url.pathname !== '/api/v1/user' || url.searchParams.get('id') !== subject) {
                                throw new Error('Invalid synthetic deletion target');
                            }
                            present = false;
                            return Response.json({ code: 'OK', message: 'Synthetic account deletion' });
                        }
                        if (url.pathname !== '/api/v1/users' || url.searchParams.get('user_id') !== subject) {
                            throw new Error('Invalid synthetic lookup target');
                        }
                        return Response.json({ code: 'OK', message: 'Synthetic lookup', users: present ? [{ id: subject }] : [] });
                    }) as typeof fetch,
                };
                for (let step = 0; step < 48; step++) {
                    const { result } = await runOneKindeAccountErasureStep(provider.db, provider.env.RECOVERY_DB, null, dependencies, 2);
                    if (result.outcome === 'complete' || result.outcome === 'already-recorded') return;
                    if (result.outcome === 'health-pending') await finishHealthErasure();
                    else if (!['accepted', 'progress', 'provider-acknowledged'].includes(result.outcome)) {
                        throw new Error('Synthetic account erasure stopped with ' + result.outcome);
                    }
                }
                throw new Error('Synthetic account erasure did not reach a terminal receipt');
            },
        });
    } finally {
        foregroundAccess?.release();
        logoutReply?.release();
        try { await proxy?.close(); }
        finally {
            try { await Promise.all(contexts.map(context => context.close())); }
            finally {
                try { await Promise.all([server?.close(), issuerServer?.close()]); }
                finally { provider.close(); }
            }
        }
    }
}
