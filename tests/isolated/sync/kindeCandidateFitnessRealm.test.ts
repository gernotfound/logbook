import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../fixtures/accountReplica/accountClient', () => {
    throw Error('Kinde realm must not load Account');
});
const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({
    getCachedCatalog: catalogSource.read,
}));
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { openKindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { KindeCandidateBoundaryError } from '../../../src/lib/auth/kindeCandidateClient';
import { unlockVaultForOwner } from '../../../src/lib/sync/secureArchiveSession';
import { createKindeArchiveContinuity } from '../../../src/lib/sync/kindeArchiveContinuity';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';
import { requiredUpdateRecoveryRegistry } from '../../../src/lib/sync/requiredUpdateRecovery';
import { readStableDeviceRecovery } from '../../../src/lib/backupDeviceSnapshot';
import { selectBackupDeviceDrafts } from '../../../src/lib/backupDeviceDraftSelection';
import { registerKindeCandidateFitnessRealmTestSetup, uid, owner, expected, browser } from './kindeCandidateFitnessRealmFixture';

let online: boolean;
registerKindeCandidateFitnessRealmTestSetup(catalogSource, () => online, () => { online = true; });

describe('Kinde fitness realm: workout and cycle draft recovery (no Account/global grant)', () => {
    it('restores a historical workout draft and changes only the verified history entry', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const activeSlot = protectedDeviceKey('draft:active-workout', owner);
        const historySlot = protectedDeviceKey('draft:history-workout', owner);
        try {
            await fixture.consent(uid);
            const first = await openKindeCandidateFitnessRealm({ ...browser(fixture), expected });
            let originalActiveDraft: string | null = null;
            try {
                await first.submit([
                    { type: 'history.upsert', workout: { id: 'history-edit', date: '2026-11-20',
                        routineName: 'Storico', globalDurationStr: '00:30:00', exercises: [] } },
                    { type: 'active-workout.set', workout: { id: 'session-still-active', date: '2026-11-24',
                        routineName: 'In corso', exercises: [] } },
                ]);
                const activeDraft = await first.openWorkoutDraft();
                activeDraft.write({ ...activeDraft.initial,
                    workout: { ...activeDraft.initial.workout, routineName: 'Copia ancora in corso' } });
                originalActiveDraft = localStorage.getItem(activeSlot);
                const editor = await first.openHistoryWorkoutDraft('history-edit');
                editor.write({ ...editor.initial, ratings: { ...editor.initial.ratings, water: '1,25' },
                    workout: { ...editor.initial.workout, manualDurationStr: '45 min' } });
                expect(localStorage.getItem(historySlot)).toMatch(/^tlb-sealed:v1:/);
                expect(localStorage.getItem(historySlot)).not.toContain('45 min');
                requiredUpdateRecoveryRegistry.captureAll();
            } finally { first.close(); }

            const reopened = await openKindeCandidateFitnessRealm({ ...browser(fixture), expected });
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
                expect(fixture.count('sync_receipts', uid)).toBe(2);
            } finally { reopened.close(); }
        } finally { fixture.close(); }
    });

    it('keeps an unsubmitted history draft when another realm deletes its entry before commit', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const slot = protectedDeviceKey('draft:history-workout', owner);
        try {
            await fixture.consent(uid);
            const first = await openKindeCandidateFitnessRealm({ ...browser(fixture), expected });
            try {
                await first.submit({ type: 'history.upsert', workout: { id: 'historical-race', date: '2026-11-20',
                    routineName: 'Seduta da conservare come bozza', exercises: [] } });
                const editor = await first.openHistoryWorkoutDraft('historical-race');
                editor.write({ ...editor.initial, workout: { ...editor.initial.workout, manualDurationStr: '20 min' } });
                const raw = localStorage.getItem(slot);
                const second = await openKindeCandidateFitnessRealm({ ...browser(fixture), expected });
                try {
                    await second.submit({ type: 'history.delete', id: 'historical-race' });
                    await expect(first.saveHistoryWorkoutDraft(editor)).rejects.toThrow('La seduta originale è cambiata');
                    expect(localStorage.getItem(slot)).toBe(raw);
                    const recovered = await second.openHistoryWorkoutDraft();
                    expect(recovered.initial).toMatchObject({
                        stale: true, submitted: false, workout: { id: 'historical-race', manualDurationStr: '20 min' },
                    });
                    expect(second.snapshot()?.data.history).toEqual([]);
                    expect(fixture.count('sync_receipts', uid)).toBe(2);
                } finally { second.close(); }
            } finally { first.close(); }
        } finally { fixture.close(); }
    });

    it('recovers a separate active workout draft, reconciles its pending journal and closes it in history once', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const draftName = 'draft:active-workout';
        const slot = protectedDeviceKey(draftName, owner);
        try {
            await fixture.consent(uid);
            const first = await openKindeCandidateFitnessRealm({ ...browser(fixture), expected });
            let workoutId: string | undefined;
            try {
                const draft = await first.openWorkoutDraft({ kind: 'free' });
                workoutId = draft.initial.workout.id;
                const startedAt = Date.now();
                draft.write({
                    ...draft.initial, readiness: { energy: 4 },
                    timer: { version: 1, state: 'running', startTime: startedAt, accumulated: 0 },
                    workout: {
                        ...draft.initial.workout, globalStartTime: startedAt,
                        exercises: [{ id: 'session-exercise', exId: 'exercise', sessionNote: 'Nota sintetica della serie',
                            sets: [{ id: 'set', kg: '50', reps: '8' }] }],
                    },
                });
                const sealed = localStorage.getItem(slot);
                expect(sealed).toMatch(/^tlb-sealed:v1:/);
                expect(sealed).not.toContain('Nota sintetica della serie');
                expect(() => draft.write({ ...draft.initial,
                    timer: { version: 1, state: 'running', startTime: -1, accumulated: 0 } })).toThrow();
                expect(localStorage.getItem(slot)).toBe(sealed);
                expect(first.snapshot()?.data.activeWorkout).toBeNull();
                expect(fixture.count('sync_receipts', uid)).toBe(0);
                requiredUpdateRecoveryRegistry.captureAll();
                expect(localStorage.getItem(slot)).toBe(sealed);
                const grant = await unlockVaultForOwner(owner, first.isCurrent);
                try {
                    const device = readStableDeviceRecovery(owner);
                    expect(device[draftName]).toContain('Nota sintetica della serie');
                    expect(selectBackupDeviceDrafts({ device })).toEqual([]);
                } finally { grant.release(); }
            } finally { first.close(); }

            const reopened = await openKindeCandidateFitnessRealm({ ...browser(fixture), expected });
            try {
                const resumed = await reopened.openWorkoutDraft();
                expect(resumed.initial.readiness).toEqual({ energy: 4 });
                expect(resumed.initial.timer).toMatchObject({ state: 'running', accumulated: 0 });
                expect(resumed.initial.workout).toMatchObject({
                    id: workoutId, exercises: [{ sessionNote: 'Nota sintetica della serie', sets: [{ kg: '50', reps: '8' }] }],
                });
                const beforeDisconnect = localStorage.getItem(slot);
                online = false;
                await expect(reopened.saveWorkoutDraft(resumed)).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                expect(reopened.snapshot()).toBeNull();
                expect(localStorage.getItem(slot)).toBe(beforeDisconnect);
                expect(fixture.count('sync_receipts', uid)).toBe(0);
                expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
                online = true;
                expect(reopened.snapshot()).toBeNull();
                await reopened.refresh();
                const restored = await reopened.openWorkoutDraft();
                expect(restored.initial.workout.id).toBe(workoutId);
                await expect(reopened.saveWorkoutDraft(restored)).resolves.toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' },
                });
                expect(reopened.snapshot()?.data.activeWorkout?.id).toBe(workoutId);
                expect(fixture.count('sync_receipts', uid)).toBe(1);
                const continued = await reopened.openWorkoutDraft();
                expect(continued.initial).toMatchObject({ stale: false, submitted: false, workout: { id: workoutId } });
                expect(fixture.count('sync_receipts', uid)).toBe(1);
                const endedAt = Date.now();
                continued.write({ ...continued.initial, review: { endedAt,
                    values: { mood: '4', pump: '3', fatigue: '2', water: '1.5', pains: [] } } });
                await expect(reopened.closeWorkoutDraft(continued, { kind: 'complete', endedAt })).resolves.toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                const data = reopened.snapshot()?.data;
                expect(data?.activeWorkout).toBeNull();
                expect(data?.history).toMatchObject([{ id: workoutId, globalEndTime: endedAt, waterLiters: 1.5, moodRating: 4,
                    exercises: [{ sets: [{ kg: '50', reps: '8' }] }] }]);
                expect(fixture.count('sync_receipts', uid)).toBe(2);
                expect(localStorage.getItem(slot)).toBeNull();
                await expect(reopened.openWorkoutDraft()).rejects.toThrow('Nessuna seduta');
            } finally { reopened.close(); }
        } finally { fixture.close(); }
    });

    it('renews an unchanged foreground proof, then suspends the editor without losing its draft', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const continuity = createKindeArchiveContinuity();
            const open = () => openKindeCandidateFitnessRealm({ ...client, expected, continuity });
            const realm = await open();
            try {
                expect(continuity.peek()).not.toBeNull();
                const draft = await realm.openWorkoutDraft({ kind: 'free' });
                draft.write({ ...draft.initial, workout: { ...draft.initial.workout, globalStartTime: Date.now() } });
                client.paths.length = 0;
                expect(realm.retainForeground()).toBe(true);
                expect(await realm.revalidateForeground()).toBe(true);
                expect(realm.isCurrent()).toBe(true);
                expect(client.paths).not.toContain('/v1/sync/scan');
                const slot = protectedDeviceKey('draft:active-workout', owner);
                const sealed = localStorage.getItem(slot);
                online = false;
                await expect(realm.saveWorkoutDraft(draft)).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                expect(() => draft.write(draft.initial)).toThrow();
                expect(localStorage.getItem(slot)).toBe(sealed);
                expect(realm.snapshot()).toBeNull();
                online = true;
                expect(realm.snapshot()).toBeNull();
                await realm.refresh();
                const resumed = await realm.openWorkoutDraft();
                expect(resumed.initial.workout.id).toBe(draft.initial.workout.id);
                expect(fixture.count('sync_receipts', uid)).toBe(0);
            } finally { realm.close(); }
        } finally { fixture.close(); }
    });

    it('discards the foreground editor when the primary replica frontier changes', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const slot = protectedDeviceKey('draft:active-workout', owner);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const continuity = createKindeArchiveContinuity();
            const open = () => openKindeCandidateFitnessRealm({ ...client, expected, continuity });
            const initial = await open();
            initial.close();
            const realm = await open();
            try {
                const draft = await realm.openWorkoutDraft({ kind: 'free' });
                draft.write(draft.initial);
                const raw = localStorage.getItem(slot);
                const claim = await fixture.call(uid, '/v1/sync/replica/claim', { body: {
                    mutationId: 'foreground-other-replica-0001', expectedRevision: continuity.peek()!.checkpointRevision,
                    expectedFenceEpoch: expected.fenceEpoch, consentRevision: expected.healthConsentRevision,
                    candidateReplicaId: 'foreground-second-device', currentReplica: null, checkpointClock: {},
                } });
                expect(claim.response.status).toBe(200);
                expect(realm.retainForeground()).toBe(true);
                expect(await realm.revalidateForeground()).toBe(false);
                expect(realm.snapshot()).toBeNull();
                expect(realm.isCurrent()).toBe(false);
                expect(() => draft.write(draft.initial)).toThrow();
                expect(localStorage.getItem(slot)).toBe(raw);
                expect(continuity.peek()).toBeNull();
            } finally { realm.close(); }
        } finally { fixture.close(); }
    });

    it('does not retry or retain plaintext after a rate-limited foreground control read', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const continuity = createKindeArchiveContinuity();
            let limit = false;
            let limitedReads = 0;
            const send: typeof fetch = (input, init) => {
                if (limit && String(input) === '/v1/sync/control') {
                    limitedReads += 1;
                    return Promise.resolve(new Response('{}', { status: 429,
                        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }));
                }
                return client.send(input, init);
            };
            const open = () => openKindeCandidateFitnessRealm({ ...client, expected, continuity, send });
            const initial = await open();
            initial.close();
            const realm = await open();
            try {
                limit = true;
                client.paths.length = 0;
                expect(realm.retainForeground()).toBe(true);
                await expect(realm.revalidateForeground()).rejects.toMatchObject({ status: 429 });
                expect(limitedReads).toBe(1);
                expect(client.paths).not.toContain('/v1/sync/scan');
                expect(realm.snapshot()).toBeNull();
                expect(realm.isCurrent()).toBe(false);
            } finally { realm.close(); }
        } finally { fixture.close(); }
    });

    it('automatically reopens only the exact durable active workout without another write or receipt', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const slot = protectedDeviceKey('draft:active-workout', owner);
        try {
            await fixture.consent(uid);
            const first = await openKindeCandidateFitnessRealm({ ...browser(fixture), expected });
            let raw: string;
            try {
                const start = Date.now();
                await first.submit({ type: 'active-workout.set', workout: {
                    id: 'resume-exact', date: '2026-11-24', routineName: 'Seduta', globalStartTime: start, exercises: [],
                } });
                const draft = await first.openWorkoutDraft();
                draft.write({ ...draft.initial, timer: { version: 1, state: 'running', startTime: start, accumulated: 0 },
                    workout: { ...draft.initial.workout, exercises: [{ id: 'exercise', exId: 'exercise', sessionNote: '',
                        sets: [{ id: 'set', kg: '50', reps: '8' }] }] } });
                raw = draft.resumeWitness()!;
                expect(raw).toBe(localStorage.getItem(slot));
                expect(raw).toMatch(/^tlb-sealed:v1:/);
            } finally { first.close(); }
            const second = await openKindeCandidateFitnessRealm({ ...browser(fixture), expected });
            try {
                await expect(second.openWorkoutDraft(undefined, raw + 'changed')).rejects.toThrow();
                const restored = await second.openWorkoutDraft(undefined, raw);
                expect(restored.initial.timer).toMatchObject({ state: 'running' });
                expect(restored.initial.workout.exercises[0].sets[0]).toMatchObject({ kg: '50', reps: '8' });
                expect(localStorage.getItem(slot)).toBe(raw);
                restored.write({ ...restored.initial, workout: { ...restored.initial.workout, routineName: 'Bozza più recente' } });
                const replacement = restored.resumeWitness();
                expect(replacement).not.toBe(raw);
                restored.close();
                await expect(second.openWorkoutDraft(undefined, raw)).rejects.toThrow();
                expect(localStorage.getItem(slot)).toBe(replacement);
                expect(fixture.count('sync_receipts', uid)).toBe(1);
            } finally { second.close(); }
        } finally { fixture.close(); }
    });

    it('keeps a prepared cycle workout when another realm changes the active cycle before its start', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const slot = protectedDeviceKey('draft:active-workout', owner);
        try {
            await fixture.consent(uid);
            const first = await openKindeCandidateFitnessRealm({ ...browser(fixture), expected });
            try {
                await first.submit([
                    { type: 'routine.create', routine: { id: 'routine-in-cycle', name: 'Scheda', exercises: [] } },
                    { type: 'training-cycle.upsert', cycle: { id: 'cycle-selected', name: 'Ciclo', durationWeeks: 4,
                        routines: [{ routineId: 'routine-in-cycle', frequencyPerWeek: 1 }] } },
                    { type: 'active-cycle.switch', id: 'cycle-selected', expectedActiveId: null },
                ]);
                const draft = await first.openWorkoutDraft({ kind: 'routine', routineId: 'routine-in-cycle', cycleId: 'cycle-selected' });
                draft.write({ ...draft.initial, workout: { ...draft.initial.workout, globalStartTime: Date.now() } });
                const raw = localStorage.getItem(slot);
                const second = await openKindeCandidateFitnessRealm({ ...browser(fixture), expected });
                try {
                    await second.submit({ type: 'active-cycle.switch', id: null, expectedActiveId: 'cycle-selected' });
                    await expect(first.saveWorkoutDraft(draft)).rejects.toThrow('La scheda o il ciclo sono cambiati');
                    expect(localStorage.getItem(slot)).toBe(raw);
                    expect(fixture.count('sync_receipts', uid)).toBe(2);
                    const recovery = await second.openWorkoutDraft();
                    expect(recovery.initial).toMatchObject({
                        stale: true, submitted: false, workout: { cycleId: 'cycle-selected', routineId: 'routine-in-cycle' },
                    });
                    expect(second.snapshot()?.data.activeWorkout).toBeNull();
                } finally { second.close(); }
            } finally { first.close(); }
        } finally { fixture.close(); }
    });

    it('preserves the active workout draft when a newer shared workout is read before the local commit', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const slot = protectedDeviceKey('draft:active-workout', owner);
        try {
            await fixture.consent(uid);
            const first = await openKindeCandidateFitnessRealm({ ...browser(fixture), expected });
            const shared = { id: 'session-current', date: '2026-11-24', routineName: 'Inizio', globalStartTime: Date.now(), exercises: [] };
            try {
                await first.submit({ type: 'active-workout.set', workout: shared });
                const draft = await first.openWorkoutDraft();
                draft.write({ ...draft.initial, workout: { ...draft.initial.workout, routineName: 'Bozza sul dispositivo' } });
                const raw = localStorage.getItem(slot);
                const second = await openKindeCandidateFitnessRealm({ ...browser(fixture), expected });
                try {
                    await second.submit({ type: 'active-workout.set', workout: { ...shared, routineName: 'Modifica concorrente' } });
                    await expect(first.saveWorkoutDraft(draft)).rejects.toThrow('seduta condivisa è cambiata');
                    expect(localStorage.getItem(slot)).toBe(raw);
                    expect(fixture.count('sync_receipts', uid)).toBe(2);
                    await expect(second.openWorkoutDraft(undefined, raw!)).rejects.toThrow('Ripresa automatica non verificabile');
                    expect(localStorage.getItem(slot)).toBe(raw);
                    const resumed = await second.openWorkoutDraft();
                    expect(resumed.initial).toMatchObject({
                        stale: true, submitted: false, workout: { routineName: 'Bozza sul dispositivo' },
                    });
                    expect(() => resumed.write({ ...resumed.initial,
                        workout: { ...resumed.initial.workout, routineName: 'Sovrascrittura' } })).toThrow();
                    expect(localStorage.getItem(slot)).toBe(raw);
                    expect(second.snapshot()?.data.activeWorkout?.routineName).toBe('Modifica concorrente');
                } finally { second.close(); }
            } finally { first.close(); }
        } finally { fixture.close(); }
    });

    it('restores a sealed cycle draft and creates and selects the first cycle as one intent', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const slot = protectedDeviceKey('draft_training_cycle', owner);
        try {
            await fixture.consent(uid);
            const first = await openKindeCandidateFitnessRealm({ ...browser(fixture), expected });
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
            const reopened = await openKindeCandidateFitnessRealm({ ...browser(fixture), expected });
            try {
                const resumed = await reopened.openCycleDraft();
                expect(resumed.initial.values.name).toBe('Primo ciclo');
                expect(resumed.initial.stale).toBe(false);
                await expect(reopened.saveCycleDraft(resumed)).resolves.toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                const data = reopened.snapshot()?.data;
                expect(data?.trainingCycles).toMatchObject([{ name: 'Primo ciclo', startDate: '2026-10-12' }]);
                expect(data?.activeCycleId).toBe(data?.trainingCycles?.[0]?.id);
                expect(fixture.count('sync_receipts', uid)).toBe(2);
                expect(localStorage.getItem(slot)).toBeNull();
            } finally { reopened.close(); }
        } finally { fixture.close(); }
    });

});
