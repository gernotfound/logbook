import 'fake-indexeddb/auto';
import { get, set } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
import { readLocal } from '../sync/localArchiveBootstrap';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { requireUnlockedLocalKey } from '../sync/secureArchiveSession';
import { sealLocalJson } from '../sync/secureArchiveCipher';
import { KindeCandidateBoundaryError } from './kindeCandidateClient';
import { beginKindeGuestTransferOAuth } from './kindeCandidateGuestTransferStart';
import { retryOriginalKindeGuestRegistrationOAuth } from './kindeCandidateGuestTransferRecovery';
import { inspectKindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import { abandonKindeGuestTransferIntentExplicitly, cancelKindeGuestTransferIntent, readKindeGuestTransferIntentForOwnTab, inspectKindeGuestTransferReservation, reserveKindeGuestTransferIntent } from './kindeCandidateGuestTransferIntent';
import { registerGuestTransferSourceFixture, guestKey } from './kindeCandidateGuestTransferSourceFixture';

registerGuestTransferSourceFixture();

describe('candidate guest-bound OAuth start (no data transfer)', () => {
    const issuerOrigin = 'https://issuer.example';
    const appOrigin = 'https://thelogbook.me';
    const token = (letter: string) => letter.repeat(43);
    const hosted = (mode: 'login' | 'register', issuer = issuerOrigin) => {
        const url = new URL(issuer + '/oauth2/auth');
        for (const [key, value] of Object.entries({
            response_type: 'code',
            client_id: 'client-id-for-regression',
            redirect_uri: appOrigin + '/api/auth/kinde/callback',
            scope: 'openid email profile',
            audience: 'https://api.example',
            state: token('A'),
            nonce: token('B'),
            code_challenge: token('C'),
            code_challenge_method: 'S256',
        })) url.searchParams.set(key, value);
        if (mode === 'register') url.searchParams.set('prompt', 'create');
        return url.href;
    };
    const accepted = (authorizationUrl: string) => new Response(
        JSON.stringify({ authorizationUrl }), {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        },
    );
    const signedOut = () => new Response(JSON.stringify({ error: 'unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
    const retrySend = (register: () => Response | Promise<Response>) =>
        vi.fn<typeof fetch>().mockImplementation(async route => {
            if (route === '/api/auth/session') return signedOut();
            return register();
        });
    const options = (source: Awaited<ReturnType<typeof inspectKindeGuestTransferSource>>,
        mode: 'login' | 'register', send: typeof fetch, navigate: (url: string) => void) => ({
        source, mode, issuerOrigin, appOrigin, send, navigate, stillCurrent: () => true,
    });

    it.each(['login', 'register'] as const)('starts %s via JSON with original-tab intent, never a form redirect', async mode => {
        const source = await inspectKindeGuestTransferSource();
        const original = await get(guestKey);
        const navigate = vi.fn<(url: string) => void>();
        const send = vi.fn<typeof fetch>().mockResolvedValue(accepted(hosted(mode)));
        await expect(beginKindeGuestTransferOAuth(options(source, mode, send, navigate)))
            .resolves.toBeUndefined();
        expect(send).toHaveBeenCalledTimes(1);
        const [route, init] = send.mock.calls[0];
        expect(route).toBe(mode === 'register' ? '/api/auth/kinde/register' : '/api/auth/kinde/start');
        expect(init).toMatchObject({
            method: 'POST', credentials: 'same-origin', mode: 'same-origin',
            redirect: 'error', cache: 'no-store',
        });
        expect(init?.body).toBeUndefined();
        const intent = readKindeGuestTransferIntentForOwnTab();
        expect(intent).toMatchObject({ version: 1, mode, source: source.witness });
        expect(new Headers(init?.headers).get('accept')).toBe('application/json');
        expect(new Headers(init?.headers).get('x-logbook-guest-transfer-intent')).toBe(intent?.id);
        expect(navigate).toHaveBeenCalledTimes(1);
        expect(navigate).toHaveBeenCalledWith(hosted(mode));
        expect(await get(guestKey)).toBe(original);
        expect(await get('logbook:v2:user:guest')).toBeUndefined();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).not.toContain('profile');
    });

    it('restarts original guest registration after a lost tab without changing its intent, IDB or data', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const originalGuest = await get(guestKey);
        const originalReservation = localStorage.getItem('logbook:v2:guest:kinde-transfer-intent');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        const send = retrySend(() => accepted(hosted('register')));
        const navigate = vi.fn<(url: string) => void>();
        await expect(retryOriginalKindeGuestRegistrationOAuth({
            issuerOrigin, appOrigin, send, navigate, stillCurrent: () => true,
        })).resolves.toBeUndefined();
        expect(send.mock.calls.some(call => call[0] === '/api/auth/session')).toBe(true);
        expect(send.mock.calls.at(-1)?.[0]).toBe('/api/auth/kinde/register');
        expect(new Headers(send.mock.calls.at(-1)?.[1]?.headers)
            .get('x-logbook-guest-transfer-intent')).toBe(intent.id);
        expect(navigate).toHaveBeenCalledWith(hosted('register'));
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBe(originalReservation);
        expect(inspectKindeGuestTransferReservation()).toMatchObject({
            kind: 'other-tab', intent, expired: false,
        });
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get('logbook:v2:user:guest')).toBeUndefined();
    });

    it('refuses a new hosted attempt when the original Kinde identity is already verified', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'register');
        const originalGuest = await get(guestKey);
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        document.cookie = '__Host-logbook_csrf=' + 'A'.repeat(43);
        const send = vi.fn<typeof fetch>().mockImplementation(async route => {
            if (route === '/api/auth/session') {
                return new Response(JSON.stringify({
                    authenticated: true, uid: 'k_' + 'A'.repeat(43),
                    emailVerified: true, fenceEpoch: 1, healthConsentRevision: 1,
                }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
            }
            throw new Error('A verified identity must not start a second registration');
        });
        const navigate = vi.fn<(url: string) => void>();
        await expect(retryOriginalKindeGuestRegistrationOAuth({
            issuerOrigin, appOrigin, send, navigate, stillCurrent: () => true,
        })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(navigate).not.toHaveBeenCalled();
        expect(send.mock.calls.every(call => call[0] === '/api/auth/session')).toBe(true);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(inspectKindeGuestTransferReservation().kind).toBe('other-tab');
    });

    it('refuses to navigate if an old guest tab changed the original ciphertext during reauthentication', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'register');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        const navigate = vi.fn<(url: string) => void>();
        const send = retrySend(async () => {
            const local = (await readLocal('guest'))!;
            const modified = { ...local, revision: local.revision + 1,
                data: { ...local.data, profile: { ...local.data.profile, height: '188' } } };
            await set(guestKey, sealLocalJson(requireUnlockedLocalKey('guest'),
                'guest', guestKey, modified));
            return accepted(hosted('register'));
        });
        await expect(retryOriginalKindeGuestRegistrationOAuth({
            issuerOrigin, appOrigin, send, navigate, stillCurrent: () => true,
        })).rejects.toThrow();
        expect(navigate).not.toHaveBeenCalled();
        expect((await readLocal('guest'))?.data.profile?.height).toBe('188');
        expect(inspectKindeGuestTransferReservation().kind).toBe('other-tab');
    });

    it('keeps the original registration frozen if hosted Kinde URL verification fails', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        const originalGuest = await get(guestKey);
        const bad = new URL(hosted('register'));
        bad.searchParams.set('redirect_uri', 'https://evil.example/callback');
        const navigate = vi.fn<(url: string) => void>();
        await expect(retryOriginalKindeGuestRegistrationOAuth({
            issuerOrigin, appOrigin,
            send: retrySend(() => accepted(bad.href)),
            navigate, stillCurrent: () => true,
        })).rejects.toThrow();
        expect(navigate).not.toHaveBeenCalled();
        expect((inspectKindeGuestTransferReservation() as { intent: { id: string } }).intent.id).toBe(intent.id);
        expect(await get(guestKey)).toBe(originalGuest);
    });

    it('does not reserve when the trusted issuer or app origin is invalid', async () => {
        const source = await inspectKindeGuestTransferSource();
        const send = vi.fn<typeof fetch>();
        const navigate = vi.fn<(url: string) => void>();
        for (const overrides of [
            { issuerOrigin: 'https://issuer.example.evil.test/untrusted' },
            { issuerOrigin: 'http://issuer.example' },
            { appOrigin: 'http://thelogbook.me' },
            { appOrigin: 'https://thelogbook.me/other' },
        ]) {
            await expect(beginKindeGuestTransferOAuth({
                ...options(source, 'login', send, navigate), ...overrides,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        }
        expect(send).not.toHaveBeenCalled();
        expect(navigate).not.toHaveBeenCalled();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
    });

    it('rejects invalid HTTP/redirect/JSON/OAuth destinations without losing the guest', async () => {
        const source = await inspectKindeGuestTransferSource();
        const original = await get(guestKey);
        const navigate = vi.fn<(url: string) => void>();
        const wrongCallback = new URL(hosted('login'));
        wrongCallback.searchParams.set('redirect_uri', 'https://other.invalid/callback');
        const wrongState = new URL(hosted('login'));
        wrongState.searchParams.set('state', 'short');
        const repeatedParam = new URL(hosted('login'));
        repeatedParam.searchParams.append('state', token('D'));
        const responses = [
            new Response(null, { status: 303, headers: { Location: hosted('login'), 'Cache-Control': 'no-store' } }),
            new Response(JSON.stringify({ error: 'unavailable' }), { status: 503,
                headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }),
            new Response(JSON.stringify({ authorizationUrl: hosted('login') }), { status: 200,
                headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' } }),
            accepted(hosted('login', 'https://evil.example')),
            accepted(wrongCallback.href),
            accepted(wrongState.href),
            accepted(repeatedParam.href),
            new Response(JSON.stringify({ authorizationUrl: hosted('login'), uid: 'k_foreign' }), {
                status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
            }),
        ];
        for (const response of responses) {
            const send = vi.fn<typeof fetch>().mockResolvedValue(response);
            await expect(beginKindeGuestTransferOAuth(options(source, 'login', send, navigate)))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            const reserved = readKindeGuestTransferIntentForOwnTab();
            expect(reserved?.id).toMatch(/^[a-f0-9]{32}$/);
            expect(await get(guestKey)).toBe(original);
            await cancelKindeGuestTransferIntent(reserved!.id);
        }
        expect(navigate).not.toHaveBeenCalled();
        expect(await get('logbook:v2:user:guest')).toBeUndefined();
    });

    it('preserves the reservation and guest ciphertext when the network is ambiguous', async () => {
        const source = await inspectKindeGuestTransferSource();
        const original = await get(guestKey);
        const navigate = vi.fn<(url: string) => void>();
        const send = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
        await expect(beginKindeGuestTransferOAuth(options(source, 'register', send, navigate)))
            .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(readKindeGuestTransferIntentForOwnTab()?.mode).toBe('register');
        expect(navigate).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(original);
    });

    it('does not navigate on a concurrent guest edit or transfer to another tab', async () => {
        for (const changed of ['tab', 'edit'] as const) {
            const source = await inspectKindeGuestTransferSource();
            const navigate = vi.fn<(url: string) => void>();
            const send = vi.fn<typeof fetch>().mockImplementation(async () => {
                if (changed === 'tab') {
                    sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
                } else {
                    await updateArchiveRecord<LocalEnvelope>('guest', current => {
                        if (!current) throw new Error('Missing guest');
                        return { ...current, revision: current.revision + 1,
                            data: { ...current.data, profile: { ...current.data.profile, height: '188' } } };
                    });
                }
                return accepted(hosted('login'));
            });
            await expect(beginKindeGuestTransferOAuth(options(source, 'login', send, navigate)))
                .rejects.toThrow();
            expect(navigate).not.toHaveBeenCalled();
            expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).not.toBeNull();
            expect((await readLocal('guest'))?.data.profile?.height)
                .toBe(changed === 'edit' ? '188' : '183');
            if (changed === 'edit') {
                const intent = readKindeGuestTransferIntentForOwnTab()!;
                await cancelKindeGuestTransferIntent(intent.id);
            } else {
                const intent = JSON.parse(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')!);
                await abandonKindeGuestTransferIntentExplicitly(intent.id);
            }
        }
    });
});
