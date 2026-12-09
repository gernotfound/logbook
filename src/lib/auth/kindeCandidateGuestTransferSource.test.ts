import 'fake-indexeddb/auto';
import { get, set } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
import { readLocal } from '../sync/localArchiveBootstrap';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { GUEST_SESSION_KEY, invalidateSession } from '../sync/session';
import { assertKindeGuestTransferSourceStillIntact, inspectKindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import { abandonKindeGuestTransferIntentExplicitly, cancelKindeGuestTransferIntent, readKindeGuestTransferIntentForOwnTab, inspectKindeGuestTransferReservation, reserveKindeGuestTransferIntent, revalidateKindeGuestTransferIntent } from './kindeCandidateGuestTransferIntent';
import { registerGuestTransferSourceFixture, generation, guestKey } from './kindeCandidateGuestTransferSourceFixture';

registerGuestTransferSourceFixture();

describe('Kinde guest transfer source inspection (candidate only)', () => {
    it('observes a durable copy without changing or deleting the guest ciphertext', async () => {
        const before = await get(guestKey);
        const source = await inspectKindeGuestTransferSource();
        expect(source).toMatchObject({
            kind: 'source-observed',
            witness: { guestGeneration: generation, sourceRevision: 0, vaultEpoch: expect.any(String) },
            data: { profile: { height: '183' }, history: [{ id: 'guest-workout' }] },
        });
        expect(source.data.legalConsent).toBeUndefined();
        source.data.profile!.height = '199';
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
        expect(await get(guestKey)).toBe(before);
        expect(await get('logbook:v2:user:guest')).toBeUndefined();
    });

    it('refuses to stage withdrawn guest health data even when the vault remains readable', async () => {
        const original = await get(guestKey);
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        await expect(inspectKindeGuestTransferSource()).rejects.toThrow(/Consenso salute ospite revocato/);
        expect(await get(guestKey)).toBe(original);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
    });

    it('revalidates the same source after an OAuth-like navigation without rewriting it', async () => {
        const source = await inspectKindeGuestTransferSource();
        const before = await get(guestKey);
        await expect(assertKindeGuestTransferSourceStillIntact(source)).resolves.toBeUndefined();
        expect(await get(guestKey)).toBe(before);
        source.data.profile!.height = '199';
        await expect(assertKindeGuestTransferSourceStillIntact(source)).rejects.toThrow();
        expect(await get(guestKey)).toBe(before);
    });

    it('rejects a concurrent guest edit and preserves the newest encrypted revision', async () => {
        const source = await inspectKindeGuestTransferSource();
        await updateArchiveRecord<LocalEnvelope>('guest', current => {
            if (!current) throw new Error('Missing guest');
            return { ...current, revision: current.revision + 1,
                data: { ...current.data, profile: { ...current.data.profile, height: '185' } } };
        });
        const latest = await get(guestKey);
        await expect(assertKindeGuestTransferSourceStillIntact(source)).rejects.toThrow();
        expect(await get(guestKey)).toBe(latest);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('185');
    });

    it('rejects a replaced guest generation even if the old archive still exists', async () => {
        const original = await get(guestKey);
        let checks = 0;
        await expect(inspectKindeGuestTransferSource(() => {
            if (++checks === 2) invalidateSession();
            return true;
        })).rejects.toThrow();
        expect(await get(guestKey)).toBe(original);
    });

    it('rejects archived consent journals that a data-only transfer would lose', async () => {
        const previous = await inspectKindeGuestTransferSource();
        await updateArchiveRecord<LocalEnvelope>('guest', record => {
            if (!record) throw new Error('Missing guest');
            return {
                ...record,
                // Preserve the revision deliberately: this also exercises
                // the independent metadata guard, not only the revision fence.
                archivedConsentJournals: [{
                    sourceConsentRevision: 0,
                    capturedAt: '2026-12-03T09:00:00.000Z',
                    data: structuredClone(record.data),
                    baseline: structuredClone(record.baseline),
                    pending: [],
                }],
            };
        });
        const archived = await readLocal('guest');
        expect(archived?.archivedConsentJournals).toHaveLength(1);
        const ciphertext = await get(guestKey);
        await expect(inspectKindeGuestTransferSource()).rejects.toThrow(/recuperi ancora da gestire/);
        await expect(assertKindeGuestTransferSourceStillIntact(previous)).rejects.toThrow(
            /recuperi ancora da gestire/,
        );
        await expect(reserveKindeGuestTransferIntent(previous, 'register')).rejects.toThrow(
            /recuperi ancora da gestire/,
        );
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
        expect(await get(guestKey)).toBe(ciphertext);
        expect((await readLocal('guest'))?.archivedConsentJournals).toHaveLength(1);
    });

    it.each(['pending-nutrition-choice', 'closed-workout', 'device-workout-intent'] as const)(
        'refuses a data-only guest import with %s recovery evidence even at the same revision',
        async kind => {
            const source = await inspectKindeGuestTransferSource();
            const previousCiphertext = await get(guestKey);
            await updateArchiveRecord<LocalEnvelope>('guest', record => {
                if (!record) throw new Error('Missing guest');
                if (kind === 'pending-nutrition-choice') {
                    if (!record.data.nutritionPlanning) throw new Error('Missing fixture plan');
                    return { ...record, data: {
                        ...record.data, pendingConflicts: {
                            nutritionPlanning: structuredClone(record.data.nutritionPlanning),
                        },
                    } };
                }
                if (kind === 'closed-workout') {
                    return { ...record, closedWorkoutIds: ['completed-workout-42'] };
                }
                return { ...record, lastWorkoutDeviceIntent: {
                    generation: 'c'.repeat(32), sequence: 1, intentId: 'd'.repeat(32),
                } };
            });
            const retained = await get(guestKey);
            expect(retained).not.toBe(previousCiphertext);
            expect((await readLocal('guest'))?.revision).toBe(source.witness.sourceRevision);
            await expect(inspectKindeGuestTransferSource()).rejects.toThrow(/recuperi ancora da gestire/);
            await expect(assertKindeGuestTransferSourceStillIntact(source)).rejects.toThrow(
                /recuperi ancora da gestire/,
            );
            await expect(reserveKindeGuestTransferIntent(source, 'login')).rejects.toThrow(
                /recuperi ancora da gestire/,
            );
            expect(await get(guestKey)).toBe(retained);
            expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
        },
    );

    it('never treats corrupted ciphertext as an empty guest source', async () => {
        await set(guestKey, 'invalid-sealed-envelope');
        await expect(inspectKindeGuestTransferSource()).rejects.toThrow();
        expect(await get(guestKey)).toBe('invalid-sealed-envelope');
    });

    it('refuses another owner without accessing the guest vault', async () => {
        const before = await get(guestKey);
        localStorage.setItem('logbook_is_guest', 'false');
        await expect(inspectKindeGuestTransferSource()).rejects.toThrow();
        expect(await get(guestKey)).toBe(before);
    });

    it('persists only an owner-neutral reservation for its original tab across a redirect', async () => {
        const source = await inspectKindeGuestTransferSource();
        const before = await get(guestKey);
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        expect(intent).toMatchObject({
            version: 1, mode: 'register', id: expect.stringMatching(/^[0-9a-f]{32}$/),
            source: { guestGeneration: generation, sourceRevision: 0 },
        });
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
        await expect(revalidateKindeGuestTransferIntent(intent, source)).resolves.toBeUndefined();
        const persisted = localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')!;
        expect(JSON.parse(persisted)).toEqual(intent);
        for (const forbidden of ['profile', 'history', 'legalConsent', 'boundUid', 'email', 'token']) {
            expect(persisted).not.toContain('"' + forbidden + '"');
        }
        expect(await get(guestKey)).toBe(before);
        expect(await get('logbook:v2:user:guest')).toBeUndefined();
    });

    it('inspects empty, own-tab and expired reservations without reinterpreting or deleting them', async () => {
        expect(inspectKindeGuestTransferReservation()).toEqual({ kind: 'absent' });
        const source = await inspectKindeGuestTransferSource();
        const original = await get(guestKey);
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        expect(inspectKindeGuestTransferReservation()).toEqual({
            kind: 'own-tab', intent, expired: false,
        });
        const reservationKey = 'logbook:v2:guest:kinde-transfer-intent';
        const expired = { ...intent, startedAt: Date.now() - 25 * 60 * 60 * 1000 };
        localStorage.setItem(reservationKey, JSON.stringify(expired));
        expect(inspectKindeGuestTransferReservation()).toEqual({
            kind: 'own-tab', intent: expired, expired: true,
        });
        expect(() => readKindeGuestTransferIntentForOwnTab()).toThrow();
        expect(await get(guestKey)).toBe(original);
        await cancelKindeGuestTransferIntent(intent.id);
        expect(inspectKindeGuestTransferReservation()).toEqual({ kind: 'absent' });
        expect(await get(guestKey)).toBe(original);
    });

    it('reports a foreign-tab reservation but cannot adopt its OAuth proof', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const original = await get(guestKey);
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        expect(inspectKindeGuestTransferReservation()).toEqual({
            kind: 'other-tab', intent, expired: false,
        });
        expect(() => readKindeGuestTransferIntentForOwnTab()).toThrow();
        expect(await get(guestKey)).toBe(original);
        await abandonKindeGuestTransferIntentExplicitly(intent.id);
        expect(inspectKindeGuestTransferReservation()).toEqual({ kind: 'absent' });
        expect(await get(guestKey)).toBe(original);
    });

    it('never classifies a corrupt or cross-generation reservation as absent', async () => {
        const key = 'logbook:v2:guest:kinde-transfer-intent';
        const raw = JSON.stringify({ version: 99, id: 'guest' });
        localStorage.setItem(key, raw);
        expect(() => inspectKindeGuestTransferReservation()).toThrow();
        expect(localStorage.getItem(key)).toBe(raw);
        localStorage.removeItem(key);
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'login');
        const persisted = localStorage.getItem(key);
        localStorage.setItem(GUEST_SESSION_KEY, 'd'.repeat(32));
        expect(() => inspectKindeGuestTransferReservation()).toThrow();
        expect(localStorage.getItem(key)).toBe(persisted);
    });

    it('blocks duplicate reservations and preserves the first choice until cancellation', async () => {
        const source = await inspectKindeGuestTransferSource();
        const first = await reserveKindeGuestTransferIntent(source, 'login');
        await expect(reserveKindeGuestTransferIntent(source, 'register')).rejects.toThrow();
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(first);
        await expect(cancelKindeGuestTransferIntent('f'.repeat(32))).rejects.toThrow();
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(first);
        await cancelKindeGuestTransferIntent(first.id);
        expect(readKindeGuestTransferIntentForOwnTab()).toBeNull();
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
    });

    it('does not let another tab claim or cancel the shared record', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const record = localStorage.getItem('logbook:v2:guest:kinde-transfer-intent');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        expect(() => readKindeGuestTransferIntentForOwnTab()).toThrow();
        await expect(revalidateKindeGuestTransferIntent(intent, source)).rejects.toThrow();
        await expect(cancelKindeGuestTransferIntent(intent.id)).rejects.toThrow();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBe(record);
    });

    it('rejects source edits between inspection and reservation without an intent write', async () => {
        const source = await inspectKindeGuestTransferSource();
        await updateArchiveRecord<LocalEnvelope>('guest', current => {
            if (!current) throw new Error('Missing guest');
            return { ...current, revision: current.revision + 1,
                data: { ...current.data, profile: { ...current.data.profile, height: '188' } } };
        });
        const latest = await get(guestKey);
        await expect(reserveKindeGuestTransferIntent(source, 'login')).rejects.toThrow();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
        expect(await get(guestKey)).toBe(latest);
    });

    it('rejects a changed guest generation before recording an OAuth intent', async () => {
        const source = await inspectKindeGuestTransferSource();
        const before = await get(guestKey);
        localStorage.setItem(GUEST_SESSION_KEY, 'd'.repeat(32));
        await expect(reserveKindeGuestTransferIntent(source, 'login')).rejects.toThrow();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
        expect(await get(guestKey)).toBe(before);
    });

    it('never overwrites a malformed or unknown-version reservation', async () => {
        const source = await inspectKindeGuestTransferSource();
        const key = 'logbook:v2:guest:kinde-transfer-intent';
        const malformed = JSON.stringify({ version: 99, id: 'guest' });
        localStorage.setItem(key, malformed);
        await expect(reserveKindeGuestTransferIntent(source, 'register')).rejects.toThrow();
        expect(localStorage.getItem(key)).toBe(malformed);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
    });

    it('expires the authorization to resume, but permits explicit cancellation of the record', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const key = 'logbook:v2:guest:kinde-transfer-intent';
        localStorage.setItem(key, JSON.stringify({
            ...intent, startedAt: Date.now() - 25 * 60 * 60 * 1000,
        }));
        expect(() => readKindeGuestTransferIntentForOwnTab()).toThrow();
        await expect(revalidateKindeGuestTransferIntent(intent, source)).rejects.toThrow();
        await cancelKindeGuestTransferIntent(intent.id);
        expect(localStorage.getItem(key)).toBeNull();
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
    });

    it('preserves the guest ciphertext and restores the tab receipt if reserving fails', async () => {
        const source = await inspectKindeGuestTransferSource();
        const before = await get(guestKey);
        const key = 'logbook:v2:guest:kinde-transfer-intent';
        const original = localStorage;
        let failedWrites = 0;
        // The browser storage gateway uses the installed global Storage. Wrap
        // that boundary rather than spying on a prototype that jsdom bypasses.
        vi.stubGlobal('localStorage', {
            getItem: (name: string) => original.getItem(name),
            setItem: (name: string, value: string) => {
                if (name === key) {
                    failedWrites += 1;
                    throw new DOMException('Quota exhausted', 'QuotaExceededError');
                }
                original.setItem(name, value);
            },
            removeItem: (name: string) => original.removeItem(name),
            clear: () => original.clear(),
            key: (index: number) => original.key(index),
            get length() { return original.length; },
        } satisfies Storage);
        await expect(reserveKindeGuestTransferIntent(source, 'login')).rejects.toThrow();
        expect(failedWrites).toBe(1);
        expect(sessionStorage.getItem('logbook:kinde-guest-transfer-tab-intent')).toBeNull();
        expect(localStorage.getItem(key)).toBeNull();
        expect(await get(guestKey)).toBe(before);
    });

    it('rejects changes after reservation and keeps the original marker available', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        await updateArchiveRecord<LocalEnvelope>('guest', current => {
            if (!current) throw new Error('Missing guest');
            return { ...current, revision: current.revision + 1,
                data: { ...current.data, profile: { ...current.data.profile, height: '186' } } };
        });
        const newest = await get(guestKey);
        await expect(revalidateKindeGuestTransferIntent(intent, source)).rejects.toThrow();
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
        expect(await get(guestKey)).toBe(newest);
    });


    it('can explicitly retire a stranded reservation after losing sessionStorage, without touching business', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const original = await get(guestKey);
        sessionStorage.clear();
        expect(() => readKindeGuestTransferIntentForOwnTab()).toThrow();
        await abandonKindeGuestTransferIntentExplicitly(intent.id);
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
        expect(await get(guestKey)).toBe(original);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
        await expect(reserveKindeGuestTransferIntent(source, 'register')).resolves.toMatchObject({
            mode: 'register',
        });
    });

    it('does not let explicit recovery retire a new attempt or another guest generation', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const stored = localStorage.getItem('logbook:v2:guest:kinde-transfer-intent');
        await expect(abandonKindeGuestTransferIntentExplicitly('e'.repeat(32))).rejects.toThrow();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBe(stored);
        localStorage.setItem(GUEST_SESSION_KEY, 'a'.repeat(32));
        await expect(abandonKindeGuestTransferIntentExplicitly(intent.id)).rejects.toThrow();
        await expect(cancelKindeGuestTransferIntent(intent.id)).rejects.toThrow();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBe(stored);
    });

    it('fails closed on forged receipt fields or revoked guest consent', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const key = 'logbook:v2:guest:kinde-transfer-intent';
        const raw = localStorage.getItem(key)!;
        localStorage.setItem(key, JSON.stringify({ ...intent, boundUid: 'foreign-account' }));
        expect(() => readKindeGuestTransferIntentForOwnTab()).toThrow();
        await expect(abandonKindeGuestTransferIntentExplicitly(intent.id)).rejects.toThrow();
        localStorage.setItem(key, raw);
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        expect(() => readKindeGuestTransferIntentForOwnTab()).toThrow();
        await expect(revalidateKindeGuestTransferIntent(intent, source)).rejects.toThrow();
        expect(localStorage.getItem(key)).toBe(raw);
    });

});
