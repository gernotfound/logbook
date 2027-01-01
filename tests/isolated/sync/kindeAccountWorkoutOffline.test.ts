import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({ getCachedCatalog: catalogSource.read }));
import { issueVerifiedSession } from '../../../cloudflare/auth/session-issuer.mjs';
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { KindeDraftDiscarded } from '../../../src/lib/auth/kindeCandidateCatalogDraft';
import { readKindeCandidateIdentity } from '../../../src/lib/auth/kindeCandidateIdentity';
import { openKindeOnlineFitnessRealm, type KindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { KindeWorkoutDraftConflict, type StoredWorkout } from '../../../src/lib/auth/kindeCandidateWorkoutDraft';
import {
    adoptAccountWorkout, finishKindeWorkout, hasStoredKindeWorkout, KindeLocalWorkoutUnreadableError, openKindeLocalWorkout,
    prepareKindeWorkout, readKindeLocalDiary, startKindeWorkout,
} from '../../../src/lib/auth/kindeLocalWorkout';
import {
    deviceKeys, findKindeWorkoutGrant, forgetKindeWorkoutGrants, prepareSupersededWorkoutCleanup,
} from '../../../src/lib/auth/kindeWorkoutGrant';
import { deviceKey, protectedDeviceKey, WORKOUT_GRANT_NAME } from '../../../src/lib/sync/deviceStorageKeys';
import { beginLocalPurge } from '../../../src/lib/sync/localPurgeFence';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { draftRegistry } from '../../../src/lib/utils/draftRegistry';
import type { UserData, WorkoutSession } from '../../../src/types';
import { browser, expected, otherUid, owner, registerKindeCandidateFitnessRealmTestSetup, uid } from './kindeCandidateFitnessRealmFixture';

let online: boolean;
registerKindeCandidateFitnessRealmTestSetup(catalogSource, () => online, () => { online = true; });

type Fixture = Awaited<ReturnType<typeof createCloudKeyHttpFixture>>;
const slot = protectedDeviceKey('draft:active-workout', owner);
const grantKey = deviceKey(WORKOUT_GRANT_NAME, owner);
const squat = { id: 'squat', name: 'Squat sintetico', setsCount: 3, sets: [], notes: 'Sbarra al foro 8' };
const routine = { id: 'legs', name: 'Gambe', exercises: [{ exId: squat.id, setsCount: 1 }] };

const receipts = (fixture: Fixture) => fixture.count('online_sync_receipts', uid);
const openRealm = (client: ReturnType<typeof browser>) => openKindeOnlineFitnessRealm({ ...client, expected });
async function withRealm<T>(fixture: Fixture, work: (realm: KindeCandidateFitnessRealm, client: ReturnType<typeof browser>) => Promise<T>) {
    const client = browser(fixture);
    const realm = await openRealm(client);
    try { return await work(realm, client); } finally { realm.close(); }
}
const granted = async (fixture: Fixture) => {
    const grant = await findKindeWorkoutGrant(browser(fixture).browserCookies);
    if (!grant) throw new Error('Permesso assente.');
    return grant;
};
/** What a cold start of the app finds: closed vaults and no open editor. */
const restart = () => { lockAllVaults(); };
async function onDevice<T>(fixture: Fixture, work: (device: Awaited<ReturnType<typeof openKindeLocalWorkout>>) => T): Promise<T> {
    const device = await openKindeLocalWorkout(await granted(fixture));
    try { return work(device); } finally { await device.close(); }
}
const withSet = (stored: StoredWorkout, reps: string): StoredWorkout => ({ ...stored, workout: { ...stored.workout,
    exercises: stored.workout.exercises.map(exercise => ({ ...exercise, sets: [{ id: 'set-1', kg: '80', reps }] })) } });

/** Train on the device alone, from the routine to the end. */
async function train(fixture: Fixture, change: (stored: StoredWorkout) => StoredWorkout = stored => stored, writtenAt?: number) {
    const grant = await granted(fixture);
    const data = (await readKindeLocalDiary(grant))!;
    const started = startKindeWorkout(prepareKindeWorkout(data, { kind: 'routine', routineId: routine.id }), null, Date.now() - 60_000);
    return onDevice(fixture, device => device.write(finishKindeWorkout(change(withSet(started, '10')), Date.now(), writtenAt ?? grant.serverNow())));
}
const deliver = (realm: KindeCandidateFitnessRealm) => realm.openWorkoutDraft().then(realm.saveWorkoutDraft);

async function replaceAccountSession(fixture: Fixture) {
    const { setCookies } = await issueVerifiedSession(fixture.db, uid) as { setCookies: string[] };
    fixture.sessions.set(uid, { cookies: setCookies.map(cookie => cookie.split(';')[0]).join('; '),
        csrf: setCookies[1]!.split(';')[0]!.split('=')[1] });
}

async function account(work: (fixture: Fixture) => Promise<void>) {
    const fixture = await createCloudKeyHttpFixture([uid]);
    try {
        await fixture.consent(uid);
        await withRealm(fixture, realm => realm.submit([
            { type: 'exercise.upsert', exercise: squat }, { type: 'routine.create', routine },
        ]));
        await work(fixture);
    } finally { fixture.close(); }
}

describe('account workout kept on the device', () => {
    it('starts, survives restarts and ends without the network, then reaches the account in one save', () => account(async fixture => {
        online = false;
        restart();
        const data = (await readKindeLocalDiary(await granted(fixture))) as UserData;
        expect(data.routines).toMatchObject([{ id: routine.id }]);
        const startedAt = Date.now() - 60_000;
        await onDevice(fixture, device => {
            expect(device.read()).toBeNull();
            device.write(startKindeWorkout(prepareKindeWorkout(data, { kind: 'routine', routineId: routine.id }), { energy: 4 }, startedAt));
            device.write({ ...withSet(device.read()!, '10'),
                timer: { version: 1, state: 'running', startTime: startedAt, accumulated: 0 } });
        });
        expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
        expect(localStorage.getItem(grantKey)).not.toContain('Squat');
        restart();
        const id = await onDevice(fixture, device => {
            const stored = device.read()!;
            expect(stored).toMatchObject({
                timer: { state: 'running', startTime: startedAt }, closure: null,
                workout: { routineName: 'Gambe', globalStartTime: startedAt, readiness: { energy: 4 },
                    exercises: [{ exId: 'squat', sets: [{ kg: '80', reps: '10' }] }] },
            });
            device.write(finishKindeWorkout(withSet(stored, '12'), Date.now(), Date.now()));
            return stored.workout.id;
        });
        expect(receipts(fixture)).toBe(1);

        online = true;
        restart();
        await withRealm(fixture, async realm => {
            await expect(deliver(realm)).resolves.toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
            expect(receipts(fixture)).toBe(2);
            expect(realm.snapshot()?.data).toMatchObject({ activeWorkout: null,
                history: [{ id, exercises: [{ sets: [{ kg: '80', reps: '12' }] }] }] });
            expect(localStorage.getItem(slot)).toBeNull();
            await expect(realm.openWorkoutDraft()).rejects.toBeInstanceOf(KindeDraftDiscarded);
            expect(receipts(fixture)).toBe(2);
        });
    }));

    it('records the workout once when the delivery is interrupted or repeated', () => account(async fixture => {
        const { workout } = await train(fixture);
        const copy = localStorage.getItem(slot)!;
        await withRealm(fixture, async (realm, client) => {
            client.interruptNextDelivery();
            await deliver(realm).catch(() => undefined);
        });
        await withRealm(fixture, async realm => {
            await deliver(realm).catch(error => { expect(error).toBeInstanceOf(KindeDraftDiscarded); });
            expect(realm.snapshot()?.data.history).toMatchObject([{ id: workout.id }]);
            expect(localStorage.getItem(slot)).toBeNull();
            // The same copy seen again, as in a tab that did not learn of the save.
            localStorage.setItem(slot, copy);
            await expect(realm.openWorkoutDraft()).rejects.toBeInstanceOf(KindeDraftDiscarded);
            expect(localStorage.getItem(slot)).toBeNull();
        });
        expect(receipts(fixture)).toBe(2);
    }));

    it.each([false, true])('keeps the encrypted workout when history diverges (editor already open: %s)', opened => account(async fixture => {
        const { workout } = await train(fixture, stored => ({ ...stored, workout: {
            ...stored.workout, moodRating: 5,
        } }));
        const copy = localStorage.getItem(slot);
        expect(copy).toMatch(/^tlb-sealed:v1:/);
        const existing = { ...workout, moodRating: 2 };
        await withRealm(fixture, async realm => {
            const draft = opened ? await realm.openWorkoutDraft() : null;
            await realm.submit({ type: 'history.upsert', workout: existing });
            const count = receipts(fixture);
            if (draft) await expect(realm.saveWorkoutDraft(draft)).rejects.toThrow();
            await expect(deliver(realm)).rejects.toBeInstanceOf(KindeWorkoutDraftConflict);
            expect(localStorage.getItem(slot) === copy).toBe(true);
            expect(realm.snapshot()?.data.history).toMatchObject([{ id: workout.id, moodRating: 2 }]);
            expect(receipts(fixture)).toBe(count);
            await onDevice(fixture, device => { expect(device.read()?.workout.moodRating).toBe(5); });
        });
    }));

    it('does not send a workout still in progress', () => account(async fixture => {
        await onDevice(fixture, device => {
            device.write(startKindeWorkout(prepareKindeWorkout({} as UserData, { kind: 'free' }), null, Date.now()));
        });
        const copy = localStorage.getItem(slot);
        await withRealm(fixture, async realm => {
            await expect(realm.openWorkoutDraft()).rejects.toThrow('Seduta ancora in corso.');
        });
        expect(localStorage.getItem(slot)).toBe(copy);
        expect(receipts(fixture)).toBe(1);
    }));

    it.each([false, true])('discards the prior session’s local workout at the next verified sign-in (finished: %s)', finished => account(async fixture => {
        if (finished) await train(fixture);
        else await onDevice(fixture, device => { device.write(prepareKindeWorkout({} as UserData, { kind: 'free' })); });
        await replaceAccountSession(fixture);
        expect(await findKindeWorkoutGrant(browser(fixture).browserCookies)).toBeNull();
        expect(hasStoredKindeWorkout()).toBe(true);
        await withRealm(fixture, async realm => {
            expect(await onDevice(fixture, device => device.read())).toBeNull();
            expect(localStorage.getItem(slot)).toBeNull();
            await expect(realm.openWorkoutDraft()).rejects.toBeInstanceOf(KindeDraftDiscarded);
            expect(realm.snapshot()?.data.history ?? []).toEqual([]);
            expect(receipts(fixture)).toBe(1);
        });
    }));

    it('can clean up the workout under the verified denial before signing in again', () => account(async fixture => {
        await train(fixture);
        const old = browser(fixture);
        const csrf = fixture.sessions.get(uid)!.csrf;
        const copy = localStorage.getItem(slot);
        await replaceAccountSession(fixture);
        const identity = await readKindeCandidateIdentity(old);
        if (identity.kind !== 'signed-out' || !identity.superseded) throw new Error('Missing replacement proof.');
        await expect(readKindeCandidateIdentity({ ...old, browserCookies: () => '__Host-logbook_csrf=' + 'A'.repeat(43) }))
            .resolves.toEqual({ kind: 'signed-out' });
        const cleanup = await prepareSupersededWorkoutCleanup(csrf, identity.superseded, old.stillCurrent);
        expect(cleanup).toBeTypeOf('function');
        expect(localStorage.getItem(slot) === copy).toBe(true);
        forgetKindeWorkoutGrants();
        await expect(prepareSupersededWorkoutCleanup(csrf, 'c'.repeat(64), old.stillCurrent)).resolves.toBeNull();
        const resumed = await prepareSupersededWorkoutCleanup(csrf, identity.superseded, old.stillCurrent);
        expect(resumed).toBeTypeOf('function');
        await resumed!();
        expect(localStorage.getItem(slot)).toBeNull();
        expect(receipts(fixture)).toBe(1);
    }));

    it('keeps the previous journal’s uncommitted workout out of the verified new session', () => account(async fixture => {
        const { workout } = await train(fixture);
        await withRealm(fixture, async (realm, client) => {
            client.interruptNextDelivery();
            await expect(deliver(realm)).resolves.toMatchObject({ outcome: { kind: 'local-pending' } });
        });
        expect(receipts(fixture)).toBe(1);
        await replaceAccountSession(fixture);
        await withRealm(fixture, async realm => {
            expect(realm.snapshot()?.data.history?.some(item => item.id === workout.id) ?? false).toBe(false);
            expect(localStorage.getItem(slot)).toBeNull();
            expect(receipts(fixture)).toBe(1);
        });
    }));

    it('keeps a workout actually committed by the previous session when its response was lost', () => account(async fixture => {
        const { workout } = await train(fixture);
        const client = browser(fixture);
        let interrupted = false;
        const send: typeof fetch = async (input, init) => {
            const path = String(input);
            if (interrupted && path === '/v1/sync/online/receipt') throw new TypeError('Synthetic interrupted readback');
            const response = await client.send(input, init);
            if (path === '/v1/sync/online/commit' && response.ok) {
                interrupted = true;
                throw new TypeError('Synthetic lost commit response');
            }
            return response;
        };
        const realm = await openRealm({ ...client, send });
        try {
            await expect(deliver(realm)).resolves.toMatchObject({ outcome: { kind: 'local-pending' } });
        } finally { realm.close(); }
        expect(interrupted).toBe(true);
        expect(receipts(fixture)).toBe(2);
        await replaceAccountSession(fixture);
        await withRealm(fixture, async replacement => {
            expect(replacement.snapshot()?.data.history).toMatchObject([{ id: workout.id }]);
            expect(localStorage.getItem(slot)).toBeNull();
            expect(receipts(fixture)).toBe(2);
        });
    }));

    it('keeps another active workout of the account and a workout whose routine was deleted', () => account(async fixture => {
        const { workout } = await train(fixture);
        const other: WorkoutSession = { id: 'elsewhere', date: '2026-12-01', routineName: 'Altrove', globalStartTime: Date.now(), exercises: [] };
        await withRealm(fixture, async realm => {
            await realm.submit([{ type: 'routine.delete', id: routine.id }, { type: 'active-workout.set', workout: other }]);
            await expect(deliver(realm)).resolves.toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
            expect(realm.snapshot()?.data).toMatchObject({ routines: [], activeWorkout: { id: 'elsewhere' }, history: [{ id: workout.id }] });
        });
    }));

    it.each([null, 'new-active'])('does not publish an adopted workout that the online diary removed (active: %s)', otherId => account(async fixture => {
        const active: WorkoutSession = { id: 'adopted-then-removed', date: '2026-12-01',
            globalStartTime: Date.now() - 60_000, exercises: [] };
        await withRealm(fixture, async realm => {
            await realm.submit({ type: 'active-workout.set', workout: active });
            await onDevice(fixture, device => device.write(finishKindeWorkout(adoptAccountWorkout(active), Date.now(), Date.now())));
            const copy = localStorage.getItem(slot);
            await realm.submit({ type: 'active-workout.set', workout: null, deletedWorkoutId: active.id });
            if (otherId) await withRealm(fixture, fresh => fresh.submit({ type: 'active-workout.set', workout: { ...active, id: otherId } }));
            const count = receipts(fixture);
            await withRealm(fixture, async fresh => {
                await expect(deliver(fresh)).rejects.toBeInstanceOf(KindeWorkoutDraftConflict);
                expect(fresh.snapshot()?.data.history ?? []).toEqual([]);
                expect(fresh.snapshot()?.data.activeWorkout?.id ?? null).toBe(otherId);
                expect(receipts(fixture)).toBe(count);
            });
            expect(localStorage.getItem(slot) === copy).toBe(true);
        });
    }));

    it.each(['complete', 'delete'] as const)('closes the active workout the account already held: %s', kind => account(async fixture => {
        const active: WorkoutSession = { id: 'from-guest', date: '2026-12-01', routineName: 'Trasferito',
            globalStartTime: Date.now() - 60_000, exercises: [] };
        await withRealm(fixture, async realm => {
            await realm.submit({ type: 'active-workout.set', workout: active });
            await onDevice(fixture, device => {
                const adopted = device.write(adoptAccountWorkout(realm.snapshot()!.data.activeWorkout!));
                device.write(kind === 'delete' ? { ...adopted, closure: { kind, writtenAt: Date.now() } }
                    : finishKindeWorkout(adopted, Date.now(), Date.now()));
            });
            await expect(deliver(realm)).resolves.toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
            expect(realm.snapshot()?.data.activeWorkout).toBeNull();
            expect((realm.snapshot()?.data.history ?? []).map(item => item.id)).toEqual(kind === 'delete' ? [] : ['from-guest']);
            await expect(realm.submit({ type: 'active-workout.set', workout: active })).rejects.toThrow();
        });
        expect(receipts(fixture)).toBe(3);
    }));

    it.each([
        { elsewhere: null, minutes: 0, kept: 'Foro 10' },
        { elsewhere: 'Foro 9', minutes: 1, kept: 'Foro 10' },
        { elsewhere: 'Foro 9', minutes: -1, kept: 'Foro 9' },
    ])('keeps the exercise note written last: %j', ({ elsewhere, minutes, kept }) => account(async fixture => {
        await train(fixture, stored => ({ ...stored, notes: { squat: { base: squat.notes, value: 'Foro 10' } } }),
            Date.now() + minutes * 60_000);
        await withRealm(fixture, async realm => {
            if (elsewhere) await realm.submit({ type: 'exercise.edit', id: 'squat', fields: { notes: elsewhere } });
            await deliver(realm);
            expect(realm.snapshot()?.data.library?.find(item => item.id === 'squat')?.notes).toBe(kept);
            expect(realm.snapshot()?.data.history).toHaveLength(1);
        });
    }));

    it('still delivers notes when history already holds the same workout', () => account(async fixture => {
        const { workout } = await train(fixture, stored => ({ ...stored, notes: { squat: { base: squat.notes, value: 'Foro 10' } } }));
        await withRealm(fixture, async realm => {
            await realm.submit({ type: 'history.upsert', workout });
            expect(realm.snapshot()?.data.library?.find(item => item.id === 'squat')?.notes).toBe(squat.notes);
            await expect(deliver(realm)).resolves.toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
            expect(realm.snapshot()?.data.library?.find(item => item.id === 'squat')?.notes).toBe('Foro 10');
            expect(localStorage.getItem(slot)).toBeNull();
        });
    }));

    it('saves the workout even when the exercise of its note was deleted elsewhere', () => account(async fixture => {
        const { workout } = await train(fixture, stored => ({ ...stored, notes: { squat: { base: squat.notes, value: 'Foro 10' } } }));
        await withRealm(fixture, async realm => {
            await realm.submit([{ type: 'routine.delete', id: routine.id }, { type: 'exercise.delete', id: squat.id }]);
            await expect(deliver(realm)).resolves.toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
            expect(realm.snapshot()?.data.history).toMatchObject([{ id: workout.id }]);
            expect(realm.snapshot()?.data.library?.some(item => item.id === squat.id)).toBe(false);
        });
    }));

    it('has nothing to delete online when the account no longer holds the workout', () => account(async fixture => {
        await onDevice(fixture, device => {
            const adopted = device.write(adoptAccountWorkout({ id: 'gone', date: '2026-12-01', routineName: 'Altrove', exercises: [] }));
            device.write({ ...adopted, closure: { kind: 'delete', writtenAt: Date.now() } });
        });
        await withRealm(fixture, async realm => {
            await expect(realm.openWorkoutDraft()).rejects.toBeInstanceOf(KindeDraftDiscarded);
        });
        expect(localStorage.getItem(slot)).toBeNull();
        expect(receipts(fixture)).toBe(1);
    }));

    it('leaves the exercise notes as they were when the workout is deleted', () => account(async fixture => {
        await withRealm(fixture, async realm => {
            await realm.submit({ type: 'active-workout.set', workout: { id: 'w', date: '2026-12-01', routineName: 'Gambe', exercises: [] } });
            await onDevice(fixture, device => {
                device.write({ ...adoptAccountWorkout(realm.snapshot()!.data.activeWorkout!),
                    notes: { squat: { base: squat.notes, value: 'Foro 10' } }, closure: { kind: 'delete', writtenAt: Date.now() } });
            });
            await deliver(realm);
            expect(realm.snapshot()?.data.activeWorkout).toBeNull();
            expect(realm.snapshot()?.data.library?.find(item => item.id === 'squat')?.notes).toBe(squat.notes);
        });
    }));

    it('tells an unreadable copy from an empty device and lets its owner drop it', () => account(async fixture => {
        await onDevice(fixture, device => { device.write(prepareKindeWorkout({} as UserData, { kind: 'free' })); });
        const raw = localStorage.getItem(slot)!;
        localStorage.setItem(slot, raw.slice(0, -6) + 'AAAAAA');
        await onDevice(fixture, device => {
            expect(() => device.read()).toThrow(KindeLocalWorkoutUnreadableError);
            expect(() => device.write(prepareKindeWorkout({} as UserData, { kind: 'free' }))).toThrow();
            expect(localStorage.getItem(slot)).not.toBeNull();
            device.discard();
            expect(device.read()).toBeNull();
        });
        expect(localStorage.getItem(slot)).toBeNull();
    }));

    it('does not count other records as a stored workout', () => account(async fixture => {
        expect(hasStoredKindeWorkout()).toBe(false);
        localStorage.setItem('logbook:v2:guest:sealed:draft:active-workout', 'x');
        localStorage.setItem(protectedDeviceKey('draft:sleep', owner), 'x');
        expect(hasStoredKindeWorkout()).toBe(false);
        await onDevice(fixture, device => { device.write(prepareKindeWorkout({} as UserData, { kind: 'free' })); });
        expect(hasStoredKindeWorkout()).toBe(true);
    }));

    it('stops a reload or an update when the copy on the device is not the one on screen', () => account(async fixture => {
        const device = await openKindeLocalWorkout(await granted(fixture));
        const first = device.write(prepareKindeWorkout({} as UserData, { kind: 'free' }));
        const saved = localStorage.getItem(slot)!;
        expect(() => draftRegistry.flushAll({ strict: true })).not.toThrow();
        device.write(startKindeWorkout(first, null, Date.now()));
        localStorage.setItem(slot, saved);
        vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(() => draftRegistry.flushAll({ strict: true })).toThrow();
        expect(() => device.write(first)).toThrow();
        await device.close();
        expect(() => draftRegistry.flushAll({ strict: true })).not.toThrow();
    }));

    it('refuses a second tab while the first one edits', () => account(async fixture => {
        const first = await openKindeLocalWorkout(await granted(fixture));
        await expect(openKindeLocalWorkout(await granted(fixture))).rejects.toThrow();
        await first.close();
        await expect(onDevice(fixture, device => device.read())).resolves.toBeNull();
    }));
});

describe('permission to open the workout without the server', () => {
    const alter = (change: (grant: Record<string, unknown> & { deadline: Record<string, number> }) => void) => {
        const grant = JSON.parse(localStorage.getItem(grantKey)!);
        change(grant);
        localStorage.setItem(grantKey, JSON.stringify(grant));
    };

    it.each<[string, (fixture: Fixture) => void]>([
        ['the server refused the session', () => forgetKindeWorkoutGrants()],
        ['the session has expired', () => alter(({ deadline }) => {
            deadline.requestWallMs -= deadline.expiresAtMs - deadline.observedAtMs;
        })],
        ['the clock went back', () => alter(({ deadline }) => { deadline.requestWallMs += 6 * 60_000; })],
        ['the legal texts changed', () => alter(grant => {
            grant.acceptedLegal = { ...(grant.acceptedLegal as object), privacy: '0.0.1' };
        })],
        ['only the terms changed', () => alter(grant => {
            grant.acceptedLegal = { ...(grant.acceptedLegal as object), terms: '0.0.1' };
        })],
        ['another session took its place', () => alter(grant => { grant.sessionWitness = 'a'.repeat(64); })],
        ['a deletion of the local data has begun', () => {
            beginLocalPurge(owner);
        }],
        ['the local key was removed', () => {
            for (const key of deviceKeys()) if (key.startsWith('logbook:v2:' + owner) && key.includes('vault')) localStorage.removeItem(key);
        }],
        ['the permission is damaged', () => localStorage.setItem(grantKey, '{')],
    ])('ends when %s', (_reason, end) => account(async fixture => {
        const grant = await granted(fixture);
        const device = await openKindeLocalWorkout(grant);
        expect(grant.isCurrent()).toBe(true);
        end(fixture);
        expect(grant.isCurrent()).toBe(false);
        expect(() => device.write(prepareKindeWorkout({} as UserData, { kind: 'free' }))).toThrow();
        await device.close();
        expect(await findKindeWorkoutGrant(browser(fixture).browserCookies)).toBeNull();
        expect(localStorage.getItem(slot)).toBeNull();
    }));

    it('lasts when the first acceptance is older than the texts accepted last', () => account(async fixture => {
        const grant = await granted(fixture);
        alter(stored => { stored.legalConsent = { ...(stored.legalConsent as object), privacyVersion: '0.0.1', termsVersion: '0.0.1' }; });
        expect(grant.isCurrent()).toBe(true);
        expect(await findKindeWorkoutGrant(browser(fixture).browserCookies)).not.toBeNull();
    }));

    it.each(['fenceEpoch', 'healthConsentRevision', 'recoveryGeneration'])('ends when a later opening changes %s', name => account(async fixture => {
        const grant = await granted(fixture);
        alter(stored => { stored[name] = Number(stored[name]) + 1; });
        expect(grant.isCurrent()).toBe(false);
    }));

    it('ends as soon as the cookie changes', () => account(async fixture => {
        const client = browser(fixture);
        const grant = await findKindeWorkoutGrant(client.browserCookies);
        expect(grant?.isCurrent()).toBe(true);
        client.rotate();
        expect(grant?.isCurrent()).toBe(false);
    }));

    it('ignores a permission stored under another account', () => account(async fixture => {
        const raw = localStorage.getItem(grantKey)!;
        localStorage.removeItem(grantKey);
        localStorage.setItem(deviceKey(WORKOUT_GRANT_NAME, 'user:' + otherUid), raw);
        expect(await findKindeWorkoutGrant(browser(fixture).browserCookies)).toBeNull();
    }));

    it('leaves everything else on the device when the server refuses the session', () => account(async fixture => {
        await train(fixture);
        const others = deviceKeys().filter(key => key !== grantKey).sort();
        forgetKindeWorkoutGrants();
        expect(deviceKeys().sort()).toEqual(others);
        expect(others).toContain(slot);
    }));

    it.each(['sessionWitness', 'fenceEpoch', 'healthConsentRevision', 'recoveryGeneration'])(
        'does not read the diary of an opening with another %s', name => account(async fixture => {
            const grant = await granted(fixture);
            expect(await readKindeLocalDiary(grant)).not.toBeNull();
            const other = name === 'sessionWitness' ? 'a'.repeat(64) : 99;
            expect(await readKindeLocalDiary({ ...grant, [name]: other })).toBeNull();
        }));

    it('needs the cookie of the same session', () => account(async fixture => {
        const client = browser(fixture);
        client.rotate();
        expect(await findKindeWorkoutGrant(client.browserCookies)).toBeNull();
        expect(await findKindeWorkoutGrant(() => '')).toBeNull();
        expect((await granted(fixture)).isCurrent()).toBe(true);
    }));
});
