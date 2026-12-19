import 'fake-indexeddb/auto';
import { get } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
import { readLocal } from '../sync/localArchiveBootstrap';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { inspectKindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import { inspectKindeGuestTransferReservation, reserveKindeGuestTransferIntent, readKindeGuestTransferIntentForOwnTab } from './kindeCandidateGuestTransferIntent';
import { recoverKindeGuestTransferTabExplicitly, retryOriginalKindeGuestRegistrationOAuth } from './kindeCandidateGuestTransferRecovery';
import { stageKindeGuestTransferHandoff } from './kindeCandidateGuestTransferHandoff';
import { registerKindeGuestEscrowFixture, UID, ESCROW_KEY, cookie, guestKey, reply, mockedAccess, stageGuestMarker } from './kindeCandidateGuestTransferAccountEscrowFixture';

registerKindeGuestEscrowFixture();

describe('original guest→Kinde OAuth attempt: explicit lost-tab recovery', () => {
    function serverBoundOriginalSession() {
        const routes = [
            '/api/auth/session', '/api/auth/session',
            '/api/auth/kinde/transfer/status',
            '/api/auth/session', '/api/auth/session',
        ];
        return vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            if (route !== routes.shift() || !init || init.method !== 'POST'
                || init.credentials !== 'same-origin' || init.cache !== 'no-store'
                || init.redirect !== 'error') {
                throw new Error('Unexpected non-read-only OAuth recovery request');
            }
            if (route === '/api/auth/kinde/transfer/status') {
                return reply({ status: 'matched', uid: UID, fenceEpoch: 1 });
            }
            return reply({ authenticated: true, uid: UID,
                emailVerified: true, fenceEpoch: 1, healthConsentRevision: 1 });
        });
    }

    it('retries the same original registration after a staged handoff and a lost tab, without touching either archive', async () => {
        const original = await stageGuestMarker();
        const guestBytes = await get(guestKey);
        const guestRecord = await readLocal('guest');
        const reservation = localStorage.getItem('logbook:v2:guest:kinde-transfer-intent');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        const issuerOrigin = 'https://issuer.example';
        const appOrigin = 'https://thelogbook.me';
        const authorize = new URL(issuerOrigin + '/oauth2/auth');
        for (const [field, value] of Object.entries({
            response_type: 'code', client_id: 'candidate-client',
            redirect_uri: appOrigin + '/api/auth/kinde/callback',
            scope: 'openid email profile', audience: 'https://api.example',
            state: 'A'.repeat(43), nonce: 'B'.repeat(43),
            code_challenge: 'C'.repeat(43),
            code_challenge_method: 'S256', prompt: 'create',
        })) authorize.searchParams.set(field, value);
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            if (route === '/api/auth/session') {
                return new Response(JSON.stringify({ error: 'unauthorized' }), {
                    status: 401, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
                });
            }
            expect(route).toBe('/api/auth/kinde/register');
            expect(init).toMatchObject({
                method: 'POST', credentials: 'same-origin',
                redirect: 'error', cache: 'no-store',
            });
            expect(new Headers(init?.headers).get('x-logbook-guest-transfer-intent')).toBe(original.id);
            return reply({ authorizationUrl: authorize.href });
        });
        const navigate = vi.fn<(url: string) => void>();
        await expect(retryOriginalKindeGuestRegistrationOAuth({
            issuerOrigin, appOrigin, send, navigate, stillCurrent: () => true,
        })).resolves.toBeUndefined();
        expect(send.mock.calls.some(call => call[0] === '/api/auth/session')).toBe(true);
        expect(send.mock.calls.at(-1)?.[0]).toBe('/api/auth/kinde/register');
        expect(navigate).toHaveBeenCalledWith(authorize.href);
        expect(await get(guestKey)).toBe(guestBytes);
        expect((await readLocal('guest'))).toEqual(guestRecord);
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBe(reservation);
        expect(inspectKindeGuestTransferReservation().kind).toBe('other-tab');
        expect(await get(ESCROW_KEY)).toBeUndefined();
    });

    it('re-attaches a lost tab hint to the original live server-bound session, without starting OAuth', async () => {
        const source = await inspectKindeGuestTransferSource();
        const original = await reserveKindeGuestTransferIntent(source, 'register');
        const guestBytes = await get(guestKey);
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        expect(inspectKindeGuestTransferReservation().kind).toBe('other-tab');
        const send = serverBoundOriginalSession();
        const resumed = await recoverKindeGuestTransferTabExplicitly({
            stillCurrent: () => true, browserCookies: cookie, send,
        });
        expect(resumed).toEqual(original);
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(original);
        expect(send).toHaveBeenCalledTimes(5);
        expect(send.mock.calls[2][1]).toMatchObject({
            headers: expect.objectContaining({
                'X-Logbook-Guest-Transfer-Intent': original.id,
            }),
        });
        expect(await get(guestKey)).toBe(guestBytes);
        // Original handoff can now continue with its existing server proofs.
        await stageKindeGuestTransferHandoff({
            source, intent: original, send: mockedAccess(true),
            browserCookies: cookie, stillCurrent: () => true,
        });
        expect((await readLocal('guest'))?.guestKindeHandoff?.intentId).toBe(original.id);
    });

    it('recovers the original staged guest marker without rewriting it', async () => {
        const original = await stageGuestMarker();
        const guestBytes = await get(guestKey);
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        await expect(recoverKindeGuestTransferTabExplicitly({
            stillCurrent: () => true, browserCookies: cookie,
            send: serverBoundOriginalSession(),
        })).resolves.toEqual(original);
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(original);
        expect(await get(guestKey)).toBe(guestBytes);
        expect((await readLocal('guest'))?.guestKindeHandoff?.intentId).toBe(original.id);
    });

    it('renews an expired navigation hint only after a fresh server-bound proof', async () => {
        const source = await inspectKindeGuestTransferSource();
        const original = await reserveKindeGuestTransferIntent(source, 'register');
        localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', JSON.stringify({
            ...original, startedAt: Date.now() - 3 * 24 * 60 * 60 * 1000,
        }));
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        expect(inspectKindeGuestTransferReservation()).toMatchObject({ expired: true });
        const recovered = await recoverKindeGuestTransferTabExplicitly({
            stillCurrent: () => true, browserCookies: cookie,
            send: serverBoundOriginalSession(),
        });
        expect(recovered.id).toBe(original.id);
        expect(recovered.source).toEqual(original.source);
        expect(recovered.startedAt).toBeGreaterThan(original.startedAt);
        expect(inspectKindeGuestTransferReservation()).toMatchObject({
            kind: 'own-tab', expired: false,
        });
    });

    it('fails closed without a matching server session and does not adopt the other tab', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'register');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        const trusted = serverBoundOriginalSession();
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            const response = await trusted(route, init);
            if (route === '/api/auth/kinde/transfer/status') {
                return reply({ status: 'matched', uid: 'k_' + 'B'.repeat(43), fenceEpoch: 1 });
            }
            return response;
        });
        const guestBytes = await get(guestKey);
        await expect(recoverKindeGuestTransferTabExplicitly({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(inspectKindeGuestTransferReservation().kind).toBe('other-tab');
        expect(await get(guestKey)).toBe(guestBytes);
    });

    it('refuses a concurrent guest edit and leaves the original reservation in place', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'register');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        const originalGuest = await readLocal('guest');
        const trusted = serverBoundOriginalSession();
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            const response = await trusted(route, init);
            if (route === '/api/auth/kinde/transfer/status') {
                await updateArchiveRecord<LocalEnvelope>('guest', current => {
                    if (!current) throw new Error('No guest');
                    return { ...current, revision: current.revision + 1 };
                });
            }
            return response;
        });
        await expect(recoverKindeGuestTransferTabExplicitly({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(inspectKindeGuestTransferReservation().kind).toBe('other-tab');
        expect((await readLocal('guest'))?.revision).toBe(originalGuest!.revision + 1);
    });
});
