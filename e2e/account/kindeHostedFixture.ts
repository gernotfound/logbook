import type { Browser, BrowserContext, Page } from '@playwright/test';
import type { OutgoingHttpHeaders } from 'node:http';
import api from '../../cloudflare/api/worker.mjs';
import { routeCandidateFirstPartyApi } from '../../cloudflare/first-party-api-candidate.mjs';
import {
    CALLBACK, ISSUER, ORIGIN, START, fixture as createKindeHttpFixture,
} from '../../tests/cloudflare/kinde-http-worker-fixture.mjs';
import { buildClient, startHttpsFixture } from './kindeReplicaFixture';

const entry = '/kinde-account-app.mjs';
const stylesheet = '/kinde-account-app.css';
type OAuthStatus = { route: 'start' | 'callback'; status: number };

// The browser navigates through the real first-party gateway and Worker.
// Only TLS loopback is forwarded to an actual network server.
export async function withKindeHostedPwa<T>(
    browser: Browser,
    run: (devices: {
        first: Page; second: Page; sessions: () => number;
        tokenExchanges: () => number; receipts: () => number; oauthStatuses: readonly OAuthStatus[];
        setSubject: (subject: string) => void;
    }) => Promise<T>,
    { guestTransfer = false }: { guestTransfer?: boolean } = {},
): Promise<T> {
    const client = await buildClient('account-app');
    const provider = await createKindeHttpFixture();
    const contexts: BrowserContext[] = [];
    const oauthStatuses: OAuthStatus[] = [];
    type TlsFixture = Awaited<ReturnType<typeof startHttpsFixture>>;
    let server: TlsFixture | undefined;
    let issuerServer: TlsFixture | undefined;
    try {
        // Use an actual second TLS origin for the hosted redirect. A synthetic
        // origin fulfilled by Playwright does not exercise browser navigation.
        const issuerListening = issuerServer = await startHttpsFixture(async (incoming, outgoing) => {
            const url = new URL(incoming.url ?? '/', ISSUER);
            if (incoming.method !== 'GET' || url.pathname !== '/oauth2/auth' || url.origin !== ISSUER || !server) {
                outgoing.writeHead(404).end();
                return;
            }
            const location = provider.authorizeBrowser(url, guestTransfer ? ORIGIN : server.origin);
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
                if (url.pathname === '/') {
                    outgoing.writeHead(200, {
                        'Content-Type': 'text/html; charset=utf-8',
                        'Referrer-Policy': 'same-origin',
                    }).end(`<!doctype html><html lang="it"><meta name="viewport" content="width=device-width, initial-scale=1"><title>TheLogBook</title><link rel="stylesheet" href="${stylesheet}"><div id="root"></div><script type="module" src="${entry}"></script></html>`);
                    return;
                }
                if (url.pathname === entry) {
                    outgoing.writeHead(200, { 'Content-Type': 'text/javascript' }).end(client.code);
                    return;
                }
                if (url.pathname === stylesheet) {
                    outgoing.writeHead(200, { 'Content-Type': 'text/css' }).end(client.css);
                    return;
                }
            }

            const headers = new Headers();
            for (const [name, value] of Object.entries(incoming.headers)) {
                if (typeof value === 'string') headers.set(name, value);
            }
            if (headers.get('origin') === origin) headers.set('origin', ORIGIN);
            let body = '';
            incoming.setEncoding('utf8');
            for await (const chunk of incoming) body += chunk;
            const response = await routeCandidateFirstPartyApi(new Request(ORIGIN + url.pathname + url.search, {
                method: incoming.method, headers, body: body || null,
            }), {
                APP_ORIGIN: ORIGIN,
                KINDE_HTTP: { fetch: (request: Request) => provider.handler(request, provider.env) },
                D1_API: { fetch: (request: Request) => api.fetch(request, { ...provider.env, API_ORIGIN: ORIGIN }) },
            });
            if (url.pathname === START || url.pathname === CALLBACK) {
                oauthStatuses.push({ route: url.pathname === START ? 'start' : 'callback', status: response.status });
            }
            const outgoingHeaders: OutgoingHttpHeaders = Object.fromEntries(response.headers);
            const cookies = response.headers.getSetCookie();
            if (cookies.length > 0) outgoingHeaders['set-cookie'] = cookies;
            const location = response.headers.get('location');
            if (location && !guestTransfer) {
                const target = new URL(location, ORIGIN);
                if (target.origin === ORIGIN) {
                    outgoingHeaders.location = new URL(target.pathname + target.search, origin).href;
                } else if (target.origin === ISSUER) {
                    outgoingHeaders.location = new URL(target.pathname + target.search, browserIssuer).href;
                }
            }
            outgoing.writeHead(response.status, outgoingHeaders).end(Buffer.from(await response.arrayBuffer()));
        });

        const createDevice = async () => {
            const context = await browser.newContext({
                serviceWorkers: 'block', ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 },
            });
            contexts.push(context);
            await context.route('**/*', async route => {
                const request = route.request();
                const url = new URL(request.url());
                const isApp = url.origin === (guestTransfer ? ORIGIN : listening.origin);
                const isIssuer = url.origin === (guestTransfer ? ISSUER : browserIssuer.origin)
                    && url.pathname === '/oauth2/auth' && request.isNavigationRequest();
                if (!isApp && !isIssuer) return route.abort('blockedbyclient');
                if (!guestTransfer) return route.continue();
                // The guest client checks portless app and issuer origins, including
                // the callback URL in the worker's JSON. The virtual hosts are never
                // contacted: keep browser origins and forward only to loopback TLS.
                const target = new URL(url.pathname + url.search, isApp ? listening.origin : issuerListening.origin);
                const response = await route.fetch({
                    url: target.href, headers: await request.allHeaders(), maxRedirects: 0,
                });
                return route.fulfill({ response });
            });
            const page = await context.newPage();
            await page.goto(guestTransfer ? ORIGIN : listening.origin);
            return page;
        };
        const first = await createDevice();
        const second = await createDevice();
        const countRows = (table: 'auth_sessions' | 'sync_receipts') => {
            const count = provider.sqlite.prepare('SELECT COUNT(*) AS count FROM ' + table).get()?.count;
            if (typeof count !== 'number') throw new Error('D1 count unavailable for ' + table);
            return count;
        };
        return await run({
            first, second, tokenExchanges: provider.calls, oauthStatuses,
            sessions: () => countRows('auth_sessions'),
            receipts: () => countRows('sync_receipts'),
            setSubject: provider.setSubject,
        });
    } finally {
        try { await Promise.all(contexts.map(context => context.close())); }
        finally {
            try { await Promise.all([server?.close(), issuerServer?.close()]); }
            finally { provider.close(); }
        }
    }
}
