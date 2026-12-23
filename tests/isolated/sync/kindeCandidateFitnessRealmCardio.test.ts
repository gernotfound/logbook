import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({
    getCachedCatalog: catalogSource.read,
}));
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { KindeCandidateBoundaryError } from '../../../src/lib/auth/kindeCandidateClient';
import { openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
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

    it('preserves cardio when a confirmed edit and removal both observe a stale session', async () => {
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
                const [key] = datedWitnessKeys();
                const before = localStorage.getItem(key);
                await second.submit({ type: 'cardio-session.upsert', date, session: { ...original, durationMinutes: 28 } });
                await expect(first.saveCardioDraft(draft)).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                expect(localStorage.getItem(key)).toBe(before);
                await expect(first.submit({ type: 'cardio-session.delete', date, sessionId: original.id, expected: original }))
                    .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                expect(fixture.count('online_sync_receipts', uid)).toBe(2);
                expect((await second.refresh()).data.nutrition?.[date]?.cardioSessions).toMatchObject([{ durationMinutes: 28 }]);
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

    it('fences stale steps edits and removal while keeping the other writer’s value', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        const date = '2026-10-12';
        const slot = protectedDeviceKey('draft:activity-steps:' + date, owner);
        try {
            await fixture.consent(uid);
            const first = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
            const second = await openKindeOnlineFitnessRealm({ ...browser(fixture), expected });
            try {
                const draft = await first.openStepsDraft(date);
                draft.write('8124');
                const original = localStorage.getItem(slot);
                await expect(second.openStepsDraft(date)).rejects.toThrow('un’altra scheda');
                const oldSteps = captureActivitySteps(first.snapshot()?.data.nutrition?.[date]);
                await second.submit({ type: 'activity-steps.set', date, steps: 5600, capturedAt: 2367 });
                await expect(first.saveStepsDraft(draft)).rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                expect(localStorage.getItem(slot)).toBe(original);
                await expect(first.submit({ type: 'activity-steps.clear', date, expected: oldSteps }))
                    .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                expect(fixture.count('online_sync_receipts', uid)).toBe(1);
                expect((await second.refresh()).data.nutrition?.[date]?.steps).toBe(5600);
            } finally { first.close(); second.close(); }
        } finally { fixture.close(); }
    });

});
