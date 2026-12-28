import { beforeEach, describe, expect, it, vi } from 'vitest';
import { firstPartySession, owner, principal, serializeAccountLocks, switchedAccount, uid, type Fixture } from './kindeOnlineAccountFixture';
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { issueVerifiedSession } from '../../../cloudflare/auth/session-issuer.mjs';
import { hasStoredCatalogDraft } from '../../../src/lib/auth/kindeCandidateCatalogDraft';
import { openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';
import { LocalVaultLockedError } from '../../../src/lib/sync/secureArchiveSession';
import { openScopedDeviceRecord, UnreadableDeviceRecordError } from '../../../src/lib/sync/scopedDeviceRecord';

const date = '2026-11-20';
type Realm = Awaited<ReturnType<typeof openKindeOnlineFitnessRealm>>;
const openRealm = (f: Fixture) => openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });

/** Every account editor with a copy of its own on the device. */
const editors: [string, (realm: Realm) => Promise<{ close: () => void }>][] = [
    ['draft_routine', realm => realm.openRoutineDraft()],
    ['draft_exercise', realm => realm.openExerciseDraft()],
    ['draft_training_cycle', realm => realm.openCycleDraft()],
    ['draft:history-workout', realm => realm.openHistoryWorkoutDraft()],
    ['draft_measurement', realm => realm.openMeasurementDraft(date)],
    ['draft_sleep', realm => realm.openSleepDraft(date)],
    ['draft_profile', realm => realm.openProfileDraft()],
    ['draft_nutrition_planning', realm => realm.openPlanningDraft()],
    ['draft_custom_food', realm => realm.openCustomFoodDraft()],
    ['draft_meal_portion', realm => realm.openMealPortionDraft()],
    ['draft_supplements', realm => realm.openSupplementDraft()],
    ['draft:activity-steps:' + date, realm => realm.openStepsDraft(date)],
    ['draft:activity-cardio:' + date, realm => realm.openCardioDraft(date, null)],
];

const failureOf = async (opening: Promise<{ close: () => void }>) => {
    try { (await opening).close(); }
    catch (error) { return error; }
    throw new Error('Editor aperto.');
};
async function seal(name: string, plaintext: string) {
    const device = await openScopedDeviceRecord(owner, name, () => true);
    try { return device.replace(device.read().raw, plaintext)!; }
    finally { await device.close(); }
}
async function withRealm(run: (realm: Realm, f: Fixture) => Promise<void>) {
    const f = await createCloudKeyHttpFixture([uid]);
    try {
        await switchedAccount(f);
        const realm = await openRealm(f);
        try { await run(realm, f); }
        finally { realm.close(); }
    } finally { f.close(); }
}

describe('online account: a device copy that can never be read again', () => {
    beforeEach(serializeAccountLocks);

    it('is told apart in every editor and dropped only on request', () => withRealm(async realm => {
        for (const [name, open] of editors) {
            const slot = protectedDeviceKey(name, owner);
            const sealed = await seal(name, 'not a record');
            for (const raw of [sealed, sealed.slice(0, -4) + 'AAAA', 'not sealed']) {
                localStorage.setItem(slot, raw);
                const error = await failureOf(open(realm));
                expect(error, name).toBeInstanceOf(UnreadableDeviceRecordError);
                expect((error as UnreadableDeviceRecordError).copy).toEqual({ name, raw });
                // Looking at it changes nothing.
                expect(localStorage.getItem(slot)).toBe(raw);
            }
            await realm.discardUnreadableDraft({ name, raw: 'not sealed' });
            expect(localStorage.getItem(slot)).toBeNull();
        }
        const routine = await realm.openRoutineDraft();
        routine.write({ name: 'Di nuovo utilizzabile', exercises: [] });
        expect(await realm.saveRoutineDraft(routine)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
        const steps = await realm.openStepsDraft(date);
        steps.write('4321');
        expect(await realm.saveStepsDraft(steps)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
    }));

    it('includes values no editor can use and copies typed under another consent', () => withRealm(async realm => {
        const steps = 'draft:activity-steps:' + date;
        const dated = (values: unknown, consentRevision = 1) => JSON.stringify({ __logbookDatedDraft: 2, owner,
            revisionId: 'a'.repeat(32), consentRevision, values });
        const catalog = (data: unknown, consentRevision = 1) => JSON.stringify({ __logbookWorkoutRecoveryDraft: 1, owner,
            name: 'draft_routine', consentRevision, data });
        const values = { version: 1, routineId: 'r', basis: null, submitted: false, name: 'Prima', exercises: [] };
        const entry = { steps: '10', basis: 'null', submitted: 'no' };
        for (const [name, plaintext, open] of [
            ['draft_routine', catalog({ ...values, version: 9 }), () => realm.openRoutineDraft()],
            ['draft_routine', catalog(values, 2), () => realm.openRoutineDraft()],
            [steps, dated({ steps: '10' }), () => realm.openStepsDraft(date)],
            [steps, dated({ ...entry, onlineAttempt: '{}' }), () => realm.openStepsDraft(date)],
            [steps, dated(entry, 2), () => realm.openStepsDraft(date)],
        ] as const) {
            const raw = await seal(name, plaintext);
            expect(await failureOf(open()), plaintext).toBeInstanceOf(UnreadableDeviceRecordError);
            expect(localStorage.getItem(protectedDeviceKey(name, owner))).toBe(raw);
        }
    }));

    it('is never confused with an editor open elsewhere or a device that refuses to read', () => withRealm(async realm => {
        const slot = protectedDeviceKey('draft_routine', owner);
        const draft = await realm.openRoutineDraft();
        draft.write({ name: 'Ancora leggibile', exercises: [] });
        const raw = localStorage.getItem(slot);
        draft.close();
        const elsewhere = await openScopedDeviceRecord(owner, 'draft_routine', () => true);
        try { expect(await failureOf(realm.openRoutineDraft())).not.toBeInstanceOf(UnreadableDeviceRecordError); }
        finally { await elsewhere.close(); }
        const read = localStorage.getItem.bind(localStorage);
        const refused = vi.spyOn(localStorage, 'getItem').mockImplementation(key => {
            if (key === slot) throw new DOMException('denied', 'SecurityError');
            return read(key);
        });
        try { expect(await failureOf(realm.openRoutineDraft())).not.toBeInstanceOf(UnreadableDeviceRecordError); }
        finally { refused.mockRestore(); }
        expect(localStorage.getItem(slot)).toBe(raw);
        expect((await realm.openRoutineDraft()).initial.name).toBe('Ancora leggibile');
    }));

    it('is not reported by an editor whose access ends while reading', () => withRealm(async () => {
        await seal('draft_routine', 'readable');
        const slot = protectedDeviceKey('draft_routine', owner);
        localStorage.setItem(slot, localStorage.getItem(slot)!.slice(0, -4) + 'AAAA');
        let checks = Infinity;
        const device = await openScopedDeviceRecord(owner, 'draft_routine', () => checks-- > 0);
        checks = 1;
        try { expect(() => device.read()).toThrow(LocalVaultLockedError); }
        finally { await device.close(); }
    }));

    it('is not dropped once another copy has taken its place', () => withRealm(async realm => {
        const slot = protectedDeviceKey('draft_routine', owner);
        const raw = await seal('draft_routine', 'not a record');
        const { copy } = await failureOf(realm.openRoutineDraft()) as UnreadableDeviceRecordError;
        const newer = await seal('draft_routine', '{}');
        expect(newer).not.toBe(raw);
        await expect(realm.discardUnreadableDraft(copy)).rejects.toThrow('copia più recente conservata');
        expect(localStorage.getItem(slot)).toBe(newer);
    }));

    it('does not keep the diary closed after a new login', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const first = await openRealm(f);
            const steps = 'draft:activity-steps:' + date;
            const copies = [await seal('draft_exercise', 'not a record'), await seal(steps, 'not a record')];
            const routine = await first.openRoutineDraft();
            routine.write({ name: 'Mai salvata', exercises: [] });
            first.close();
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((value: string) => value.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = await openRealm(f);
            try {
                expect([localStorage.getItem(protectedDeviceKey('draft_exercise', owner)),
                    localStorage.getItem(protectedDeviceKey(steps, owner))]).toEqual(copies);
                // The readable one, never sent, is still dropped.
                expect(localStorage.getItem(protectedDeviceKey('draft_routine', owner))).toBeNull();
                expect(await failureOf(next.openExerciseDraft())).toBeInstanceOf(UnreadableDeviceRecordError);
                expect(await next.submit({ type: 'profile.patch', patch: { height: '181' } })).toEqual({ kind: 'cloud-acknowledged' });
            } finally { next.close(); }
        } finally { f.close(); }
    });
});

const refuseRemoval = (slot: string) => {
    const remove = localStorage.removeItem.bind(localStorage);
    return vi.spyOn(localStorage, 'removeItem').mockImplementation(key => {
        if (key === slot) throw new DOMException('denied', 'SecurityError');
        remove(key);
    });
};

describe('online account: a saved entry whose copy the device refuses to remove', () => {
    beforeEach(serializeAccountLocks);

    it('is not offered again, now or after reopening, and goes away when the device allows it', () => withRealm(async (realm, f) => {
        const slot = protectedDeviceKey('draft_routine', owner);
        const refused = refuseRemoval(slot);
        try {
            const draft = await realm.openRoutineDraft();
            draft.write({ name: 'Già nel diario', exercises: [] });
            expect(hasStoredCatalogDraft(realm.snapshot()!, 'draft_routine')).toBe(true);
            expect(await realm.saveRoutineDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: false });
            expect(localStorage.getItem(slot)).not.toBeNull();
            expect(hasStoredCatalogDraft(realm.snapshot()!, 'draft_routine')).toBe(false);
            const reopened = await openRealm(f);
            expect(localStorage.getItem(slot)).not.toBeNull();
            expect(hasStoredCatalogDraft(reopened.snapshot()!, 'draft_routine')).toBe(false);
            reopened.close();
        } finally { refused.mockRestore(); }
        // Anything typed later is an entry of its own.
        const next = await realm.openRoutineDraft();
        expect(next.initial.name).toBe('');
        next.write({ name: 'Nuova', exercises: [] });
        expect(hasStoredCatalogDraft(realm.snapshot()!, 'draft_routine')).toBe(true);
        expect(realm.snapshot()?.data.routines).toMatchObject([{ name: 'Già nel diario' }]);
    }));

    it('is not offered again when nothing had changed', () => withRealm(async realm => {
        await realm.submit({ type: 'routine.create', routine: { id: 'r1', name: 'Spinta', exercises: [] } });
        const draft = await realm.openRoutineDraft('r1');
        draft.write({ name: 'Spinta', exercises: [] });
        const refused = refuseRemoval(protectedDeviceKey('draft_routine', owner));
        try {
            expect(await realm.saveRoutineDraft(draft)).toMatchObject({ outcome: { kind: 'local-only' }, draftCleared: false });
            expect(localStorage.getItem(protectedDeviceKey('draft_routine', owner))).not.toBeNull();
            expect(hasStoredCatalogDraft(realm.snapshot()!, 'draft_routine')).toBe(false);
        } finally { refused.mockRestore(); }
    }));
});
