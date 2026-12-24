import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({
    getCachedCatalog: catalogSource.read,
}));
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { adoptAccountWorkout, openKindeLocalWorkout } from '../../../src/lib/auth/kindeLocalWorkout';
import { findKindeWorkoutGrant } from '../../../src/lib/auth/kindeWorkoutGrant';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';
import { requiredUpdateRecoveryRegistry } from '../../../src/lib/sync/requiredUpdateRecovery';
import { registerKindeCandidateFitnessRealmTestSetup, uid, owner, expected, browser } from './kindeCandidateFitnessRealmFixture';

let online: boolean;
registerKindeCandidateFitnessRealmTestSetup(catalogSource, () => online, () => { online = true; });

describe('Kinde fitness realm: history workout and cycle draft recovery (no Account/global grant)', () => {
    it('restores a historical workout draft and changes only the verified history entry', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const activeSlot = protectedDeviceKey('draft:active-workout', owner);
        const historySlot = protectedDeviceKey('draft:history-workout', owner);
        try {
            await fixture.consent(uid);
            const first = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
            let originalActiveDraft: string | null = null;
            try {
                await first.submit([
                    { type: 'history.upsert', workout: { id: 'history-edit', date: '2026-11-20',
                        routineName: 'Storico', globalDurationStr: '00:30:00', exercises: [] } },
                    { type: 'active-workout.set', workout: { id: 'session-still-active', date: '2026-11-24',
                        routineName: 'In corso', exercises: [] } },
                ]);
                const grant = (await findKindeWorkoutGrant(browser(fixture).browserCookies))!;
                const device = await openKindeLocalWorkout(grant);
                device.write(adoptAccountWorkout({ ...first.snapshot()!.data.activeWorkout!, routineName: 'Copia ancora in corso' }));
                await device.close();
                originalActiveDraft = localStorage.getItem(activeSlot);
                const editor = await first.openHistoryWorkoutDraft('history-edit');
                editor.write({ ...editor.initial, ratings: { ...editor.initial.ratings, water: '1,25' },
                    workout: { ...editor.initial.workout, manualDurationStr: '45 min' } });
                expect(localStorage.getItem(historySlot)).toMatch(/^tlb-sealed:v1:/);
                expect(localStorage.getItem(historySlot)).not.toContain('45 min');
                requiredUpdateRecoveryRegistry.captureAll();
            } finally { first.close(); }

            const reopened = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
            try {
                const recovered = await reopened.openHistoryWorkoutDraft();
                expect(recovered.initial.workout.manualDurationStr).toBe('45 min');
                expect(recovered.initial.ratings.water).toBe('1,25');
                await expect(reopened.saveHistoryWorkoutDraft(recovered)).resolves.toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                const data = reopened.snapshot()?.data;
                expect(data?.history).toMatchObject([{ id: 'history-edit', globalDurationStr: '00:45:00', waterLiters: 1.25 }]);
                expect(data?.history?.[0]).not.toHaveProperty('isEditingHistory', true);
                expect(data?.activeWorkout).toMatchObject({ id: 'session-still-active', routineName: 'In corso' });
                expect(localStorage.getItem(activeSlot)).toBe(originalActiveDraft);
                expect(localStorage.getItem(historySlot)).toBeNull();
                expect(fixture.count('online_sync_receipts', uid)).toBe(2);
            } finally { reopened.close(); }
        } finally { fixture.close(); }
    });

    it('keeps the last written history entry after another realm deleted it', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const slot = protectedDeviceKey('draft:history-workout', owner);
        try {
            await fixture.consent(uid);
            const first = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
            try {
                await first.submit({ type: 'history.upsert', workout: { id: 'historical-race', date: '2026-11-20',
                    routineName: 'Seduta da conservare come bozza', exercises: [] } });
                const editor = await first.openHistoryWorkoutDraft('historical-race');
                editor.write({ ...editor.initial, workout: { ...editor.initial.workout, manualDurationStr: '20 min' } });
                const second = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
                try {
                    await second.submit({ type: 'history.delete', id: 'historical-race' });
                    await expect(first.saveHistoryWorkoutDraft(editor)).resolves.toMatchObject({
                        outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                    });
                    expect(localStorage.getItem(slot)).toBeNull();
                    expect((await second.refresh()).data.history).toMatchObject([{ id: 'historical-race', manualDurationStr: '00:20:00' }]);
                    expect(fixture.count('online_sync_receipts', uid)).toBe(3);
                } finally { second.close(); }
            } finally { first.close(); }
        } finally { fixture.close(); }
    });

    it('restores a sealed cycle draft and creates and selects the first cycle as one intent', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const slot = protectedDeviceKey('draft_training_cycle', owner);
        try {
            await fixture.consent(uid);
            const first = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
            try {
                await first.submit({ type: 'routine.create', routine: { id: 'cycle-routine', name: 'Scheda', exercises: [] } });
                const draft = await first.openCycleDraft();
                draft.write({
                    ...draft.initial.values, name: 'Primo ciclo', durationWeeks: '4',
                    dateTextInput: '12/10/2026', endDateTextInput: '08/11/2026',
                    cycleRoutines: [{ routineId: 'cycle-routine', frequencyPerWeek: 1 }],
                });
                expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
                expect(localStorage.getItem(slot)).not.toContain('Primo ciclo');
                const sealed = localStorage.getItem(slot);
                requiredUpdateRecoveryRegistry.captureAll();
                expect(localStorage.getItem(slot)).toBe(sealed);
            } finally { first.close(); }
            const reopened = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
            try {
                const resumed = await reopened.openCycleDraft();
                expect(resumed.initial.values.name).toBe('Primo ciclo');
                await expect(reopened.saveCycleDraft(resumed)).resolves.toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                const data = reopened.snapshot()?.data;
                expect(data?.trainingCycles).toMatchObject([{ name: 'Primo ciclo', startDate: '2026-10-12' }]);
                expect(data?.activeCycleId).toBe(data?.trainingCycles?.[0]?.id);
                expect(fixture.count('online_sync_receipts', uid)).toBe(2);
                expect(localStorage.getItem(slot)).toBeNull();
            } finally { reopened.close(); }
        } finally { fixture.close(); }
    });

});
