import 'fake-indexeddb/auto';
import { get, set } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
import { readLocal } from '../sync/localArchiveBootstrap';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { updateArchiveRecord, GuestKindeTransferFrozenError } from '../sync/secureArchiveRepository';
import { writeDeviceValue, readDeviceValueStrict, protectedDeviceKey } from '../sync/deviceStorage';
import { readGuestKindeSourceCiphertextDigest } from '../sync/guestKindeSourceCiphertext';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { lockAllVaults, requireUnlockedLocalKey } from '../sync/secureArchiveSession';
import { sealLocalJson } from '../sync/secureArchiveCipher';
import { useAppStore } from '../../store/useAppStore';
import { LEGAL_VERSIONS } from '../legalVersions';
import { KindeCandidateBoundaryError } from './kindeCandidateClient';
import { inspectStagedKindeGuestHandoff, retireStagedKindeGuestHandoffExplicitly, stageKindeGuestTransferHandoff } from './kindeCandidateGuestTransferHandoff';
import { inspectKindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import { abandonKindeGuestTransferIntentExplicitly, cancelKindeGuestTransferIntent, readKindeGuestTransferIntentForOwnTab, reserveKindeGuestTransferIntent } from './kindeCandidateGuestTransferIntent';
import { registerGuestTransferSourceFixture, seed, generation, guestKey } from './kindeCandidateGuestTransferSourceFixture';

registerGuestTransferSourceFixture();

describe('durable guest-only Kinde handoff observation (no account cutover)', () => {
    const UID = 'k_' + 'A'.repeat(43);
    const CSRF = 'A'.repeat(43);
    const cookie = () => '__Host-logbook_csrf=' + CSRF;
    const session = () => ({
        authenticated: true, uid: UID, emailVerified: true, fenceEpoch: 1,
        healthConsentRevision: 1,
    });
    const consent = () => ({
        uid: UID, status: 'active', revision: 1, fenceEpoch: 1,
        privacyVersion: LEGAL_VERSIONS.privacy,
        termsVersion: LEGAL_VERSIONS.terms,
        acceptedAt: '2026-11-15T10:00:00.000Z',
        observedAtMs: Date.parse('2026-11-15T10:00:00.000Z'),
    });
    const reply = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
        status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
    const trustedReads = () => {
        const routes = [
            '/api/auth/session', '/v1/consent/status', '/api/auth/session',
            '/api/auth/kinde/transfer/status',
        ];
        const responses = [
            reply(session()), reply(consent()), reply(session()),
            reply({ status: 'matched', uid: UID, fenceEpoch: 1 }),
        ];
        return vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
            const route = routes.shift();
            if (url !== route || !route || init?.method !== 'POST'
                || init.credentials !== 'same-origin' || init.cache !== 'no-store'
                || init.redirect !== 'error' || init.body !== undefined) {
                throw new Error('Unexpected non-read-only Kinde request');
            }
            return responses.shift()!;
        });
    };
    const prepare = async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        return { source, intent };
    };
    const stage = async () => {
        const { source, intent } = await prepare();
        const send = trustedReads();
        const record = await stageKindeGuestTransferHandoff({
            source, intent, send, browserCookies: cookie, stillCurrent: () => true,
        });
        expect(send).toHaveBeenCalledTimes(4);
        return { source, intent, record };
    };


    it('rejects device-only drafts before escrow preparation, preserving their AEAD bytes', async () => {
        const name = 'draft:buffered:guest-field';
        writeDeviceValue(name, 'pending-value', 'guest');
        const sealedKey = protectedDeviceKey(name, 'guest');
        const original = localStorage.getItem(sealedKey);
        expect(original).toMatch(/^tlb-sealed:v1:/);
        await expect(inspectKindeGuestTransferSource()).rejects.toThrow(/Hai un allenamento o una bozza ancora aperti/);
        expect(localStorage.getItem(sealedKey)).toBe(original);
        expect(readDeviceValueStrict(name, 'guest')).toBe('pending-value');
        writeDeviceValue(name, null, 'guest');
        await expect(inspectKindeGuestTransferSource()).resolves.toMatchObject({
            kind: 'source-observed',
        });
    });

    it('rejects synchronous draft writes from other tabs after registration is reserved', async () => {
        const name = 'draft:buffered:guest-field';
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'register');
        const sealedKey = protectedDeviceKey(name, 'guest');
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        // A new JS realm can reopen the same guest vault without adopting
        // the tab receipt: the shared denial must still be in force.
        lockAllVaults();
        await createAndMigrateVault('guest');
        expect(() => writeDeviceValue(name, 'foreign-tab-edit', 'guest'))
            .toThrow(GuestKindeTransferFrozenError);
        expect(() => writeDeviceValue(name, null, 'guest'))
            .toThrow(GuestKindeTransferFrozenError);
        expect(localStorage.getItem(sealedKey)).toBeNull();
        await abandonKindeGuestTransferIntentExplicitly(intent.id);
        writeDeviceValue(name, 'editable-after-cancel', 'guest');
        expect(readDeviceValueStrict(name, 'guest')).toBe('editable-after-cancel');
    });

    it('blocks optimistic domain edits from another current-version tab after reservation', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'register');
        const sealed = await get(guestKey);
        const snapshot = useAppStore.getState().userData;
        await expect(useAppStore.getState().dispatchDomainOperation({
            type: 'profile.patch', patch: { height: '194' },
        })).rejects.toBeInstanceOf(GuestKindeTransferFrozenError);
        expect(useAppStore.getState().userData).toEqual(snapshot);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
        expect(await get(guestKey)).toBe(sealed);
    });

    it('does not optimistically replace a guest snapshot while a transfer reservation exists', async () => {
        const source = await inspectKindeGuestTransferSource();
        await reserveKindeGuestTransferIntent(source, 'register');
        const sealed = await get(guestKey);
        const snapshot = useAppStore.getState().userData;
        useAppStore.getState().setUserData({
            ...snapshot!, profile: { ...snapshot!.profile, height: '199' },
        });
        expect(useAppStore.getState().userData).toEqual(snapshot);
        expect(useAppStore.getState().localPersistenceBlocked).toBe(true);
        expect(useAppStore.getState().saveError).toMatch(/stai creando un account/);
        expect(await get(guestKey)).toBe(sealed);
    });

    it('never unfreezes device drafts by cancelling a reservation with an existing encrypted handoff', async () => {
        const { intent, record } = await stage();
        const name = 'draft:measurement:2026-12-03';
        await expect(cancelKindeGuestTransferIntent(intent.id)).rejects.toThrow(/ritira prima il marker/);
        await expect(abandonKindeGuestTransferIntentExplicitly(intent.id))
            .rejects.toThrow(/Impossibile verificare l’archivio/);
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
        expect(() => writeDeviceValue(name, 'unsynced', 'guest'))
            .toThrow(GuestKindeTransferFrozenError);
        await retireStagedKindeGuestHandoffExplicitly(record.intentId);
        await cancelKindeGuestTransferIntent(intent.id);
        writeDeviceValue(name, 'editable-after-safe-retirement', 'guest');
        expect(readDeviceValueStrict(name, 'guest')).toBe('editable-after-safe-retirement');
    });

    it('rejects login-mode guest handoff before Auth I/O or encrypted writes', async () => {
        const source = await inspectKindeGuestTransferSource();
        const intent = await reserveKindeGuestTransferIntent(source, 'login');
        const original = await get(guestKey);
        const send = trustedReads();
        await expect(stageKindeGuestTransferHandoff({
            source, intent, send, browserCookies: cookie, stillCurrent: () => true,
        })).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
        expect(send).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(original);
        expect((await readLocal('guest'))?.guestKindeHandoff).toBeUndefined();
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
    });

    it('persists a consent-fenced marker in authenticated guest ciphertext, never in the account', async () => {
        const initial = await get(guestKey);
        const { source, intent, record } = await stage();
        expect(record).toMatchObject({
            format: 1, intentId: intent.id, guestGeneration: generation,
            sourceRevision: source.witness.sourceRevision,
            stagedRevision: source.witness.sourceRevision + 1,
            sourceDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
            targetUid: UID, fenceEpoch: 1, consentRevision: 1,
        });
        const saved = await readLocal('guest');
        expect(saved?.guestKindeHandoff).toEqual(record);
        expect(saved?.data).toEqual(seed());
        expect(saved?.pending).toEqual([]);
        expect(saved?.actorSeq).toBe(0);
        expect(saved?.revision).toBe(1);
        const ciphertext = await get(guestKey);
        expect(ciphertext).not.toBe(initial);
        expect(typeof ciphertext).toBe('string');
        expect(ciphertext).toMatch(/^tlb-sealed:v1:/);
        expect(ciphertext).not.toContain(UID);
        expect(ciphertext).not.toContain(intent.id);
        expect(await get('logbook:v2:user:' + UID)).toBeUndefined();
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(readKindeGuestTransferIntentForOwnTab()).toEqual(intent);
        await expect(inspectStagedKindeGuestHandoff()).resolves.toEqual({
            kind: 'staged', source: 'intact', record,
        });
        await expect(inspectKindeGuestTransferSource()).rejects.toThrow(/Hai un allenamento o una bozza ancora aperti/);
        expect(await get(guestKey)).toBe(ciphertext);
    });

    it('rejects a guest ciphertext replaced while its real SHA-256 is in flight', async () => {
        const original = await get<string>(guestKey);
        const guest = (await readLocal('guest'))!;
        const replacement = sealLocalJson(requireUnlockedLocalKey('guest'), 'guest', guestKey, {
            ...guest, revision: guest.revision + 1,
            data: { ...guest.data, profile: { ...guest.data.profile, height: '190' } },
        });
        expect(replacement).not.toBe(original);
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        const proof = vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (algorithm, bytes) => {
            const result = await digest(algorithm, bytes);
            await set(guestKey, replacement);
            return result;
        });
        await expect(readGuestKindeSourceCiphertextDigest()).rejects.toThrow(/Sorgente guest cambiata/);
        expect(proof).toHaveBeenCalledOnce();
        expect(await get(guestKey)).toBe(replacement);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('190');
    });

    it('refuses late legacy-tab device bytes even when the sealed IDB handoff is unchanged', async () => {
        const { record } = await stage();
        const original = await get(guestKey);
        const lateKey = 'logbook:v2:guest:sealed:draft:buffered:late-legacy-tab';
        localStorage.setItem(lateKey, 'tlb-sealed:v1:unverified-independent-copy');
        // A same-origin old tab can bypass the new synchronous deny-only
        // guard. The separate device inventory must still block import.
        await expect(readGuestKindeSourceCiphertextDigest())
            .rejects.toThrow(/Hai un allenamento o una bozza ancora aperti/);
        expect(await get(guestKey)).toBe(original);
        expect(localStorage.getItem(lateKey)).toBe('tlb-sealed:v1:unverified-independent-copy');
        await expect(inspectStagedKindeGuestHandoff()).resolves.toEqual({
            kind: 'staged', source: 'intact', record,
        });
        // The intact IDB witness alone is deliberately not an import grant.
    });

    it('recovers the exact sealed marker after destroying the in-memory key grant', async () => {
        const { record } = await stage();
        const stored = await get(guestKey);
        sessionStorage.clear(); // A browser restart can lose the OAuth tab receipt.
        lockAllVaults();
        await createAndMigrateVault('guest');
        await expect(inspectStagedKindeGuestHandoff()).resolves.toEqual({
            kind: 'staged', source: 'intact', record,
        });
        expect(await get(guestKey)).toBe(stored);
    });

    it('fences business edits across independent IndexedDB writers once the handoff is durable', async () => {
        const { record } = await stage();
        const ciphertext = await get(guestKey);
        const attempted = await Promise.allSettled([
            updateArchiveRecord<LocalEnvelope>('guest', current => {
                if (!current) throw new Error('Missing guest');
                return { ...current, revision: current.revision + 1,
                    data: { ...current.data, profile: { ...current.data.profile, height: '188' } } };
            }),
            updateArchiveRecord<LocalEnvelope>('guest', current => {
                if (!current) throw new Error('Missing guest');
                return { ...current, data: { ...current.data, profile: { ...current.data.profile, height: '189' } } };
            }),
        ]);
        for (const result of attempted) {
            expect(result.status).toBe('rejected');
            if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(GuestKindeTransferFrozenError);
        }
        expect(await get(guestKey)).toBe(ciphertext);
        expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
        await expect(inspectStagedKindeGuestHandoff()).resolves.toEqual({
            kind: 'staged', source: 'intact', record,
        });
    });

    it('rejects marker retirement from an ordinary writer without an explicit cancellation witness', async () => {
        const { record } = await stage();
        const ciphertext = await get(guestKey);
        await expect(updateArchiveRecord<LocalEnvelope>('guest', current => {
            if (!current) throw new Error('Missing guest');
            return { ...current, revision: current.revision + 1, guestKindeHandoff: undefined };
        })).rejects.toBeInstanceOf(GuestKindeTransferFrozenError);
        expect(await get(guestKey)).toBe(ciphertext);
        expect((await readLocal('guest'))?.guestKindeHandoff).toEqual(record);
    });

    it.each(['business', 'metadata'] as const)(
        'rejects %s mutation of the input before a forged handoff retirement',
        async kind => {
            const { record } = await stage();
            const ciphertext = await get(guestKey);
            await expect(updateArchiveRecord<LocalEnvelope>('guest', current => {
                if (!current) throw new Error('Missing guest');
                // A callback may mutate the decrypted input before returning
                // a distinct record: the fence must compare against pre-callback bytes.
                if (kind === 'business') {
                    if (!current.data.profile) throw new Error('Missing profile');
                    current.data.profile.height = '999';
                } else {
                    current.closedWorkoutIds = ['late-writer'];
                }
                return { ...current, revision: current.revision + 1, guestKindeHandoff: undefined };
            }, { guestHandoffRetirementIntentId: record.intentId }))
                .rejects.toBeInstanceOf(GuestKindeTransferFrozenError);
            expect(await get(guestKey)).toBe(ciphertext);
            expect((await readLocal('guest'))?.data.profile?.height).toBe('183');
            await expect(inspectStagedKindeGuestHandoff()).resolves.toEqual({
                kind: 'staged', source: 'intact', record,
            });
        },
    );

    it('keeps unchanged guest ciphertext for an identity no-op while handoff is staged', async () => {
        const { record } = await stage();
        const ciphertext = await get(guestKey);
        await expect(updateArchiveRecord<LocalEnvelope>('guest', current => current))
            .resolves.toBeUndefined();
        expect(await get(guestKey)).toBe(ciphertext);
        expect((await readLocal('guest'))?.guestKindeHandoff).toEqual(record);
    });

    it('blocks metadata-only writes during a handoff without tampering with its ciphertext', async () => {
        const { record } = await stage();
        const ciphertext = await get(guestKey);
        await expect(updateArchiveRecord<LocalEnvelope>('guest', current => {
            if (!current) throw new Error('Missing guest');
            return { ...current, closedWorkoutIds: ['closed-after-preparation'] };
        })).rejects.toBeInstanceOf(GuestKindeTransferFrozenError);
        expect((await readLocal('guest'))?.revision).toBe(record.stagedRevision);
        expect(await get(guestKey)).toBe(ciphertext);
    });

    it('cancels the encrypted handoff explicitly without deleting guest data or journal', async () => {
        const { record } = await stage();
        const data = (await readLocal('guest'))?.data;
        sessionStorage.removeItem('logbook:kinde-guest-transfer-tab-intent');
        await expect(retireStagedKindeGuestHandoffExplicitly('f'.repeat(32))).rejects.toThrow();
        expect((await readLocal('guest'))?.guestKindeHandoff).toEqual(record);
        await retireStagedKindeGuestHandoffExplicitly(record.intentId);
        const local = await readLocal('guest');
        expect(local?.guestKindeHandoff).toBeUndefined();
        expect(local?.revision).toBe(2);
        expect(local?.data).toEqual(data);
        expect(local?.pending).toEqual([]);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(await get('logbook:v2:user:' + UID)).toBeUndefined();
        await updateArchiveRecord<LocalEnvelope>('guest', current => {
            if (!current) throw new Error('Missing record after cancel');
            return { ...current, revision: current.revision + 1,
                data: { ...current.data, profile: { ...current.data.profile, height: '190' } } };
        });
        expect((await readLocal('guest'))?.data.profile?.height).toBe('190');
    });

    it('rejects malformed or forged persisted handoff metadata without rewriting ciphertext', async () => {
        await stage();
        // Inject authenticated but malformed ciphertext below the repository
        // barrier: a production writer is forbidden to mutate a staged handoff.
        const current = (await readLocal('guest'))!;
        await set(guestKey, sealLocalJson(requireUnlockedLocalKey('guest'),
            'guest', guestKey, { ...current, guestKindeHandoff: {
                ...current.guestKindeHandoff!, targetUid: 'guest', fenceEpoch: 0,
            } }));
        const stored = await get(guestKey);
        await expect(readLocal('guest')).rejects.toThrow(/guest non valida/);
        await expect(inspectStagedKindeGuestHandoff()).rejects.toThrow();
        expect(await get(guestKey)).toBe(stored);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
    });

    it('rejects a rounded MAX_SAFE_INTEGER staged revision without rewriting ciphertext', async () => {
        await stage();
        const current = (await readLocal('guest'))!;
        await set(guestKey, sealLocalJson(requireUnlockedLocalKey('guest'),
            'guest', guestKey, { ...current, revision: Number.MAX_SAFE_INTEGER,
                guestKindeHandoff: {
                    ...current.guestKindeHandoff!,
                    sourceRevision: Number.MAX_SAFE_INTEGER,
                    stagedRevision: Number.MAX_SAFE_INTEGER,
                } }));
        const retained = await get(guestKey);
        await expect(readLocal('guest')).rejects.toThrow(/guest non valida/);
        expect(await get(guestKey)).toBe(retained);
    });

    it('never stages without independent account consent and a matching Worker witness', async () => {
        const { source, intent } = await prepare();
        const before = await get(guestKey);
        for (const failedResponse of [
            [reply(session()), reply({ uid: UID, status: 'unregistered', revision: 0, fenceEpoch: 1 }), reply(session())],
            [reply(session()), reply(consent()), reply(session()), reply({ error: 'not-matched' }, 409)],
        ]) {
            const replies = [...failedResponse];
            const send = vi.fn<typeof fetch>().mockImplementation(async () => replies.shift()!);
            await expect(stageKindeGuestTransferHandoff({
                source, intent, stillCurrent: () => true, browserCookies: cookie, send,
            })).rejects.toThrow();
        }
        expect(await get(guestKey)).toBe(before);
        expect((await readLocal('guest'))?.guestKindeHandoff).toBeUndefined();
    });

    it('fences account cookie changes and concurrent guest updates before the IDB write', async () => {
        for (const kind of ['cookie', 'guest'] as const) {
            const { source, intent } = await prepare();
            let observedCookie = cookie();
            const routes = [
                '/api/auth/session', '/v1/consent/status', '/api/auth/session',
                '/api/auth/kinde/transfer/status',
            ];
            const responses = [
                reply(session()), reply(consent()), reply(session()),
                reply({ status: 'matched', uid: UID, fenceEpoch: 1 }),
            ];
            const send = vi.fn<typeof fetch>().mockImplementation(async (url) => {
                if (url !== routes.shift()) throw new Error('Unexpected route');
                const response = responses.shift()!;
                if (kind === 'cookie') observedCookie = '__Host-logbook_csrf=' + 'B'.repeat(43);
                if (kind === 'guest') {
                    await updateArchiveRecord<LocalEnvelope>('guest', current => {
                        if (!current) throw new Error('Missing guest');
                        return { ...current, revision: current.revision + 1,
                            data: { ...current.data, profile: { ...current.data.profile, height: '189' } } };
                    });
                }
                return response;
            });
            const before = await get(guestKey);
            await expect(stageKindeGuestTransferHandoff({
                source, intent, stillCurrent: () => true,
                browserCookies: () => observedCookie, send,
            })).rejects.toThrow();
            expect((await readLocal('guest'))?.guestKindeHandoff).toBeUndefined();
            if (kind === 'cookie') expect(await get(guestKey)).toBe(before);
            await cancelKindeGuestTransferIntent(intent.id);
        }
    });

    it('keeps the staged ciphertext but locks guest reads after an unauthorized owner switch', async () => {
        await stage();
        const saved = await get(guestKey);
        localStorage.setItem('logbook_is_guest', 'false');
        await expect(inspectStagedKindeGuestHandoff()).rejects.toThrow();
        expect(await get(guestKey)).toBe(saved);
        expect(await get('logbook:v2:user:' + UID)).toBeUndefined();
    });
});
