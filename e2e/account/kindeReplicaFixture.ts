import { expect, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { legacyAccountTestBuild } from '../../scripts/e2e-legacy-account-build.mjs';
import api from '../../cloudflare/api/worker.mjs';
import kinde from '../../cloudflare/auth/kinde-http-worker.mjs';
import { issueVerifiedSession } from '../../cloudflare/auth/session-issuer.mjs';
import { routeCandidateFirstPartyApi } from '../../cloudflare/first-party-api-candidate.mjs';
import type { KindeCandidateFitnessRealm } from '../../src/lib/auth/kindeCandidateFitnessRealm';
import { assertLoopbackE2eUrl } from '../../scripts/e2e-environment.mjs';
import { ACCEPT, createCloudKeyHttpFixture, ORIGIN } from '../../tests/cloudflare/cloud-key-http-fixture.mjs';

const uid = 'k_' + 'T'.repeat(43);
const expected = { uid, fenceEpoch: 1, healthConsentRevision: 1 } as const;
const modulePath = '/kinde-replica-fixture.mjs';
const consentModulePath = '/kinde-consent-fixture.mjs';
const withdrawalModulePath = '/kinde-withdrawal-fixture.mjs';
const planningModulePath = '/kinde-planning-fixture.mjs';
const planningStylePath = '/kinde-planning-fixture.css';

declare global {
    interface Window { kindeReplicaFixture?: KindeCandidateFitnessRealm }
}

type ClientKind = 'fitness' | 'planning' | 'consent' | 'withdrawal' | 'account-app' | 'online-account-app';
type ClientBundle = { code: string; css: string };

// Bundles depend only on tracked source, not a test's cookies, D1, vault or
// browser context. Cache only compilation, never any per-test state.
const clientBundles = new Map<ClientKind, Promise<ClientBundle>>();
export function buildClient(kind: ClientKind): Promise<ClientBundle> {
    const cached = clientBundles.get(kind);
    if (cached) return cached;
    const pending = compileClient(kind).catch(error => {
        clientBundles.delete(kind);
        throw error;
    });
    clientBundles.set(kind, pending);
    return pending;
}

async function compileClient(kind: ClientKind): Promise<ClientBundle> {
    const entries: Record<ClientKind, URL> = {
        'account-app': new URL('./kindeAppBrowserEntry.tsx', import.meta.url),
        'online-account-app': new URL('./kindeAppBrowserEntry.tsx', import.meta.url),
        planning: new URL('./kindePlanningBrowserEntry.ts', import.meta.url),
        consent: new URL('../../src/lib/auth/kindeCandidateConsent.ts', import.meta.url),
        withdrawal: new URL('../../src/lib/auth/kindeCandidateWithdrawal.ts', import.meta.url),
        fitness: new URL('../../src/lib/auth/kindeCandidateFitnessRealm.ts', import.meta.url),
    };
    const legacy = kind === 'planning' || kind === 'account-app' ? legacyAccountTestBuild() : null;
    const output = await build({
        configFile: false, envDir: false, publicDir: false, logLevel: 'error',
        plugins: legacy ? [legacy.plugin] : [],
        define: {
            __APP_VERSION__: JSON.stringify('kinde-e2e-fixture'),
            // Shared production Settings renders release metadata even in an
            // isolated fixture build that intentionally skips vite.config.ts.
            __BUILD_HASH__: JSON.stringify('fixture'),
            __BUILD_SHA__: JSON.stringify('0'.repeat(40)),
            __BUILD_TIME__: JSON.stringify('2026-01-01T00:00:00.000Z'),
            'process.env.NODE_ENV': JSON.stringify('production'),
        },
        build: {
            write: false,
            lib: {
                entry: fileURLToPath(entries[kind]),
                formats: ['es'],
            },
            ...((kind === 'planning' || kind === 'account-app' || kind === 'online-account-app')
                ? { rolldownOptions: { output: { codeSplitting: false } } } : {}),
        },
    });
    legacy?.assertSelected();
    const builds = Array.isArray(output) ? output : [output];
    const files = builds.flatMap(item => 'output' in item ? item.output : []);
    const chunks = files.filter(file => file.type === 'chunk');
    const [file] = chunks;
    if (chunks.length !== 1 || !file) throw new Error('Expected one isolated Kinde browser bundle');
    const css = files
        .flatMap(file => file.type === 'asset' && file.fileName.endsWith('.css')
            ? [typeof file.source === 'string' ? file.source : Buffer.from(file.source).toString('utf8')]
            : [])
        .join('\n');
    return { code: file.code, css };
}

export async function loadKindeReplica(page: Page, { loseCommitAndReceiptReadback = false } = {}) {
    await page.evaluate(async ({ absoluteModule, principal, loseCommitAndReceiptReadback }) => {
        const { openKindeCandidateFitnessRealm } = await import(absoluteModule) as
            typeof import('../../src/lib/auth/kindeCandidateFitnessRealm');
        let dropReply = loseCommitAndReceiptReadback;
        let receiptUnavailable = false;
        const send: typeof fetch = async (input, init) => {
            if (receiptUnavailable && input === '/v1/sync/receipt') {
                throw new TypeError('D1 receipt readback temporarily unavailable');
            }
            const response = await fetch(input, init);
            if (dropReply && input === '/v1/sync/commit' && response.status === 200) {
                // The real Worker and SQL fixture have committed. The client
                // must preserve the batch if its follow-up receipt read also
                // fails; a lost 200 alone can be recovered immediately.
                dropReply = false;
                receiptUnavailable = true;
                throw new TypeError('Committed D1 response lost before client readback');
            }
            return response;
        };
        window.kindeReplicaFixture = await openKindeCandidateFitnessRealm({
            expected: principal, stillCurrent: () => true, send,
        });
    }, { absoluteModule: new URL(modulePath, page.url()).href, principal: expected, loseCommitAndReceiptReadback });
}

export async function acceptKindeReplicaInitialConsent(page: Page) {
    return page.evaluate(async ({ absoluteModule, owner }) => {
        const { acceptKindeCandidateInitialConsent } = await import(absoluteModule) as
            typeof import('../../src/lib/auth/kindeCandidateConsent');
        const result = await acceptKindeCandidateInitialConsent({
            expectedOwner: owner, stillCurrent: () => true,
            decision: { acceptedHealthData: true, acceptedTerms: true, confirmsOver18: true },
        });
        return { kind: result.kind, principal: result.principal };
    }, { absoluteModule: new URL(consentModulePath, page.url()).href, owner: { uid, fenceEpoch: 1 } });
}

export async function withdrawKindeReplicaHealthConsent(page: Page) {
    return page.evaluate(async ({ absoluteModule, principal }) => {
        const { withdrawKindeCandidateHealthConsent } = await import(absoluteModule) as
            typeof import('../../src/lib/auth/kindeCandidateWithdrawal');
        return withdrawKindeCandidateHealthConsent({
            confirmsErasure: true, expected: principal, stillCurrent: () => true,
        });
    }, { absoluteModule: new URL(withdrawalModulePath, page.url()).href, principal: expected });
}

export async function mountKindePlanning(page: Page) {
    await page.evaluate(async absoluteModule => {
        await import(absoluteModule);
    }, new URL(planningModulePath, page.url()).href);
}

type KindeAccountSection = 'home' | 'training' | 'nutrition' | 'data';

async function selectKindeAccountSection(page: Page, section: KindeAccountSection) {
    const labels: Record<KindeAccountSection, string> = {
        home: 'Home', training: 'Allenamento', nutrition: 'Nutrizione', data: 'Dati e statistiche',
    };
    await page.getByRole('navigation', { name: 'Navigazione principale' })
        .getByRole('button', { name: labels[section], exact: true }).click();
}

export async function selectKindeAccountSubTab(page: Page, section: Exclude<KindeAccountSection, 'home'>, label: string) {
    const names = { training: 'Allenamento', nutrition: 'Nutrizione', data: 'Dati' };
    await page.getByRole('tablist', { name: `Sotto-menu ${names[section]} account` })
        .getByRole('tab', { name: label, exact: true }).click();
}

export async function openKindeAccountArchive(page: Page, section: KindeAccountSection = 'training', subTab?: string) {
    const manualOpen = page.getByRole('button', { name: 'Apri archivio account' });
    const navigation = page.getByRole('navigation', { name: 'Navigazione principale' });
    // Opening after a transfer now includes the full verified archive bootstrap.
    // Previously two separate clicks each had Playwright's action deadline.
    // Keep a bounded journey-level wait rather than the 5 s assertion default.
    await expect(manualOpen.or(navigation)).toBeVisible({ timeout: 30_000 });
    if (await manualOpen.isVisible()) await manualOpen.click();
    await selectKindeAccountSection(page, section);
    if (section !== 'home' && subTab) await selectKindeAccountSubTab(page, section, subTab);
}

export async function closeKindeAccountArchive(page: Page) {
    await selectKindeAccountSection(page, 'home');
    await page.getByRole('button', { name: 'Apri impostazioni' }).click();
    await page.getByRole('button', { name: /Account e accesso/ }).click();
    await page.getByRole('button', { name: 'Chiudi archivio account' }).click();
}

export async function readKindeSealedArchive(page: Page, owner = 'user:k_' + 'T'.repeat(43)): Promise<unknown> {
    return page.evaluate(async key => {
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open('keyval-store');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        try {
            const transaction = database.transaction('keyval', 'readonly');
            return await new Promise<unknown>((resolve, reject) => {
                const request = transaction.objectStore('keyval').get(key);
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
        } finally { database.close(); }
    }, 'logbook:v2:' + owner);
}

export async function startHttpsFixture(serve: (request: IncomingMessage, response: ServerResponse) => Promise<void>) {
    const work = await mkdtemp(join(tmpdir(), 'kinde-replica-e2e-'));
    try {
        const keyFile = join(work, 'key.pem');
        const certFile = join(work, 'cert.pem');
        execFileSync('openssl', [
            'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
            '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost',
            '-keyout', keyFile, '-out', certFile,
        ], { stdio: 'ignore' });
        const [key, cert] = await Promise.all([readFile(keyFile), readFile(certFile)]);
        const server = createServer({ key, cert }, (request, response) => {
            void serve(request, response).catch(() => { response.writeHead(500).end(); });
        });
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', resolve);
        });
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Kinde fixture address unavailable');
        return {
            origin: `https://127.0.0.1:${address.port}`,
            close: () => new Promise<void>((resolve, reject) => {
                server.close(error => error ? reject(error) : resolve());
                server.closeAllConnections();
            }),
        };
    } finally { await rm(work, { recursive: true, force: true }); }
}

export async function proxyPwaAsset(preview: string | null, incoming: IncomingMessage, outgoing: ServerResponse, path: string) {
        if (!preview || incoming.method !== 'GET' || !path.startsWith('/') || path.startsWith('//')) {
            throw new Error('Untrusted PWA preview request');
        }
        const target = new URL(assertLoopbackE2eUrl(preview));
        await new Promise<void>((resolve, reject) => {
            const upstream = httpRequest(target, {
                method: 'GET', path, headers: {
                    host: target.host,
                    accept: typeof incoming.headers.accept === 'string' ? incoming.headers.accept : '*/*',
                },
            }, response => {
                outgoing.writeHead(response.statusCode ?? 502, {
                    ...response.headers,
                    'cache-control': 'no-store',
                });
                response.pipe(outgoing);
                response.once('end', resolve);
                response.once('error', reject);
            });
            upstream.once('error', reject);
            outgoing.once('close', () => upstream.destroy());
            upstream.end();
        });
}

export async function withKindeReplicaDevices<T>(
    browser: Browser,
    run: (devices: {
        first: Page; second: Page; receipts: () => number;
        firstCommitStatuses: number[]; allowFirstCommit: () => void;
        beforeFirstDocumentRead: (action: () => Promise<void>) => void;
        renewFirstSession: () => Promise<void>;
        renewSecondSession: () => Promise<void>;
        additionalDevice: () => Promise<Page>;
        replicaCount: () => number; mutationCount: () => number;
        switchPwaBuild: () => void;
        activateCurrentLegalVersions: () => void;
    }) => Promise<T>,
    { planningUi = false, foregroundActivity = false, initialConsent = true, loseCommitAndReceiptReadback = false,
        enableWithdrawal = false, pwaBuilds = null, previousLegalVersions }: {
        planningUi?: boolean; foregroundActivity?: boolean; initialConsent?: boolean;
        loseCommitAndReceiptReadback?: boolean; enableWithdrawal?: boolean;
        pwaBuilds?: { previous: string; next: string } | null;
        previousLegalVersions?: { privacyVersion: string; termsVersion: string };
    } = {},
): Promise<T> {
    const client = pwaBuilds ? null : await buildClient('fitness');
    const planningClient = planningUi ? await buildClient('planning') : null;
    const consentClient = initialConsent ? null : await buildClient('consent');
    const withdrawalClient = enableWithdrawal ? await buildClient('withdrawal') : null;
    const fixture = await createCloudKeyHttpFixture([uid]);
    if (foregroundActivity) Object.assign(fixture.gateEnv, {
        RECOVERY_DB: fixture.recoveryDb, CF08_IDENTITY_RECOVERY_FENCE: 'enabled', CF06_RECOVERY_GENERATION: '2',
    });
    // Only the test runner's local Vite previews are eligible as assets.
    let pwaPreview = pwaBuilds ? assertLoopbackE2eUrl(pwaBuilds.previous) : null;
    const nextPwaPreview = pwaBuilds ? assertLoopbackE2eUrl(pwaBuilds.next) : null;
    const contexts: Awaited<ReturnType<Browser['newContext']>>[] = [];
    let server: Awaited<ReturnType<typeof startHttpsFixture>> | undefined;
    let refuseFirstCommit = true;
    const firstCommitStatuses: number[] = [];
    const beforeFirstReads: Array<() => Promise<void>> = [];
    const receipts = () => {
        const count = fixture.count('sync_receipts', uid);
        if (typeof count !== 'number') throw new Error('Receipt count unavailable');
        return count;
    };
    const countRows = (table: 'sync_replicas' | 'sync_replica_mutations'): number => {
        const count = fixture.count(table, uid);
        if (typeof count !== 'number' || !Number.isSafeInteger(count)) {
            throw new Error('Replica register count unavailable');
        }
        return count;
    };

    try {
        // Only the pinned old-build scenario creates a proof under its own
        // versions. The proof stays immutable when Worker versions change.
        if (previousLegalVersions) {
            const bindings = { CONSENT_PRIVACY_VERSION: previousLegalVersions.privacyVersion,
                CONSENT_TERMS_VERSION: previousLegalVersions.termsVersion };
            Object.assign(fixture.env, bindings);
            Object.assign(fixture.gateEnv, bindings);
        }
        if (initialConsent && previousLegalVersions) {
            const accepted = await fixture.call(uid, '/v1/consent/initial', {
                body: { ...ACCEPT, acceptance: { ...ACCEPT.acceptance, ...previousLegalVersions } },
            });
            expect(accepted.response.status).toBe(200);
            expect(accepted.body.status).toBe('active');
        } else if (initialConsent) await fixture.consent(uid);
        // Protocol tests exercise independent local replicas using a shared valid
        // credential. Separate OAuth logins and their revocation are tested by
        // the hosted PWA fixture; the real authorization gate is never bypassed.
        let sharedCookies: string[] = (await issueVerifiedSession(fixture.db, uid)).setCookies;
        const sessions = new Map([['first', sharedCookies], ['second', sharedCookies]]);
        // Use Set-Cookie over actual loopback TLS so WebKit and Chromium apply
        // their own host-only Secure/HttpOnly rules. The synthetic sign-in is
        // invoked once per profile and never runs during archive recovery.
        const env = { ...fixture.env, APP_ORIGIN: ORIGIN,
            ...(foregroundActivity ? { CF06_FOREGROUND_ACTIVITY_ENABLED: 'enabled' } : {}),
        };
        const listening = server = await startHttpsFixture(async (incoming, outgoing) => {
            const origin = server!.origin;
            const url = new URL(incoming.url ?? '/', origin);
            if (url.origin !== origin) { outgoing.writeHead(400).end(); return; }
            if (incoming.method === 'GET') {
                const browserSession = url.pathname.startsWith('/session/')
                    ? sessions.get(url.pathname.slice('/session/'.length)) : undefined;
                if (browserSession) {
                    outgoing.writeHead(303, {
                        'Set-Cookie': browserSession,
                        Location: '/', 'Cache-Control': 'no-store',
                    }).end();
                } else if (url.pathname === '/') {
                    if (pwaBuilds) await proxyPwaAsset(pwaPreview, incoming, outgoing, url.pathname + url.search);
                    else {
                        const styles = planningClient?.css ? `<link rel="stylesheet" href="${planningStylePath}">` : '';
                        outgoing.writeHead(200, { 'Content-Type': 'text/html' })
                            .end(`<!doctype html><title>Kinde replica fixture</title>${styles}<body${foregroundActivity ? ' data-candidate-activity' : ''}>`);
                    }
                } else if (url.pathname === modulePath && client) {
                    outgoing.writeHead(200, { 'Content-Type': 'text/javascript' }).end(client.code);
                } else if (url.pathname === consentModulePath && consentClient !== null) {
                    outgoing.writeHead(200, { 'Content-Type': 'text/javascript' }).end(consentClient.code);
                } else if (url.pathname === withdrawalModulePath && withdrawalClient !== null) {
                    outgoing.writeHead(200, { 'Content-Type': 'text/javascript' }).end(withdrawalClient.code);
                } else if (url.pathname === planningModulePath && planningClient !== null) {
                    outgoing.writeHead(200, { 'Content-Type': 'text/javascript' }).end(planningClient.code);
                } else if (url.pathname === planningStylePath && planningClient?.css) {
                    outgoing.writeHead(200, { 'Content-Type': 'text/css' }).end(planningClient.css);
                } else if (pwaBuilds) await proxyPwaAsset(pwaPreview, incoming, outgoing, url.pathname + url.search);
                else outgoing.writeHead(404).end();
                return;
            }
            if (incoming.method !== 'POST' || incoming.headers.origin !== origin) {
                outgoing.writeHead(403).end();
                return;
            }
            const headers = new Headers();
            for (const [name, value] of Object.entries(incoming.headers)) {
                if (typeof value === 'string') headers.set(name, value);
            }
            headers.set('origin', ORIGIN);
            let body = '';
            incoming.setEncoding('utf8');
            for await (const chunk of incoming) body += chunk;
            const isFirst = headers.get('x-logbook-fixture-profile') === 'first';
            headers.delete('x-logbook-fixture-profile');
            if (isFirst && url.pathname === '/v1/sync/read') {
                // Interleave only the first profile's reads. The callback can
                // complete a real commit from the second profile meanwhile.
                await beforeFirstReads.shift()?.();
            }
            const commit = isFirst && url.pathname === '/v1/sync/commit';
            const response = commit && refuseFirstCommit
                ? Response.json({ error: 'unavailable' }, { status: 429 })
                : await routeCandidateFirstPartyApi(new Request(ORIGIN + url.pathname + url.search, {
                    method: 'POST', headers, body: body || null,
                }), {
                    APP_ORIGIN: ORIGIN,
                    KINDE_HTTP: { fetch: (input: Request) => kinde.fetch(input, env) },
                    D1_API: { fetch: (input: Request) => api.fetch(input, env) },
                });
            if (commit) firstCommitStatuses.push(response.status);
            const bytes = Buffer.from(await response.arrayBuffer());
            outgoing.writeHead(response.status, Object.fromEntries(response.headers)).end(bytes);
        });
        async function createDevice(device: string) {
            const context = await browser.newContext({ serviceWorkers: pwaBuilds ? 'allow' : 'block', ignoreHTTPSErrors: true,
                extraHTTPHeaders: { 'x-logbook-fixture-profile': device === 'first' ? 'first' : 'other' } });
            contexts.push(context);
            await context.route('**/*', route => new URL(route.request().url()).origin === listening.origin
                ? route.continue() : route.abort('blockedbyclient'));
            const page = await context.newPage();
            await page.goto(`${listening.origin}/session/${device}`);
            if (!await page.evaluate(() => document.cookie.includes('__Host-logbook_csrf='))) {
                throw new Error('The test browser did not retain the synthetic CSRF cookie');
            }
            return page;
        }
        const first = await createDevice('first');
        const second = await createDevice('second');
        if (initialConsent && !pwaBuilds) {
            await loadKindeReplica(second);
            if (!planningUi) await loadKindeReplica(first, { loseCommitAndReceiptReadback });
        }
        async function renewSession(page: Page) {
            const label = `renewed-${sessions.size}`;
            sharedCookies = (await issueVerifiedSession(fixture.db, uid)).setCookies;
            sessions.set(label, sharedCookies);
            const before = await page.evaluate(() => document.cookie);
            await page.evaluate(async path => {
                await fetch(path, { credentials: 'same-origin', redirect: 'manual' });
            }, `/session/${label}`);
            const after = await page.evaluate(() => document.cookie);
            if (before === after) throw new Error('The browser did not adopt the new Kinde session cookie');
        }
        return await run({
            first, second, receipts, firstCommitStatuses,
            switchPwaBuild: () => {
                if (!nextPwaPreview) throw new Error('No PWA upgrade fixture configured');
                pwaPreview = nextPwaPreview;
            },
            activateCurrentLegalVersions: () => {
                const bindings = { CONSENT_PRIVACY_VERSION: ACCEPT.acceptance.privacyVersion,
                    CONSENT_TERMS_VERSION: ACCEPT.acceptance.termsVersion };
                Object.assign(env, bindings);
                Object.assign(fixture.gateEnv, bindings);
            },
            allowFirstCommit: () => { refuseFirstCommit = false; },
            beforeFirstDocumentRead: action => { beforeFirstReads.push(action); },
            renewFirstSession: () => renewSession(first),
            renewSecondSession: () => renewSession(second),
            additionalDevice: async () => {
                const label = `additional-${sessions.size}`;
                sessions.set(label, sharedCookies);
                return createDevice(label);
            },
            replicaCount: () => countRows('sync_replicas'),
            mutationCount: () => countRows('sync_replica_mutations'),
        });
    } finally {
        try { await Promise.all(contexts.map(context => context.close())); }
        finally {
            try { await server?.close(); }
            finally { fixture.close(); }
        }
    }
}
