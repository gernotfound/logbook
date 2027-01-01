import 'fake-indexeddb/auto';
import { get } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
import { readLocal } from '../sync/localArchiveBootstrap';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { GUEST_SESSION_KEY } from '../sync/session';
import { useAppStore } from '../../store/useAppStore';
import { LEGAL_VERSIONS } from '../legalVersions';
import { KindeCandidateBoundaryError } from './kindeCandidateClient';
import { inspectKindeGuestTransferAccountPreflight, inspectKindeGuestTransferOAuthReturn } from './kindeCandidateGuestTransferPreflight';
import { inspectKindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import { cancelKindeGuestTransferIntent, readKindeGuestTransferIntentForOwnTab, reserveKindeGuestTransferIntent } from './kindeCandidateGuestTransferIntent';
import { registerGuestTransferSourceFixture, guestKey } from './kindeCandidateGuestTransferSourceFixture';

registerGuestTransferSourceFixture();

describe('Kinde account preflight for an explicit guest transfer (read-only)', () => {
    const UID = 'k_' + 'A'.repeat(43);
    const CSRF = 'A'.repeat(43);
    const SECOND_CSRF = 'B'.repeat(43);
    const cookie = () => '__Host-logbook_csrf=' + CSRF;
    const session = (uid = UID, revision = 1) => ({
        authenticated: true, uid, emailVerified: true, fenceEpoch: 1,
        healthConsentRevision: revision,
    });
    const consent = (uid = UID) => ({
        uid, status: 'active', revision: 1, fenceEpoch: 1,
        privacyVersion: LEGAL_VERSIONS.privacy,
        termsVersion: LEGAL_VERSIONS.terms,
        acceptedAt: '2026-11-15T10:00:00.000Z',
        observedAtMs: Date.parse('2026-11-15T10:00:00.000Z'),
    });
    const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
        status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
    const mockedAccess = (...items: Response[]) => vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
        if (route !== '/api/auth/session' && route !== '/v1/consent/status'
            && route !== '/api/auth/kinde/transfer/status') {
            throw new Error('Unexpected non-read-only route');
        }
        if (init?.method !== 'POST' || init.credentials !== 'same-origin'
            || init.cache !== 'no-store' || init.redirect !== 'error'
            || init.body !== undefined) throw new Error('Unexpected read contract');
        const result = items.shift();
        if (!result) throw new Error('Unexpected additional read');
        return result;
    });

    it('observes only a distinct trusted account and preserves guest ciphertext', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const before = await get(guestKey);
        const send = mockedAccess(reply(session()), reply(consent()), reply(session()),
            reply({ status: 'matched', uid: UID, fenceEpoch: 1 }));
        await expect(inspectKindeGuestTransferAccountPreflight({
            source, intent, send, stillCurrent: () => true, browserCookies: cookie,
        })).resolves.toEqual({
            kind: 'destination-observed', reservationId: intent.id,
            principal: { uid: UID, fenceEpoch: 1, healthConsentRevision: 1 },
        });
        expect(send.mock.calls.map(([url]) => url)).toEqual([
            '/api/auth/session', '/v1/consent/status', '/api/auth/session',
            '/api/auth/kinde/transfer/status',
        ]);
        expect(await get(guestKey)).toBe(before);
        expect(await get('logbook:v2:user:' + UID)).toBeUndefined();
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
    });

    it('rejects a missing, mismatched or forged OAuth return without touching guest', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const original = await get(guestKey);
        for (const final of [
            reply({ error: 'transfer-attempt-not-matched' }, 409),
            reply({ status: 'matched', uid: 'k_' + 'B'.repeat(43), fenceEpoch: 1 }),
            reply({ status: 'matched', uid: UID, fenceEpoch: 2 }),
            reply({ status: 'matched', uid: UID, fenceEpoch: 1, authorized: true }),
        ]) {
            const send = mockedAccess(reply(session()), reply(consent()), reply(session()), final);
            await expect(inspectKindeGuestTransferAccountPreflight({
                intent, source, send, browserCookies: cookie, stillCurrent: () => true,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        }
        expect(await get(guestKey)).toBe(original);
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
    });

    it('refuses signed-out, consent-required and unverified account states', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const before = await get(guestKey);
        const samples = [
            mockedAccess(reply({ error: 'unauthorized' }, 401)),
            mockedAccess(reply(session(UID, 0)),
                reply({ uid: UID, status: 'unregistered', revision: 0, fenceEpoch: 1 }),
                reply(session(UID, 0))),
            mockedAccess(reply({ ...session(), emailVerified: false }),
                reply(consent()), reply({ ...session(), emailVerified: false })),
        ];
        for (const send of samples) {
            await expect(inspectKindeGuestTransferAccountPreflight({
                intent, source, stillCurrent: () => true, send, browserCookies: cookie,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        }
        expect(await get(guestKey)).toBe(before);
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
    });

    it('refuses an account session replacement even with identical UID and epoch', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const before = await get(guestKey);
        let cookies = cookie();
        const responses = [reply(session()), reply(consent()), reply(session())];
        const send = vi.fn<typeof fetch>().mockImplementation(async () => {
            cookies = '__Host-logbook_csrf=' + SECOND_CSRF;
            return responses.shift()!;
        });
        await expect(inspectKindeGuestTransferAccountPreflight({
            intent, source, send, browserCookies: () => cookies,
            stillCurrent: () => true,
        })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(send).toHaveBeenCalledTimes(1);
        expect(await get(guestKey)).toBe(before);
    });

    it('refuses guest mutation or lost reservation during the trusted account reads', async () => {
        for (const mutation of ['edit', 'cancel'] as const) {
            const source = await inspectKindeGuestTransferSource();
            const intent = await reserveKindeGuestTransferIntent(source, 'register');
            const responses = [reply(session()), reply(consent()), reply(session())];
            let attempts = 0;
            const send = vi.fn<typeof fetch>().mockImplementation(async () => {
                if (++attempts === 1) {
                    if (mutation === 'edit') {
                        await updateArchiveRecord<LocalEnvelope>('guest', current => {
                            if (!current) throw new Error('Missing guest');
                            return { ...current, revision: current.revision + 1,
                                data: { ...current.data, profile: { ...current.data.profile, height: '188' } } };
                        });
                    } else {
                        await cancelKindeGuestTransferIntent(intent.id);
                    }
                }
                return responses.shift()!;
            });
            const retained = await get(guestKey);
            await expect(inspectKindeGuestTransferAccountPreflight({
                intent, source, send, browserCookies: cookie, stillCurrent: () => true,
            })).rejects.toThrow();
            if (mutation === 'edit') {
                expect(await get(guestKey)).not.toBe(retained);
                expect((await readLocal('guest'))?.data.profile?.height).toBe('188');
                await cancelKindeGuestTransferIntent(intent.id);
            } else {
                expect(await get(guestKey)).toBe(retained);
            }
        }
    });

    it('does not request account data for expired, forged or different-tab reservations', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const before = await get(guestKey);
        const send = mockedAccess(reply(session()), reply(consent()), reply(session()));
        const params = { source, intent, send, browserCookies: cookie, stillCurrent: () => true };
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        await expect(inspectKindeGuestTransferAccountPreflight(params)).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
        sessionStorage.setItem('logbook:kinde-guest-transfer-tab-intent', intent.id);
        localStorage.setItem('logbook:v2:guest:kinde-transfer-intent',
            JSON.stringify({ ...intent, startedAt: Date.now() - 25 * 60 * 60 * 1000 }));
        await expect(inspectKindeGuestTransferAccountPreflight(params)).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(before);
    });

    it('claims the OAuth publication before pinning CSRF on the guest return', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const claimedCsrf = 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI';
        let cookies = '';
        const account = session(UID, 0);
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            if (route === '/api/auth/session') {
                if (cookies === '') {
                    cookies = '__Host-logbook_csrf=' + claimedCsrf;
                    const claimed = reply(account);
                    claimed.headers.set('x-logbook-session-claimed', '1');
                    return claimed;
                }
                return reply(account);
            }
            if (route === '/api/auth/kinde/transfer/status') {
                expect(new Headers(init?.headers).get('x-csrf-token')).toBe(claimedCsrf);
                return reply({ status: 'matched', uid: UID, fenceEpoch: 1 });
            }
            throw new Error('Unexpected guest OAuth return route');
        });
        await expect(inspectKindeGuestTransferOAuthReturn({
            send, stillCurrent: () => true, browserCookies: () => cookies,
        })).resolves.toEqual({
            kind: 'oauth-return-observed', reservationId: intent.id,
            principal: { uid: UID, fenceEpoch: 1, healthConsentRevision: 0 },
        });
        expect(send.mock.calls.map(([url]) => url)).toEqual([
            '/api/auth/session', '/api/auth/session',
            '/api/auth/kinde/transfer/status',
            '/api/auth/session', '/api/auth/session',
        ]);
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
    });

    it('replaces a leftover CSRF cookie when claiming the guest OAuth publication', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const claimedCsrf = 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI';
        let cookies = cookie();
        const account = session(UID, 0);
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            if (route === '/api/auth/session') {
                if (cookies === cookie()) {
                    cookies = '__Host-logbook_csrf=' + claimedCsrf;
                    const claimed = reply(account);
                    claimed.headers.set('x-logbook-session-claimed', '1');
                    return claimed;
                }
                return reply(account);
            }
            if (route === '/api/auth/kinde/transfer/status') {
                expect(new Headers(init?.headers).get('x-csrf-token')).toBe(claimedCsrf);
                return reply({ status: 'matched', uid: UID, fenceEpoch: 1 });
            }
            throw new Error('Unexpected guest OAuth return route');
        });
        await expect(inspectKindeGuestTransferOAuthReturn({
            send, stillCurrent: () => true, browserCookies: () => cookies,
        })).resolves.toMatchObject({ reservationId: intent.id });
        expect(new Headers(send.mock.calls[2][1]?.headers).get('x-csrf-token')).toBe(claimedCsrf);
    });

    it('recovers the original OAuth callback witness before the account has accepted health consent', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const ciphertext = await get(guestKey);
        const account = session(UID, 0);
        const send = mockedAccess(
            reply(account), reply(account),
            reply({ status: 'matched', uid: UID, fenceEpoch: 1 }),
            reply(account), reply(account),
        );
        await expect(inspectKindeGuestTransferOAuthReturn({
            send, stillCurrent: () => true, browserCookies: cookie,
        })).resolves.toEqual({
            kind: 'oauth-return-observed', reservationId: intent.id,
            principal: { uid: UID, fenceEpoch: 1, healthConsentRevision: 0 },
        });
        expect(send.mock.calls.map(([url]) => url)).toEqual([
            '/api/auth/session', '/api/auth/session',
            '/api/auth/kinde/transfer/status',
            '/api/auth/session', '/api/auth/session',
        ]);
        const witness = send.mock.calls[2][1];
        expect(new Headers(witness?.headers).get('x-csrf-token')).toBe(CSRF);
        expect(new Headers(witness?.headers).get('x-logbook-guest-transfer-intent')).toBe(intent.id);
        expect(await get(guestKey)).toBe(ciphertext);
        expect(await get('logbook:v2:user:' + UID)).toBeUndefined();
        expect(useAppStore.getState().dataOwner).toBe('guest');
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
        // Identity-only attestation does not upgrade the independently required account consent.
        await expect(inspectKindeGuestTransferAccountPreflight({
            intent, source, send: mockedAccess(
                reply(account), reply({ uid: UID, status: 'unregistered', revision: 0, fenceEpoch: 1 }),
                reply(account)),
            browserCookies: cookie, stillCurrent: () => true,
        })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(await get(guestKey)).toBe(ciphertext);
    });

    it('refuses missing, foreign-tab, expired and altered reservations without touching the account', async () => {
        const send = vi.fn<typeof fetch>();
        const params = { send, stillCurrent: () => true, browserCookies: cookie };
        const before = await get(guestKey);
        await expect(inspectKindeGuestTransferOAuthReturn(params))
            .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        await expect(inspectKindeGuestTransferOAuthReturn(params)).rejects.toThrow();
        sessionStorage.setItem('logbook:kinde-guest-transfer-tab-intent', intent.id);
        const reservationKey = 'logbook:v2:guest:kinde-transfer-intent';
        const raw = localStorage.getItem(reservationKey)!;
        localStorage.setItem(reservationKey, JSON.stringify({
            ...intent, startedAt: Date.now() - 25 * 60 * 60 * 1000,
        }));
        await expect(inspectKindeGuestTransferOAuthReturn(params)).rejects.toThrow();
        localStorage.setItem(reservationKey, JSON.stringify({ ...intent, unknown: 'forged' }));
        await expect(inspectKindeGuestTransferOAuthReturn(params)).rejects.toThrow();
        localStorage.setItem(reservationKey, raw);
        localStorage.setItem(GUEST_SESSION_KEY, 'd'.repeat(32));
        await expect(inspectKindeGuestTransferOAuthReturn(params)).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(before);
        expect(localStorage.getItem(reservationKey)).toBe(raw);
    });

    it('rejects a replaced identity or an unverified email before the transfer-status request', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'login');
        const original = await get(guestKey);
        for (const responses of [
            [reply(session(UID, 0)), reply(session('k_' + 'B'.repeat(43), 0))],
            [reply({ ...session(UID, 0), emailVerified: false }),
                reply({ ...session(UID, 0), emailVerified: false })],
            [reply({ error: 'unauthorized' }, 401)],
        ]) {
            const send = mockedAccess(...responses);
            await expect(inspectKindeGuestTransferOAuthReturn({
                send, stillCurrent: () => true, browserCookies: cookie,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(send.mock.calls.every(([url]) => url === '/api/auth/session')).toBe(true);
        }
        expect(await get(guestKey)).toBe(original);
    });

    it('rejects mismatched, missing or forged server witness without account writes', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'login');
        const original = await get(guestKey);
        const initial = session(UID, 0);
        const results = [
            reply({ error: 'transfer-attempt-not-matched' }, 409),
            reply({ status: 'matched', uid: 'k_' + 'B'.repeat(43), fenceEpoch: 1 }),
            reply({ status: 'matched', uid: UID, fenceEpoch: 2 }),
            reply({ status: 'matched', uid: UID, fenceEpoch: 1, transferable: true }),
        ];
        for (const result of results) {
            const send = mockedAccess(reply(initial), reply(initial), result);
            await expect(inspectKindeGuestTransferOAuthReturn({
                send, stillCurrent: () => true, browserCookies: cookie,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(send).toHaveBeenCalledTimes(3);
        }
        expect(await get(guestKey)).toBe(original);
        expect(await get('logbook:v2:user:' + UID)).toBeUndefined();
    });

    it('blocks a different session, revised consent or changed CSRF after the witness', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'register');
        const original = await get(guestKey);
        const current = session(UID, 0);
        const witness = () => reply({ status: 'matched', uid: UID, fenceEpoch: 1 });
        for (const last of [session('k_' + 'B'.repeat(43), 0), session(UID, 1)]) {
            const send = mockedAccess(
                reply(current), reply(current), witness(), reply(last), reply(last),
            );
            await expect(inspectKindeGuestTransferOAuthReturn({
                send, stillCurrent: () => true, browserCookies: cookie,
            })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        }
        let cookies = cookie();
        const responses = [reply(current), reply(current), witness()];
        const send = vi.fn<typeof fetch>().mockImplementation(async route => {
            const result = responses.shift();
            if (route === '/api/auth/kinde/transfer/status') {
                cookies = '__Host-logbook_csrf=' + SECOND_CSRF;
            }
            if (!result) throw new Error('Unexpected request');
            return result;
        });
        await expect(inspectKindeGuestTransferOAuthReturn({
            send, stillCurrent: () => true, browserCookies: () => cookies,
        })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(send).toHaveBeenCalledTimes(3);
        expect(await get(guestKey)).toBe(original);
    });

    it('does not adopt a guest source edited while the witness is being read', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const principal = session(UID, 0);
        const responses = [
            reply(principal), reply(principal),
            reply({ status: 'matched', uid: UID, fenceEpoch: 1 }),
            reply(principal), reply(principal),
        ];
        const send = vi.fn<typeof fetch>().mockImplementation(async route => {
            const response = responses.shift();
            if (route === '/api/auth/kinde/transfer/status') {
                await updateArchiveRecord<LocalEnvelope>('guest', current => {
                    if (!current) throw new Error('Missing guest');
                    return {
                        ...current, revision: current.revision + 1,
                        data: { ...current.data, profile: { ...current.data.profile, height: '188' } },
                    };
                });
            }
            if (!response) throw new Error('Unexpected additional read');
            return response;
        });
        await expect(inspectKindeGuestTransferOAuthReturn({
            send, stillCurrent: () => true, browserCookies: cookie,
        })).rejects.toThrow();
        expect(send).toHaveBeenCalledTimes(5);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('188');
        expect(readKindeGuestTransferIntentForOwnTab()?.id).toBe(intent.id);
        expect(await get('logbook:v2:user:' + UID)).toBeUndefined();
    });

});
