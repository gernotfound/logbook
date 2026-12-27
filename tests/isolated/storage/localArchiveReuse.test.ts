import 'fake-indexeddb/auto';
import { get, set } from 'idb-keyval';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserDataSchema } from '../../../src/lib/schema';
import type { UserData } from '../../../src/types';
import * as cipher from '../../../src/lib/sync/secureArchiveCipher';
import { getArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';
import { lockAllVaults, requireUnlockedLocalKey, unlockVaultForOwner } from '../../../src/lib/sync/secureArchiveSession';
import { commitDomainOperations, commitLocal, initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { data, installLocalRepositoryFixture, prepareOwnerVault } from './localRepositoryFixture';

const owner = 'user:a';
const storageKey = 'logbook:v2:' + owner;
const steps = (date: string, value: number) => ({
    type: 'activity-steps.set' as const, date, steps: value, source: 'manual' as const, capturedAt: 1,
});
const openings = () => vi.spyOn(cipher, 'openLocalJson');

describe('reuse of the verified local archive', () => {
    installLocalRepositoryFixture();
    afterEach(() => vi.restoreAllMocks());

    it('saves and confirms without opening again the bytes this tab already verified', async () => {
        await prepareOwnerVault(owner);
        await initializeLocal(owner, data(170));
        const opened = openings();
        await commitDomainOperations(owner, steps('2026-10-09', 9000), data(170));
        const confirmed = await readLocal(owner);
        expect(opened).not.toHaveBeenCalled();
        // Independent proof: what the disk really holds is what was confirmed.
        expect(await getArchiveRecord(owner)).toEqual(confirmed);
        expect(confirmed?.data.nutrition?.['2026-10-09'].steps).toBe(9000);
        expect(confirmed?.revision).toBe(1);
    });

    it('keeps the order and every change of writes started together', async () => {
        await prepareOwnerVault(owner);
        const initial = UserDataSchema.parse({}) as unknown as UserData;
        await initializeLocal(owner, initial);
        const values = Array.from({ length: 12 }, (_, index) => index + 1);
        await Promise.all(values.map(value => commitDomainOperations(owner, [
            steps('2026-10-09', value), steps(`2026-11-${String(value).padStart(2, '0')}`, value),
        ], initial)));
        const saved = await readLocal(owner);
        expect(saved?.revision).toBe(values.length);
        expect(saved?.data.nutrition?.['2026-10-09'].steps).toBe(12);
        expect(values.map(value => saved?.data.nutrition?.[`2026-11-${String(value).padStart(2, '0')}`]?.steps)).toEqual(values);
    });

    it('opens and validates again the bytes written by another tab', async () => {
        await prepareOwnerVault(owner);
        await initializeLocal(owner, data(170));
        const record = await getArchiveRecord<Record<string, unknown>>(owner);
        const elsewhere = { ...record, data: { ...data(170), profile: { height: '181' } }, revision: 5 };
        await set(storageKey, cipher.sealLocalJson(requireUnlockedLocalKey(owner), owner, storageKey, elsewhere));
        expect((await readLocal(owner))?.data.profile?.height).toBe('181');

        await set(storageKey, cipher.sealLocalJson(requireUnlockedLocalKey(owner), owner, storageKey, { ...elsewhere, revision: 6 }));
        await commitDomainOperations(owner, steps('2026-10-09', 9000), data(170));
        const merged = await readLocal(owner);
        expect(merged?.revision).toBe(7);
        expect(merged?.data.profile?.height).toBe('181');
        expect(merged?.data.nutrition?.['2026-10-09'].steps).toBe(9000);
    });

    it.each([
        ['tampered', (raw: string) => raw.slice(0, -4) + (raw.endsWith('AAAA') ? 'BBBB' : 'AAAA')],
        ['invalid', () => cipher.sealLocalJson(requireUnlockedLocalKey(owner), owner, storageKey, { version: 5 })],
    ])('never answers with the kept copy for a %s record', async (_name, replace) => {
        await prepareOwnerVault(owner);
        await initializeLocal(owner, data(170));
        await readLocal(owner);
        const bad = replace(await get<string>(storageKey) as string);
        await set(storageKey, bad);
        await expect(readLocal(owner)).rejects.toThrow();
        await expect(commitDomainOperations(owner, steps('2026-10-09', 1), data(170))).rejects.toThrow();
        await expect(commitLocal(owner, data(175), data(170))).rejects.toThrow();
        expect(await get(storageKey)).toBe(bad);
    });

    it('does not survive a missing record or a locked vault', async () => {
        await prepareOwnerVault(owner);
        await initializeLocal(owner, data(170));
        const sealed = await get(storageKey);
        lockAllVaults();
        await expect(readLocal(owner)).rejects.toThrow();
        await unlockVaultForOwner(owner);
        const opened = openings();
        await readLocal(owner);
        expect(opened).toHaveBeenCalledOnce();
        await set(storageKey, undefined);
        expect(await readLocal(owner)).toBeUndefined();
        await set(storageKey, sealed);
    });

    it('hands out copies: editing a result cannot reach the next reading or save', async () => {
        await prepareOwnerVault(owner);
        await initializeLocal(owner, data(170));
        const first = await readLocal(owner);
        first!.data.profile!.height = '999';
        expect((await readLocal(owner))?.data.profile?.height).toBe('170');
        const committed = await commitDomainOperations(owner, steps('2026-10-09', 1), data(170));
        committed.data.nutrition!['2026-10-09'].steps = 5;
        expect((await readLocal(owner))?.data.nutrition?.['2026-10-09'].steps).toBe(1);
    });
});
