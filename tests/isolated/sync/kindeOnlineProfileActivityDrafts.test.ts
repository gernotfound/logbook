import { beforeEach, describe, expect, it } from 'vitest';
import { createDefaultNutritionPlanning } from '../../../src/lib/nutritionDefaults';
import { editBase, firstPartySession, owner, principal, serializeAccountLocks, switchedAccount, uid } from './kindeOnlineAccountFixture';
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { issueVerifiedSession } from '../../../cloudflare/auth/session-issuer.mjs';
import { submitKindeOnlineDomainIntent } from '../../../src/lib/auth/kindeOnlineFitnessReadiness';
import { unlockVaultForOwner } from '../../../src/lib/sync/secureArchiveSession';
import { openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { prepareKindeOnlineDeviceEvidenceJson } from '../../../src/lib/auth/kindeOnlineExport';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';
import { KindeDraftDiscarded } from '../../../src/lib/auth/kindeCandidateCatalogDraft';

describe('online account: profile, plan, activity, sleep and measurements', () => {
    beforeEach(serializeAccountLocks);

    it('discards unsaved profile fields when a new login replaces the session', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const first = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            const slot = protectedDeviceKey('draft_profile', owner);
            const original = await first.openProfileDraft();
            original.write('height', '184');
            original.write('gender', '');
            const raw = localStorage.getItem(slot);
            expect(raw).toMatch(/^tlb-sealed:v1:/);
            expect(raw).not.toContain('"height"');
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            first.close();
            expect(() => original.write('height', '999')).toThrow();
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((x: string) => x.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { dob: '2000-01-01' } } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const recovered = await next.openProfileDraft();
                expect(recovered.initial).toEqual({ submitted: false, edits: {} });
                expect(localStorage.getItem(slot)).toBeNull();
                expect(next.snapshot()?.data.profile).toMatchObject({ dob: '2000-01-01' });
                expect(next.snapshot()?.data.profile?.height).toBeUndefined();
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('discards a profile input when its verified server field diverges', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const slot = protectedDeviceKey('draft_profile', owner);
            const draft = await first.openProfileDraft();
            draft.write('height', '184');
            expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
            first.close();
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { height: '190' } } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const recovered = await next.openProfileDraft();
                expect(recovered.matchesBasis(next.snapshot()?.data.profile)).toBe(false);
                expect(recovered.initial.edits.height).toBeUndefined();
                await expect(next.saveProfileDraft(recovered)).rejects.toThrow('Profilo cambiato');
                expect(localStorage.getItem(slot)).toBeNull();
                expect(next.snapshot()?.data.profile?.height).toBe('190');
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                recovered.write('height', '191');
                expect(await next.saveProfileDraft(recovered)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(next.snapshot()?.data.profile?.height).toBe('191');
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { next.close(); }
            expect(localStorage.getItem(slot)).toBeNull();
        } finally { f.close(); }
    });

    it('saves non-conflicting profile fields and discards divergent input without a choice', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const slot = protectedDeviceKey('draft_profile', owner);
            const draft = await first.openProfileDraft();
            draft.write('height', '184');
            draft.write('gender', 'F');
            draft.write('dob', '2000-01-01');
            first.close();
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { height: '190', dob: '2000-01-01' } } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const recovered = await next.openProfileDraft();
                expect(recovered.initial.edits).toEqual({ gender: { basis: null, value: 'F' } });
                expect(recovered.reviewRecovery()).toEqual([
                    { field: 'gender', basis: null, current: null, proposed: 'F', status: 'available' },
                ]);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                recovered.write('gender', 'M');
                expect(await next.saveProfileDraft(recovered)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(next.snapshot()?.data.profile).toMatchObject({ height: '190', gender: 'M', dob: '2000-01-01' });
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { next.close(); }
            const reopened = await openKindeOnlineFitnessRealm(options);
            try {
                const restored = await reopened.openProfileDraft();
                expect(restored.initial).toEqual({ submitted: false, edits: {} });
                expect(restored.hasRetainedInput).toBe(false);
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { reopened.close(); }
        } finally { f.close(); }
    });

    it('drops only a confirmed profile conflict and keeps a newer edit plus an unverified save', async () => {
        // The second open is the late cleanup: only a field whose basis no longer
        // matches is removed. A newer compatible edit stays, and a save that never
        // received a receipt stays submitted instead of being cleared.
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const client = firstPartySession(f, (_path, _init, response) => response);
            const options = { ...client, expected: principal };
            const started = await openKindeOnlineFitnessRealm(options);
            const slot = protectedDeviceKey('draft_profile', owner);
            try {
                const draft = await started.openProfileDraft();
                draft.write('height', '184');
                draft.write('dob', '2000-01-01');
            } finally { started.close(); }
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'profile.patch', patch: { height: '190' } } })).toEqual({ kind: 'acknowledged' });

            const opened = await openKindeOnlineFitnessRealm(options);
            try {
                const recovered = await opened.openProfileDraft();
                expect(recovered.initial.edits.height).toBeUndefined();
                expect(recovered.initial.edits.dob).toEqual({ basis: null, value: '2000-01-01' });
                expect(opened.snapshot()?.data.profile?.height).toBe('190');
                recovered.write('dob', '2001-02-02');
                recovered.write('gender', 'F');
            } finally { opened.close(); }

            const checked = await openKindeOnlineFitnessRealm(options);
            try {
                const kept = await checked.openProfileDraft();
                expect(kept.initial).toEqual({ submitted: false, edits: {
                    dob: { basis: null, value: '2001-02-02' }, gender: { basis: null, value: 'F' },
                } });
                expect(checked.snapshot()?.data.profile).toMatchObject({ height: '190' });
                expect(checked.snapshot()?.data.profile?.dob).toBeUndefined();
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { checked.close(); }

            const blocked: typeof fetch = (input, init) => String(input) === '/v1/sync/online/commit'
                ? Promise.reject(Error('not delivered')) : client.send(input, init);
            const saving = await openKindeOnlineFitnessRealm({ ...options, send: blocked });
            try {
                const draft = await saving.openProfileDraft();
                expect(await saving.saveProfileDraft(draft)).toMatchObject({ outcome: { kind: 'local-pending' }, draftCleared: false });
            } finally { saving.close(); }
            const sealed = localStorage.getItem(slot);
            expect(sealed).toMatch(/^tlb-sealed:v1:/);
            expect(f.count('online_sync_receipts', uid)).toBe(1);

            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((value: string) => value.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            try {
                const pending = await next.openProfileDraft();
                expect(pending.initial).toEqual({ submitted: false, edits: {} });
                expect(localStorage.getItem(slot)).toBeNull();
                expect(next.snapshot()?.recoveryCount).toBe(0);
                expect(next.snapshot()?.data.profile).toMatchObject({ height: '190' });
                expect(next.snapshot()?.data.profile?.dob).toBeUndefined();
                expect(next.snapshot()?.data.profile?.gender).toBeUndefined();
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('discards an unsent planning draft when the session is replaced, then saves only a new edit', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const first = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            const slot = protectedDeviceKey('draft_nutrition_planning', owner);
            const original = await first.openPlanningDraft();
            original.write({ ...original.initial.values, notes: 'Bozza privata', onDaysCount: '' });
            const raw = localStorage.getItem(slot);
            expect(raw).toMatch(/^tlb-sealed:v1:/);
            expect(raw).not.toContain('Bozza privata');
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            first.close();
            expect(() => original.write({ ...original.initial.values, notes: 'Stale' })).toThrow();
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((x: string) => x.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            try {
                const recovered = await next.openPlanningDraft();
                expect(recovered.initial).toMatchObject({ submitted: false, dirty: false });
                expect(recovered.initial.values.notes).not.toBe('Bozza privata');
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(0);
                recovered.write({ ...recovered.initial.values, notes: 'Bozza privata', onDaysCount: '3' });
                expect(await next.savePlanningDraft(recovered)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                expect(next.snapshot()?.data.nutritionPlanning).toMatchObject({ notes: 'Bozza privata', onDaysCount: 3 });
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('shows the changed server plan and discards the old draft, and only saves a fresh edit of the verified plan', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const slot = protectedDeviceKey('draft_nutrition_planning', owner);
            const original = await first.openPlanningDraft();
            original.write({ ...original.initial.values, notes: 'Bozza in conflitto' });
            expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
            first.close();
            const newer = { ...createDefaultNutritionPlanning(), notes: 'Piano server nuovo' };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'nutrition-planning.replace', value: newer, origin: 'user-edited' } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const recovered = await next.openPlanningDraft();
                expect(recovered.initial.values.notes).toBe('Piano server nuovo');
                expect(recovered.initial.dirty).toBe(false);
                expect(recovered.hasRetainedInput).toBe(false);
                expect(recovered.matchesBasis(next.snapshot()!.data)).toBe(true);
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                recovered.write({ ...recovered.initial.values, notes: 'Ultima modifica' });
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                expect(await next.savePlanningDraft(recovered)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(next.snapshot()?.data.nutritionPlanning?.notes).toBe('Ultima modifica');
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('discards an equivalent prior plan after verification without another receipt', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const original = await first.openPlanningDraft();
            original.write({ ...original.initial.values, notes: 'Piano equivalente', onDaysCount: '3' });
            const initialReview = original.reviewRecovery();
            expect(initialReview.status).toBe('available');
            if (!initialReview.normalized) throw new Error('Missing fixture plan');
            first.close();
            const slot = protectedDeviceKey('draft_nutrition_planning', owner);
            const raw = localStorage.getItem(slot);
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'nutrition-planning.replace', value: initialReview.normalized, origin: 'user-edited' } }))
                .toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const recovered = await next.openPlanningDraft();
                expect(recovered.matchesBasis(next.snapshot()!.data)).toBe(true);
                expect(recovered.initial.dirty).toBe(false);
                expect(recovered.initial.values.notes).toBe('Piano equivalente');
                expect(raw).toMatch(/^tlb-sealed:v1:/);
                expect(next.snapshot()?.data.nutritionPlanning).toEqual(initialReview.normalized);
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('reopens a compatible steps draft and discards it once the verified day changes', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const date = '2026-11-20';
            const name = 'draft:activity-steps:' + date;
            const key = protectedDeviceKey(name, owner);
            const first = await openKindeOnlineFitnessRealm(options);
            const previous = await first.openStepsDraft(date);
            previous.write('6000');
            const sealed = localStorage.getItem(key);
            previous.close();
            const compatible = await first.openStepsDraft(date);
            expect(compatible.initial.steps).toBe('6000');
            expect(localStorage.getItem(key)).toBe(sealed);
            compatible.close();
            first.close();

            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'activity-steps.set', date, steps: 7000 } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const draft = await next.openStepsDraft(date);
                expect(draft.initial.steps).toBe('7000');
                expect(draft.hasRetainedInput).toBe(false);
                expect(localStorage.getItem(key)).not.toBe(sealed);
                expect(next.snapshot()?.data.nutrition?.[date]?.steps).toBe(7000);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                draft.write('8000');
                expect(await next.saveStepsDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(next.snapshot()?.data.nutrition?.[date]?.steps).toBe(8000);
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { next.close(); }
            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                const stored = evidence.device.recovery[name];
                if (stored !== undefined) expect(JSON.parse(stored).values).toBeNull();
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it.each([false, true])('uses current cardio and discards the conflicting draft when a session changes (deleted: %s)', async deleted => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const date = '2026-11-20';
            const name = 'draft:activity-cardio:' + date;
            const key = protectedDeviceKey(name, owner);
            const original = {
                id: 'existing-cardio', modality: 'bike', intensity: 'moderate', durationMinutes: 30,
                startedAt: new Date('2026-11-20T08:30:45').getTime(), notes: 'Originale',
            } as const;
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'cardio-session.upsert', date, session: original },
            })).toEqual({ kind: 'acknowledged' });
            const first = await openKindeOnlineFitnessRealm(options);
            let sealed: string | null;
            try {
                const earlier = await first.openCardioDraft(date, original.id);
                earlier.write({ ...earlier.initial.values, durationMinutes: '25', notes: 'Bozza precedente' });
                sealed = localStorage.getItem(key);
                expect(sealed).toMatch(/^tlb-sealed:v1:/);
            } finally { first.close(); }

            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: deleted ? { type: 'cardio-session.delete', date, sessionId: original.id, expected: original }
                    : { type: 'cardio-session.upsert', date, session: { ...original, durationMinutes: 40, notes: 'Dato attuale' } },
            })).toEqual({ kind: 'acknowledged' });

            const next = await openKindeOnlineFitnessRealm(options);
            try {
                if (deleted) await expect(next.openCardioDraft(date, original.id)).rejects.toBeInstanceOf(KindeDraftDiscarded);
                const draft = await next.openCardioDraft(date, deleted ? null : original.id);
                expect(draft.initial).toMatchObject({ sessionId: deleted ? null : original.id,
                    values: deleted ? { durationMinutes: '', notes: '' } : { durationMinutes: '40', notes: 'Dato attuale' } });
                expect(draft.hasRetainedInput).toBe(false);
                expect(localStorage.getItem(key)).not.toBe(sealed);
                expect(f.count('online_sync_receipts', uid)).toBe(2);

                draft.write({ ...draft.initial.values, modality: 'bike', intensity: 'moderate', durationMinutes: '45' });
                expect(await next.saveCardioDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                const sessions = next.snapshot()?.data.nutrition?.[date]?.cardioSessions;
                expect(sessions).toHaveLength(1);
                expect(sessions?.[0]).toMatchObject({ durationMinutes: 45 });
                if (deleted) expect(sessions?.[0]?.id).not.toBe(original.id);
                else expect(sessions?.[0]).toMatchObject({ id: original.id, notes: 'Dato attuale', startedAt: original.startedAt });
                expect(f.count('online_sync_receipts', uid)).toBe(3);

                const add = await next.openCardioDraft(date, null);
                expect(add.initial).toMatchObject({ sessionId: null, values: { durationMinutes: '', notes: '' } });
                expect(add.hasRetainedInput).toBe(false);
            } finally { next.close(); }

            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                const stored = evidence.device.recovery[name];
                if (stored !== undefined) expect(JSON.parse(stored).values).toBeNull();
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it.each(['sleep', 'measurement'] as const)('uses the verified %s for the draft’s original day and discards its conflicting input', async kind => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const date = '2026-11-20';
            const name = kind === 'sleep' ? 'draft_sleep' : 'draft_measurement';
            const key = protectedDeviceKey(name, owner);
            const first = await openKindeOnlineFitnessRealm(options);
            if (kind === 'sleep') {
                const draft = await first.openSleepDraft(date);
                draft.write({ ...draft.initial.values, sleepHours: '06:00' });
            } else {
                const draft = await first.openMeasurementDraft(date);
                draft.write({ ...draft.initial.values, weight: '80' });
            }
            const sealed = localStorage.getItem(key);
            expect(sealed).toMatch(/^tlb-sealed:v1:/);
            first.close();

            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 1),
                operation: { type: 'nutrition-day.patch', date, patch: kind === 'sleep' ? { sleepHours: '07:00' } : { weight: 85 } },
            })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const selectedDate = '2026-11-21';
                if (kind === 'sleep') {
                    const draft = await next.openSleepDraft(selectedDate);
                    expect(draft.initial).toMatchObject({ date, values: { sleepHours: '07:00' } });
                    expect(draft.hasRetainedInput).toBe(false);
                    expect(localStorage.getItem(key)).toBeNull();
                    expect(next.snapshot()?.data.nutrition?.[date]?.sleepHours).toBe('07:00');
                    draft.write({ ...draft.initial.values, sleepHours: '08:00' });
                    expect(await next.saveSleepDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                    expect(next.snapshot()?.data.nutrition?.[date]?.sleepHours).toBe('08:00');
                } else {
                    const draft = await next.openMeasurementDraft(selectedDate);
                    expect(draft.initial).toMatchObject({ date, values: { weight: '85' } });
                    expect(draft.hasRetainedInput).toBe(false);
                    expect(localStorage.getItem(key)).toBeNull();
                    expect(next.snapshot()?.data.nutrition?.[date]?.weight).toBe(85);
                    draft.write({ ...draft.initial.values, weight: '90' });
                    expect(await next.saveMeasurementDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                    expect(next.snapshot()?.data.nutrition?.[date]?.weight).toBe(90);
                }
                expect(next.snapshot()?.data.nutrition?.[selectedDate]).toBeUndefined();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { next.close(); }
            const grant = await unlockVaultForOwner(owner);
            try {
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(evidence.device.recovery[name]).toBeUndefined();
            } finally { grant.release(); }
        } finally { f.close(); }
    });
});
