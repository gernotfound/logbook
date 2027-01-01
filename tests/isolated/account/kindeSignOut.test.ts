import 'fake-indexeddb/auto';
import { entries, get, set } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({ getCachedCatalog: catalogSource.read }));
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { issueVerifiedSession } from '../../../cloudflare/auth/session-issuer.mjs';
import { confirmKindeSignOut } from '../../../src/contexts/auth/confirmKindeSignOut';
import { revokeKindeCandidateSession } from '../../../src/lib/auth/kindeCandidateClient';
import { openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { finishKindeWorkout, openKindeLocalWorkout, prepareKindeWorkout, readKindeLocalDiary, startKindeWorkout } from '../../../src/lib/auth/kindeLocalWorkout';
import { accountCopyProof, inspectAccountCopy, settleKindeSignOut, signOutAndRemoveAccountCopy } from '../../../src/lib/auth/kindeSignOut';
import { hasKindeSignOutRequest, observeKindeSignOutRequest } from '../../../src/lib/auth/kindeSignOutRequest';
import { findKindeWorkoutGrant } from '../../../src/lib/auth/kindeWorkoutGrant';
import { guestKindeAccountEscrowStorageKey } from '../../../src/lib/sync/guestKindeAccountEscrowRecord';
import { isLocalPurgeIncomplete } from '../../../src/lib/sync/localPurgeFence';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { useDialogStore } from '../../../src/store/useDialogStore';
import { browser, expected, otherUid, owner, registerKindeCandidateFitnessRealmTestSetup, uid } from '../sync/kindeCandidateFitnessRealmFixture';

registerKindeCandidateFitnessRealmTestSetup(catalogSource, () => true, () => {});

const squat = { id: 'squat', name: 'Squat sintetico', setsCount: 1, sets: [], notes: '' };
const routine = { id: 'legs', name: 'Gambe', exercises: [{ exId: 'squat', setsCount: 1 }] };
const yes = () => true;
const other = 'user:' + otherUid;
const revoked = async () => {};
const keysOf = (name: string) => Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!)
    .filter(key => key.includes(name)).sort();
const recordsOf = async (name: string) => (await entries()).map(([key]) => String(key)).filter(key => key.includes(name)).sort();

async function account(work: (fixture: Awaited<ReturnType<typeof createCloudKeyHttpFixture>>) => Promise<void>) {
    const fixture = await createCloudKeyHttpFixture([uid]);
    try {
        await fixture.consent(uid);
        const realm = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
        try { await realm.submit([{ type: 'exercise.upsert', exercise: squat }, { type: 'routine.create', routine }]); }
        finally { realm.close(); }
        expect(await get('logbook:v2:' + owner)).toBeDefined();
        await work(fixture);
    } finally { fixture.close(); }
}
const leave = async (revoke = revoked) => signOutAndRemoveAccountCopy({
    uid, copyProof: await accountCopyProof(uid, yes), stillCurrent: yes, revoke,
});
/** «Esci» whose answer never arrives. */
const lostAnswer = () => expect(leave(async () => { throw new Error('network'); })).rejects.toThrow('network');

describe('leaving an account', () => {
    it('removes its archive, drafts and key, and nothing of the guest or of another account', () => account(async () => {
        const neighbours = { ['logbook:v2:' + other + ':sealed:draft:x']: 'b', 'logbook:v2:guest:sealed:draft:x': 'g' };
        for (const [key, value] of Object.entries(neighbours)) localStorage.setItem(key, value);
        await set('logbook:v2:' + other, 'other archive');
        await set('logbook:v2:guest', 'guest archive');
        expect((await recordsOf(uid)).length).toBeGreaterThan(1);
        const order: string[] = [];
        await expect(leave(async () => {
            order.push('revoke');
            expect(await get('logbook:v2:' + owner)).toBeDefined();
        })).resolves.toBe(true);
        expect(order).toEqual(['revoke']);
        expect(await recordsOf(uid)).toEqual([]);
        // Only the purge fence, and the consent generation when there is one.
        expect(keysOf(uid).filter(key => !key.endsWith(':health-consent-generation')))
            .toEqual(['logbook:local-purge-fence:v1:' + owner]);
        expect(hasKindeSignOutRequest()).toBe(false);
        for (const [key, value] of Object.entries(neighbours)) expect(localStorage.getItem(key)).toBe(value);
        expect(await get('logbook:v2:' + other)).toBe('other archive');
        expect(await get('logbook:v2:guest')).toBe('guest archive');
    }));

    it('finds the diary online again at the next sign-in', () => account(async fixture => {
        await leave();
        lockAllVaults();
        const realm = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
        try { expect(realm.snapshot()?.data.routines).toMatchObject([{ id: 'legs' }]); } finally { realm.close(); }
    }));

    it('keeps everything while the server has not confirmed, then settles on its verified answer', () => account(async () => {
        await lostAnswer();
        expect(await get('logbook:v2:' + owner)).toBeDefined();
        const stillIn = (await observeKindeSignOutRequest())!;
        await expect(settleKindeSignOut(stillIn, uid, yes)).resolves.toBe('kept');
        expect(await get('logbook:v2:' + owner)).toBeDefined();
        expect(hasKindeSignOutRequest()).toBe(false);

        await lostAnswer();
        const newer = (await observeKindeSignOutRequest())!;
        // An answer that belongs to an earlier request decides nothing.
        await expect(settleKindeSignOut(stillIn, null, yes)).resolves.toBe('kept');
        expect(await get('logbook:v2:' + owner)).toBeDefined();
        await expect(settleKindeSignOut(newer, null, yes)).resolves.toBe('removed');
        expect(await recordsOf(uid)).toEqual([]);
        expect(hasKindeSignOutRequest()).toBe(false);
    }));

    it('does not let another tab judge an attempt still in progress', () => account(async () => {
        await leave(async () => { expect(await observeKindeSignOutRequest()).toBeNull(); });
        expect(await observeKindeSignOutRequest()).toBeNull();
    }));

    it('keeps new input written after the logout check, including after a lost response', () => account(async () => {
        const draft = 'logbook:v2:' + owner + ':sealed:draft_profile';
        await expect(leave(async () => {
            localStorage.setItem(draft, 'new encrypted draft fixture');
            throw new Error('network');
        })).rejects.toThrow('network');
        const request = (await observeKindeSignOutRequest())!;
        await expect(settleKindeSignOut(request, null, yes)).resolves.toBe('kept');
        expect(localStorage.getItem(draft)).toBe('new encrypted draft fixture');
        expect(await get('logbook:v2:' + owner)).toBeDefined();
        expect(hasKindeSignOutRequest()).toBe(false);
    }));

    it('can reopen a workout that was created after the person agreed to sign out', () => account(async fixture => {
        const choice = await confirmKindeSignOut(uid, yes);
        if (!choice || choice === 'keep') throw new Error('Missing sign-out confirmation.');
        const current = browser(fixture);
        const expectedCsrfToken = fixture.sessions.get(uid)!.csrf;
        const grant = (await findKindeWorkoutGrant(current.browserCookies))!;
        const data = (await readKindeLocalDiary(grant))!;
        const device = await openKindeLocalWorkout(grant);
        const started = startKindeWorkout(prepareKindeWorkout(data, { kind: 'free' }), null, Date.now());
        try { device.write(started); } finally { await device.close(); }
        await expect(signOutAndRemoveAccountCopy({
            uid, copyProof: choice.copyProof, stillCurrent: yes,
            revoke: () => revokeKindeCandidateSession({ ...current, expectedCsrfToken }),
        })).resolves.toBe(false);
        expect(hasKindeSignOutRequest()).toBe(false);
        const { setCookies } = await issueVerifiedSession(fixture.db, uid) as { setCookies: string[] };
        fixture.sessions.set(uid, { cookies: setCookies.map(cookie => cookie.split(';')[0]).join('; '),
            csrf: setCookies[1]!.split('=')[1]!.split(';')[0]! });
        const next = browser(fixture);
        const realm = await openKindeOnlineFitnessRealm({ ...next, expected });
        try {
            const returned = await openKindeLocalWorkout((await findKindeWorkoutGrant(next.browserCookies))!);
            try { expect(returned.read()?.workout.id).toBe(started.workout.id); } finally { await returned.close(); }
        } finally { realm.close(); }
    }));

    it('finishes an interrupted removal, even if the same person is already back', () => account(async () => {
        localStorage.setItem('logbook:v2:' + owner + ':sealed:draft:x', 'draft');
        const remove = localStorage.removeItem.bind(localStorage);
        const failing = vi.spyOn(localStorage, 'removeItem').mockImplementation(key => {
            if (key.includes(':sealed:draft')) throw new Error('interrupted');
            remove(key);
        });
        await expect(leave()).resolves.toBe(false);
        failing.mockRestore();
        expect(isLocalPurgeIncomplete(owner)).toBe(true);
        const request = (await observeKindeSignOutRequest())!;
        await expect(settleKindeSignOut(request, uid, yes)).resolves.toBe('removed');
        expect(keysOf(':sealed:draft')).toEqual([]);
        expect(isLocalPurgeIncomplete(owner)).toBe(false);
    }));

    it('removes nothing while a guest diary is active on this device', () => account(async () => {
        localStorage.setItem('logbook_is_guest', 'true');
        await expect(leave()).resolves.toBe(false);
        expect(await get('logbook:v2:' + owner)).toBeDefined();
        expect(hasKindeSignOutRequest()).toBe(true);
    }));
});

describe('an unfinished guest transfer', () => {
    it('lets the person leave but keeps its encrypted copies', () => account(async () => {
        localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', 'pending');
        const confirm = vi.spyOn(useDialogStore.getState(), 'showConfirm').mockResolvedValue(true);
        await expect(confirmKindeSignOut(uid, yes)).resolves.toBe('keep');
        expect(confirm).toHaveBeenCalledWith(expect.stringContaining('trasferimento del diario nell’account'));
        // The transfer waits for a new sign-in, on this device only.
        expect(confirm).toHaveBeenCalledWith(expect.stringContaining('per completarlo dovrai accedere di nuovo da questo dispositivo'));
        await expect(leave()).resolves.toBe(false);
        expect(await get('logbook:v2:' + owner)).toBeDefined();
    }));

    it('counts a guest diary waiting for its import even after the guest side is gone', () => account(async () => {
        await set(guestKindeAccountEscrowStorageKey(owner), 'sealed guest diary');
        await expect(inspectAccountCopy(uid, yes)).resolves.toMatchObject({ transferring: true });
    }));
});

describe('the question before leaving', () => {
    const asked = (answer: boolean) => vi.spyOn(useDialogStore.getState(), 'showConfirm').mockResolvedValue(answer);

    it('is not asked when everything is online', () => account(async () => {
        const confirm = asked(false);
        await expect(confirmKindeSignOut(uid, yes)).resolves.toMatchObject({ copyProof: expect.stringMatching(/^[a-f0-9]{64}$/) });
        expect(confirm).not.toHaveBeenCalled();
    }));

    it('names a finished workout that has not been delivered', () => account(async fixture => {
        const grant = (await findKindeWorkoutGrant(browser(fixture).browserCookies))!;
        const data = (await readKindeLocalDiary(grant))!;
        const device = await openKindeLocalWorkout(grant);
        const started = startKindeWorkout(prepareKindeWorkout(data, { kind: 'routine', routineId: 'legs' }), null, Date.now() - 60_000);
        try { device.write(finishKindeWorkout(started, Date.now(), grant.serverNow())); } finally { await device.close(); }
        const confirm = asked(false);
        await expect(confirmKindeSignOut(uid, yes)).resolves.toBeNull();
        expect(confirm).toHaveBeenCalledWith(expect.stringContaining('un allenamento non ancora salvato online'));
        confirm.mockResolvedValue(true);
        await expect(confirmKindeSignOut(uid, yes)).resolves.toMatchObject({ copyProof: expect.stringMatching(/^[a-f0-9]{64}$/) });
    }));

    it('covers an interrupted save and a copy that cannot be read', () => account(async fixture => {
        const client = browser(fixture);
        const realm = await openKindeOnlineFitnessRealm({ ...client, expected });
        client.interruptNextDelivery();
        try { await realm.submit([{ type: 'routine.create', routine: { ...routine, id: 'arms', name: 'Braccia' } }]).catch(() => {}); }
        finally { realm.close(); }
        await expect(inspectAccountCopy(uid, yes)).resolves.toEqual({ transferring: false, workout: false, unsaved: true });
        await set('logbook:v2:' + owner, 'unreadable');
        await expect(inspectAccountCopy(uid, yes)).resolves.toMatchObject({ unsaved: true });
    }));
});
