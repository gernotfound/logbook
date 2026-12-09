import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../fixtures/firebaseReplica/firebase', () => {
    throw Error('Kinde realm must not load Firebase');
});
const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({
    getCachedCatalog: catalogSource.read,
}));
import { get } from 'idb-keyval';
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { openKindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { KindeCandidateBoundaryError } from '../../../src/lib/auth/kindeCandidateClient';
import { isVaultUnlocked, unlockVaultForOwner } from '../../../src/lib/sync/secureArchiveSession';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';
import { readDeviceValueStrict } from '../../../src/lib/sync/deviceStorageRead';
import { requiredUpdateRecoveryRegistry } from '../../../src/lib/sync/requiredUpdateRecovery';
import { registerKindeCandidateFitnessRealmTestSetup, uid, owner, expected, witnessNamePrefix, witnessKeyPrefix, datedWitnessKeys, catalog, browser } from './kindeCandidateFitnessRealmFixture';

let online: boolean;
registerKindeCandidateFitnessRealmTestSetup(catalogSource, () => online, () => { online = true; });

describe('Kinde fitness realm: durable drafts for exercise and routine editors', () => {
    it('keeps the independent copy after a failed canonical write and blocks save and reload', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const date = '2026-10-12';
        const slot = protectedDeviceKey('draft:activity-steps:' + date, owner);
        try {
            await fixture.consent(uid);
            const realm = await openKindeCandidateFitnessRealm({ ...browser(fixture), expected });
            try {
                const draft = await realm.openStepsDraft(date);
                const store = localStorage.setItem.bind(localStorage);
                const write = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
                    if (key === slot) throw new DOMException('Quota exceeded', 'QuotaExceededError');
                    store(key, value);
                });
                try { expect(() => draft.write('8124')).toThrow(); }
                finally { write.mockRestore(); }
                const [key] = datedWitnessKeys();
                const witness = localStorage.getItem(key);
                expect(witness).toMatch(/^tlb-sealed:v1:/);
                expect(localStorage.getItem(slot)).toBeNull();
                const grant = await unlockVaultForOwner(owner);
                try {
                    const name = witnessNamePrefix + key.slice(witnessKeyPrefix.length);
                    const raw = readDeviceValueStrict(name, owner);
                    expect(JSON.parse(raw!)).toMatchObject({
                        owner, consentRevision: 1, draftName: 'draft:activity-steps:' + date, values: { steps: '8124' },
                    });
                } finally { grant.release(); }
                expect(() => requiredUpdateRecoveryRegistry.captureAll()).toThrow();
                await expect(realm.saveStepsDraft(draft)).rejects.toThrow();
                expect(fixture.count('sync_receipts', uid)).toBe(0);
                expect(localStorage.getItem(key)).toBe(witness);
            } finally { realm.close(); }
        } finally { fixture.close(); }
    });

    it('saves an exercise without consuming the routine draft and opens both with separate device locks', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            const routine = await realm.openRoutineDraft();
            const exercise = await realm.openExerciseDraft();
            routine.write({ name: 'Scheda ancora in bozza', exercises: [] });
            exercise.write({ ...exercise.initial.values, name: 'Esercizio salvato', notes: 'Setup cifrato' });
            const routineSlot = protectedDeviceKey('draft_routine', owner);
            const exerciseSlot = protectedDeviceKey('draft_exercise', owner);
            const before = localStorage.getItem(routineSlot);
            expect(before).toMatch(/^tlb-sealed:v1:/);
            expect(localStorage.getItem(exerciseSlot)).toMatch(/^tlb-sealed:v1:/);
            expect(isVaultUnlocked(owner)).toBe(false);
            await expect(realm.saveExerciseDraft(exercise))
                .resolves.toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
            expect(localStorage.getItem(exerciseSlot)).toBeNull();
            expect(localStorage.getItem(routineSlot)).toBe(before);
            expect(() => routine.write({ name: 'Editor precedente', exercises: [] })).toThrow();
            const recovered = await realm.openRoutineDraft();
            expect(recovered.initial.name).toBe('Scheda ancora in bozza');
            expect(realm.snapshot()?.data.library).toMatchObject([{ name: 'Esercizio salvato', notes: 'Setup cifrato' }]);
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            realm.close();
        } finally { fixture.close(); }
    });

    it('rejects deletion when another realm adds a routine reference after the confirmation snapshot', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const first = await openKindeCandidateFitnessRealm({ ...client, expected });
            const id = 'exercise-confirmed-earlier';
            await first.submit({ type: 'exercise.upsert', exercise: { id, name: 'Esercizio da conservare', setsCount: 3, sets: [] } });
            const second = await openKindeCandidateFitnessRealm({ ...client, expected });
            expect(first.snapshot()?.data.routines ?? []).toEqual([]);
            await second.submit({
                type: 'routine.create', routine: { id: 'new-reference', name: 'Nuova scheda', exercises: [{ exId: id, setsCount: 4 }] },
            });
            await expect(first.submit({ type: 'exercise.delete', id, expectedRoutineIds: [] }))
                .rejects.toThrow('schede collegate cambiati');
            expect(fixture.count('sync_receipts', uid)).toBe(2);
            const { data } = await second.refresh();
            expect(data.library?.map(exercise => exercise.id)).toEqual([id]);
            expect(data.routines?.[0]?.exercises).toMatchObject([{ exId: id, setsCount: 4 }]);
            first.close();
            second.close();
        } finally { fixture.close(); }
    });

    it('recovers a sealed routine draft after close and submits it once without a global vault grant', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const first = await openKindeCandidateFitnessRealm({ ...client, expected });
            const second = await openKindeCandidateFitnessRealm({ ...client, expected });
            const slot = protectedDeviceKey('draft_routine', owner);
            const draft = await first.openRoutineDraft();
            expect(isVaultUnlocked(owner)).toBe(false);
            expect(localStorage.getItem(slot)).toBeNull();
            draft.write({ name: 'Scheda privata', exercises: [] });
            const raw = localStorage.getItem(slot);
            expect(raw).toMatch(/^tlb-sealed:v1:/);
            expect(raw).not.toContain('Scheda privata');
            await expect(second.openRoutineDraft()).rejects.toThrow('un’altra scheda');
            first.close();
            expect(() => draft.write({ name: 'Stale', exercises: [] })).toThrow();
            expect(localStorage.getItem(slot)).toBe(raw);

            const recovered = await second.openRoutineDraft();
            expect(recovered.initial).toMatchObject({ name: 'Scheda privata', routineId: draft.initial.routineId });
            await expect(second.saveRoutineDraft(recovered))
                .resolves.toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
            expect(second.snapshot()?.data.routines).toEqual([{ id: draft.initial.routineId, name: 'Scheda privata', exercises: [] }]);
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            expect(localStorage.getItem(slot)).toBeNull();
            expect(isVaultUnlocked(owner)).toBe(false);
            second.close();
        } finally { fixture.close(); }
    });

    it('detects a replaced draft inside the offline transaction and preserves the observed ciphertext and journal', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            const draft = await realm.openRoutineDraft();
            const slot = protectedDeviceKey('draft_routine', owner);
            draft.write({ name: 'Prima versione', exercises: [] });
            const replacement = localStorage.getItem(slot)!;
            draft.write({ name: 'Seconda versione', exercises: [] });
            const envelope = await get('logbook:v2:' + owner);
            online = false;
            catalogSource.read.mockImplementationOnce(async () => {
                localStorage.setItem(slot, replacement);
                return catalog;
            });
            await expect(realm.saveRoutineDraft(draft)).rejects.toThrow('Bozza cambiata');
            expect(await get('logbook:v2:' + owner)).toBe(envelope);
            expect(localStorage.getItem(slot)).toBe(replacement);
            expect(fixture.count('sync_receipts', uid)).toBe(0);
            expect(isVaultUnlocked(owner)).toBe(false);
            realm.close();
        } finally { fixture.close(); }
    });

    it('preserves a committed draft marker when cleanup fails and never sends that attempt twice', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            const draft = await realm.openRoutineDraft();
            const slot = protectedDeviceKey('draft_routine', owner);
            draft.write({ name: 'Una sola volta', exercises: [] });
            const removeItem = localStorage.removeItem.bind(localStorage);
            const removal = vi.spyOn(localStorage, 'removeItem').mockImplementation(key => {
                if (key === slot) throw new Error('Device storage failure');
                removeItem(key);
            });
            await expect(realm.saveRoutineDraft(draft))
                .resolves.toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: false });
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            removal.mockRestore();
            const recovered = await realm.openRoutineDraft();
            expect(recovered.initial).toMatchObject({ name: 'Una sola volta', submitted: true });
            await expect(realm.saveRoutineDraft(recovered)).rejects.toThrow('già tentato');
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            recovered.discard();
            expect(localStorage.getItem(slot)).toBeNull();
            realm.close();
        } finally { fixture.close(); }
    });

    it('preserves a draft after the consent generation changes and blocks the old editor from submitting or clearing it', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            const draft = await realm.openRoutineDraft();
            draft.write({ name: 'Bozza prima della revoca', exercises: [] });
            const slot = protectedDeviceKey('draft_routine', owner);
            const raw = localStorage.getItem(slot);
            localStorage.setItem(`logbook:v2:${owner}:health-consent-generation`, '2');
            expect(() => draft.write({ name: 'Non deve cambiare', exercises: [] })).toThrow();
            expect(() => draft.discard()).toThrow();
            await expect(realm.saveRoutineDraft(draft)).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(localStorage.getItem(slot)).toBe(raw);
            expect(fixture.count('sync_receipts', uid)).toBe(0);
            expect(realm.snapshot()).toBeNull();
            realm.close();
        } finally { fixture.close(); }
    });

    it('preserves the newer committed routine when an editor starts from older values', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const first = await openKindeCandidateFitnessRealm({ ...client, expected });
            const id = 'routine-already-editing';
            await first.submit({ type: 'routine.create', routine: { id, name: 'Nome iniziale', exercises: [] } });
            const second = await openKindeCandidateFitnessRealm({ ...client, expected });
            const editor = await first.openRoutineDraft(id);
            editor.write({ name: 'Nome dalla bozza vecchia', exercises: [] });
            const slot = protectedDeviceKey('draft_routine', owner);
            const raw = localStorage.getItem(slot);
            await second.submit({ type: 'routine.edit', id, name: 'Nome già confermato', exercises: [] });
            await expect(first.saveRoutineDraft(editor)).rejects.toThrow('Scheda cambiata');
            expect(localStorage.getItem(slot)).toBe(raw);
            const observed = await second.refresh();
            expect(observed.data.routines).toEqual([{ id, name: 'Nome già confermato', exercises: [] }]);
            expect(fixture.count('sync_receipts', uid)).toBe(2);
            first.close();
            second.close();
        } finally { fixture.close(); }
    });

});
