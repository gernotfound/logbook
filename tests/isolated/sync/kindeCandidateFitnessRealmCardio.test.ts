import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({
    getCachedCatalog: catalogSource.read,
}));
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { KindeDraftDiscarded } from '../../../src/lib/auth/kindeCandidateCatalogDraft';
import { openKindeOnlineFitnessRealm, type KindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { isVaultUnlocked } from '../../../src/lib/sync/secureArchiveSession';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';
import { captureActivitySteps } from '../../../src/lib/activity';
import { requiredUpdateRecoveryRegistry } from '../../../src/lib/sync/requiredUpdateRecovery';
import { registerKindeCandidateFitnessRealmTestSetup, uid, owner, expected, datedWitnessKeys, browser } from './kindeCandidateFitnessRealmFixture';

let online: boolean;
registerKindeCandidateFitnessRealmTestSetup(catalogSource, () => online, () => { online = true; });

describe('Kinde fitness realm: cardio and steps recovery', () => {
    it('recovers a Kinde cardio draft and saves it without replacing steps or sleep', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const date = '2026-10-12';
        try {
            await fixture.consent(uid);
            const first = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
            try {
                await first.submit([
                    { type: 'activity-steps.set', date, steps: 4200 },
                    { type: 'nutrition-day.patch', date, patch: { sleepHours: '07:00' } },
                ]);
                const draft = await first.openCardioDraft(date, null);
                draft.write({ ...draft.initial.values, modality: 'bike', durationMinutes: '35',
                    intensity: 'moderate', distanceKm: '8,2', notes: 'Sessione fixture' });
                expect(datedWitnessKeys()).toHaveLength(1);
            } finally { first.close(); }
            const reopened = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
            try {
                const draft = await reopened.openCardioDraft(date, null);
                expect(draft.initial.values).toMatchObject({ modality: 'bike', durationMinutes: '35', distanceKm: '8,2' });
                await expect(reopened.saveCardioDraft(draft)).resolves.toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                expect(reopened.snapshot()?.data.nutrition?.[date]).toMatchObject({
                    steps: 4200, sleepHours: '07:00',
                    cardioSessions: [{ modality: 'bike', durationMinutes: 35, intensity: 'moderate', distanceKm: 8.2 }],
                });
                expect(fixture.count('online_sync_receipts', uid)).toBe(2);
                expect(datedWitnessKeys()).toEqual([]);
            } finally { reopened.close(); }
        } finally { fixture.close(); }
    });

    it('saves the last written cardio but refuses a removal confirmed on other values', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const date = '2026-10-12';
        const original = { id: 'bike-example', modality: 'bike', durationMinutes: 35, intensity: 'moderate' } as const;
        try {
            await fixture.consent(uid);
            const first = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
            const second = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
            try {
                await first.submit({ type: 'cardio-session.upsert', date, session: original });
                await second.refresh();
                const draft = await first.openCardioDraft(date, original.id);
                draft.write({ ...draft.initial.values, durationMinutes: '40' });
                await second.submit({ type: 'cardio-session.upsert', date, session: { ...original, durationMinutes: 28 } });
                await expect(first.saveCardioDraft(draft)).resolves.toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                expect(datedWitnessKeys()).toEqual([]);
                await expect(first.submit({ type: 'cardio-session.delete', date, sessionId: original.id, expected: original }))
                    .rejects.toThrow();
                expect(fixture.count('online_sync_receipts', uid)).toBe(3);
                expect((await second.refresh()).data.nutrition?.[date]?.cardioSessions).toMatchObject([{ durationMinutes: 40 }]);
            } finally { first.close(); second.close(); }
        } finally { fixture.close(); }
    });

    it('recovers the separately witnessed steps draft and acknowledges only the selected day', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const date = '2026-10-12';
        const slot = protectedDeviceKey('draft:activity-steps:' + date, owner);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const first = await openKindeOnlineFitnessRealm({ ...client, expected });
            try {
                await first.submit({ type: 'nutrition-day.patch', date, patch: { sleepHours: '07:00' } });
                const draft = await first.openStepsDraft(date);
                draft.write('8124');
                const [key] = datedWitnessKeys();
                const initialDraft = localStorage.getItem(slot);
                const witness = localStorage.getItem(key);
                expect(initialDraft).toMatch(/^tlb-sealed:v1:/);
                expect(witness).toMatch(/^tlb-sealed:v1:/);
                expect(witness).not.toBe(initialDraft);
                requiredUpdateRecoveryRegistry.captureAll();
                expect(localStorage.getItem(slot)).toBe(initialDraft);
                expect(localStorage.getItem(key)).toBe(witness);
            } finally { first.close(); }
            const reopened = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
            try {
                const draft = await reopened.openStepsDraft(date);
                expect(draft.initial).toMatchObject({ date, steps: '8124', submitted: false });
                await expect(reopened.saveStepsDraft(draft)).resolves.toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                expect(reopened.snapshot()?.data.nutrition?.[date]).toMatchObject({ steps: 8124, sleepHours: '07:00' });
                expect(fixture.count('online_sync_receipts', uid)).toBe(2);
                expect(datedWitnessKeys()).toEqual([]);
                expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
                expect(isVaultUnlocked(owner)).toBe(false);
            } finally { reopened.close(); }
        } finally { fixture.close(); }
    });

    it('saves the last written steps but refuses a removal confirmed on other values', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const date = '2026-10-12';
        try {
            await fixture.consent(uid);
            const first = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
            const second = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
            try {
                const draft = await first.openStepsDraft(date);
                draft.write('8124');
                await expect(second.openStepsDraft(date)).rejects.toThrow('un’altra scheda');
                const oldSteps = captureActivitySteps(first.snapshot()?.data.nutrition?.[date]);
                await second.submit({ type: 'activity-steps.set', date, steps: 5600, capturedAt: 2367 });
                await expect(first.saveStepsDraft(draft)).resolves.toMatchObject({
                    outcome: { kind: 'cloud-acknowledged' }, draftCleared: true,
                });
                expect(datedWitnessKeys()).toEqual([]);
                await expect(first.submit({ type: 'activity-steps.clear', date, expected: oldSteps }))
                    .rejects.toThrow();
                expect(fixture.count('online_sync_receipts', uid)).toBe(2);
                expect((await second.refresh()).data.nutrition?.[date]?.steps).toBe(8124);
            } finally { first.close(); second.close(); }
        } finally { fixture.close(); }
    });

    describe('cardio draft of a recorded session', () => {
        const date = '2026-10-12';
        const at = (hour: number) => new Date(2026, 9, 12, hour, 15, 42).getTime();
        const bike = { id: 'bike', modality: 'bike', durationMinutes: 35, intensity: 'moderate', startedAt: at(18) } as const;
        const run = { id: 'run', modality: 'run', durationMinutes: 20, intensity: 'high' } as const;
        async function withSessions(work: (realm: KindeCandidateFitnessRealm, open: () => Promise<KindeCandidateFitnessRealm>) => Promise<void>) {
            const fixture = await createCloudKeyHttpFixture([uid]);
            const open = () => openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
            try {
                await fixture.consent(uid);
                const realm = await open();
                try {
                    await realm.submit([bike, run].map(session => ({ type: 'cardio-session.upsert' as const, date, session })));
                    await work(realm, open);
                } finally { realm.close(); }
            } finally { fixture.close(); }
        }
        const saved = (realm: KindeCandidateFitnessRealm, id: string) =>
            realm.snapshot()?.data.nutrition?.[date]?.cardioSessions?.find(session => session.id === id);

        it('keeps the exact start when only other fields change, and replaces it with the new time', () => withSessions(async realm => {
            const first = await realm.openCardioDraft(date, 'bike');
            expect(first.initial).toMatchObject({ sessionId: 'bike', submitted: false, values: { modality: 'bike', startTime: '18:15' } });
            first.write({ ...first.initial.values, durationMinutes: '50' });
            await realm.saveCardioDraft(first);
            expect(saved(realm, 'bike')).toMatchObject({ durationMinutes: 50, startedAt: at(18) });
            const second = await realm.openCardioDraft(date, 'bike');
            second.write({ ...second.initial.values, startTime: '07:30' });
            await realm.saveCardioDraft(second);
            expect(saved(realm, 'bike')?.startedAt).toBe(new Date(2026, 9, 12, 7, 30).getTime());
            expect(saved(realm, 'run')).toMatchObject(run);
        }));

        it('asks to finish the open draft before another session of the same day', () => withSessions(async realm => {
            const draft = await realm.openCardioDraft(date, 'bike');
            draft.write({ ...draft.initial.values, notes: 'Da finire' });
            draft.close();
            await expect(realm.openCardioDraft(date, 'run')).rejects.toThrow('Riprendi prima la bozza cardio');
            const again = await realm.openCardioDraft(date, null);
            expect(again.initial).toMatchObject({ sessionId: 'bike', values: { notes: 'Da finire' } });
            again.discard();
            const other = await realm.openCardioDraft(date, 'run');
            expect(other.initial).toMatchObject({ sessionId: 'run', values: { notes: '' } });
            other.close();
        }));

        it('drops the draft of a session deleted elsewhere and never records it again', () => withSessions(async (realm, open) => {
            const draft = await realm.openCardioDraft(date, 'bike');
            draft.write({ ...draft.initial.values, notes: 'Da finire' });
            draft.close();
            const other = await open();
            try { await other.submit({ type: 'cardio-session.delete', date, sessionId: 'bike', expected: saved(other, 'bike')! }); }
            finally { other.close(); }
            await realm.refresh();
            await expect(realm.openCardioDraft(date, 'bike')).rejects.toBeInstanceOf(KindeDraftDiscarded);
            await expect(realm.openCardioDraft(date, 'bike')).rejects.toThrow('non disponibile per questo giorno');
            const fresh = await realm.openCardioDraft(date, null);
            expect(fresh.initial).toMatchObject({ sessionId: null, values: { notes: '' } });
            expect(fresh.hasRetainedInput).toBe(false);
            fresh.close();
            expect(saved(realm, 'bike')).toBeUndefined();
        }));

        it('refuses a day that does not exist or has not come yet', () => withSessions(async realm => {
            await expect(realm.openCardioDraft('2026-02-30', null)).rejects.toThrow();
            await expect(realm.openCardioDraft('2999-01-01', null)).rejects.toThrow();
        }));
    });
});
