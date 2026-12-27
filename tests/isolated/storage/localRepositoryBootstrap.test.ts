import 'fake-indexeddb/auto';
import { del, get, set } from 'idb-keyval';
import { describe, expect, it } from 'vitest';
import { getArchiveRecord, updateArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';
import { LocalCiphertextError } from '../../../src/lib/sync/secureArchiveCipher';
import { commitLocal, commitDomainOperations, initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import {
    CURRENT_DATA_SCHEMA, CURRENT_LOCAL_ENVELOPE, CURRENT_SYNC_PROTOCOL,
    FutureVersionError, LegacyVersionError,
} from '../../../src/lib/schemaEvolution';
import { installLocalRepositoryFixture, data, prepareOwnerVault, prepareGuestVault } from './localRepositoryFixture';

describe('durable owner-scoped journal: bootstrap and version fences', () => {
    installLocalRepositoryFixture();

    it('allows reversible local scalar normalization without blocking subsequent journal writes', async () => {
        await prepareOwnerVault('user:a');
        const initial = data(170);
        await initializeLocal('user:a', initial);
        const record = (await readLocal('user:a'))!;
        await updateArchiveRecord<unknown>('user:a', () => ({
            ...record,
            data: { ...record.data, profile: { ...record.data.profile, height: 170 } },
            baseline: { ...record.baseline, profile: { ...record.baseline.profile, height: 170 } },
        }));
        const normalized = (await readLocal('user:a'))!;
        expect(normalized.data.profile?.height).toBe('170');
        expect(normalized.baseline.profile?.height).toBe('170');
        await commitDomainOperations('user:a', { type: 'profile.patch', patch: { height: '171' } }, normalized.data);
        const changed = (await readLocal('user:a'))!;
        expect(changed.data.profile?.height).toBe('171');
        expect(changed.revision).toBeGreaterThan(0);
    });

    it('writes independent current envelope/data/sync versions', async () => {
        await prepareOwnerVault('user:a');
        await initializeLocal('a', data(170));
        expect(await readLocal('a')).toMatchObject({
            version: CURRENT_LOCAL_ENVELOPE,
            dataSchemaVersion: CURRENT_DATA_SCHEMA,
            syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
            owner: 'user:a',
        });
    });

    it('does not overwrite a guest envelope that appeared after a stale bootstrap read', async () => {
        await prepareGuestVault();
        const initial = data(170);
        // Tab A observed absence, but tab B initialized and committed first.
        expect(await readLocal('guest')).toBeUndefined();
        await initializeLocal('guest', initial);
        await commitLocal('guest', data(180), initial);
        const durable = await readLocal('guest');
        expect(durable?.pending).toEqual([]);
        await initializeLocal('guest', data(160));
        expect((await readLocal('guest'))?.data.profile?.height).toBe('180');
        expect((await readLocal('guest'))?.revision).toBe(durable?.revision);
    });

    it('keeps an existing commit and owner metadata unchanged during competing bootstrap', async () => {
        await prepareOwnerVault('user:a');
        const initial = data(170);
        await initializeLocal('user:a', initial, ['2026-09']);
        await commitLocal('user:a', data(171), initial);
        const durable = await readLocal('user:a');
        expect(durable?.revision).toBeGreaterThan(0);

        await initializeLocal('user:a', data(199), ['2026-10']);
        expect(await readLocal('user:a')).toEqual(durable);
    });

    it('rejects a stale bootstrap guard even when the owner envelope already exists', async () => {
        await prepareOwnerVault('user:a');
        await initializeLocal('user:a', data(170));
        const before = await readLocal('user:a');
        let checks = 0;

        await expect(initializeLocal('user:a', data(190), undefined, () => {
            checks++;
            return false;
        })).rejects.toThrow('Inizializzazione locale invalidata dal cambio sessione');
        expect(checks).toBe(1);
        expect(await readLocal('user:a')).toEqual(before);
    });

    it('preserves an already-acknowledged authenticated envelope during bootstrap', async () => {
        await prepareOwnerVault('user:a');
        await initializeLocal('user:a', data(170));
        await initializeLocal('user:a', data(190));
        expect((await readLocal('user:a'))?.data.profile?.height).toBe('170');
    });

    it('rejects a stale initialization after logout rather than recreating its envelope', async () => {
        await prepareGuestVault();
        await initializeLocal('guest', data(170), undefined, () => true);
        await del('logbook:v2:guest');
        await expect(initializeLocal('guest', data(190), undefined, () => false))
            .rejects.toThrow('invalidata');
        expect(await readLocal('guest')).toBeUndefined();
    });

    it('rejects a stale snapshot commit after deletion without recreating the envelope', async () => {
        await prepareOwnerVault('user:a');
        await initializeLocal('user:a', data(170));
        await del('logbook:v2:user:a');
        await expect(commitLocal('user:a', data(180), data(170), () => false))
            .rejects.toThrow('Commit locale invalidato dal cambio sessione');
        expect(await readLocal('user:a')).toBeUndefined();
    });

    it('rejects a stale snapshot commit atomically without changing an existing pending journal', async () => {
        await prepareOwnerVault('user:a');
        const original = data(170);
        await initializeLocal('user:a', original);
        await commitLocal('user:a', data(171), original);
        const before = await readLocal('user:a');
        let guardCalls = 0;

        await expect(commitLocal('user:a', data(172), data(171), () => {
            guardCalls++;
            return false;
        })).rejects.toThrow('Commit locale invalidato dal cambio sessione');

        expect(guardCalls).toBe(1);
        expect(await readLocal('user:a')).toEqual(before);
    });

    it.each([null, false, 0, ''])(
        'rejects an unsealed invalid archive (%j) without replacing its bytes',
        async stored => {
            await prepareOwnerVault('user:a');
            const key = 'logbook:v2:user:a';
            await set(key, stored);

            await expect(readLocal('a')).rejects.toBeInstanceOf(LocalCiphertextError);
            await expect(initializeLocal('a', data(170))).rejects.toBeInstanceOf(LocalCiphertextError);
            await expect(commitLocal('a', data(180), data(170))).rejects.toBeInstanceOf(LocalCiphertextError);

            // An active vault must never silently adopt or overwrite unsealed bytes.
            expect(await get(key)).toEqual(stored);
        },
    );

    it('rejects pre-M1 and future local envelopes without rewriting their bytes', async () => {
        await prepareOwnerVault('user:a');
        const key = 'logbook:v2:user:a';
        await updateArchiveRecord<any>('user:a', () => ({ owner: 'user:a', version: 3 }));
        const legacyCiphertext = await get<string>(key);
        await expect(readLocal('a')).rejects.toThrow(LegacyVersionError);
        expect(await get(key)).toBe(legacyCiphertext);

        await updateArchiveRecord<any>('user:a', () => ({
            owner: 'user:a', version: CURRENT_LOCAL_ENVELOPE + 1,
        }));
        const futureCiphertext = await get<string>(key);
        await expect(readLocal('a')).rejects.toThrow(FutureVersionError);
        expect(await get(key)).toBe(futureCiphertext);
    });

    it('rejects a pre-launch protocol local envelope without rewriting its bytes', async () => {
        await prepareOwnerVault('user:a');
        const payload = data(170);
        const legacy = {
            version: CURRENT_LOCAL_ENVELOPE,
            dataSchemaVersion: CURRENT_DATA_SCHEMA,
            syncProtocolVersion: 1,
            owner: 'user:a',
            actorId: 'actor-a',
            actorSeq: 1,
            clock: { 'actor-a': 1 },
            data: payload,
            baseline: payload,
            completeMonths: [],
            pending: [],
            syncMetaByDocument: {},
            revision: 1,
        };
        await updateArchiveRecord<any>('user:a', () => legacy);
        const sealed = await get<string>('logbook:v2:user:a');
        await expect(readLocal('a')).rejects.toThrow(LegacyVersionError);
        expect(await get('logbook:v2:user:a')).toBe(sealed);
    });


    it.each([
        ['pending', [1]], ['pending', {}], ['syncMetaByDocument', []], ['clock', { other: -1 }], ['actorSeq', 3],
    ])('rejects a malformed %s field without overwriting encrypted evidence', async (field, value) => {
        await prepareOwnerVault('user:a');
        await initializeLocal('a', data(170));
        const clean = await readLocal('a');
        await updateArchiveRecord<any>('user:a', () => ({ ...clean, [field]: value }));
        const key = 'logbook:v2:user:a';
        const original = await get<string>(key);
        await expect(readLocal('a')).rejects.toThrow();
        await expect(commitLocal('a', data(171), data(170))).rejects.toThrow();
        expect(await get<string>(key)).toBe(original);
    });

    it('opens an archive saved by the previous versions with everything it contains', async () => {
        await prepareOwnerVault('user:a');
        const payload = data(170);
        const clock = { 'actor-a': 4 };
        await updateArchiveRecord<any>('user:a', () => ({
            version: CURRENT_LOCAL_ENVELOPE, dataSchemaVersion: CURRENT_DATA_SCHEMA, syncProtocolVersion: CURRENT_SYNC_PROTOCOL,
            owner: 'user:a', actorId: 'actor-a', actorSeq: 4, clock, data: payload, baseline: data(160),
            completeMonths: ['2026-09'], syncMetaByDocument: {}, revision: 4, closedWorkoutIds: ['w-closed'],
            pending: [{ docPath: '', path: ['profile', 'height'], isDelete: false, value: '170', actorId: 'actor-a', seq: 4, clock }],
        }));
        expect((await readLocal('a'))?.data).toEqual(payload);
        await commitLocal('a', data(171), payload);
        expect(await readLocal('a')).toMatchObject({
            data: { profile: { height: '171' } }, actorId: 'actor-a', actorSeq: 4, clock,
            completeMonths: ['2026-09'], revision: 5, closedWorkoutIds: ['w-closed'], pending: [],
        });
    });
});
