import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../fixtures/accountReplica/accountClient', () => {
    throw Error('Kinde realm must not load Account');
});
const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({
    getCachedCatalog: catalogSource.read,
}));
import { get } from 'idb-keyval';
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { openKindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { KindeCandidateBoundaryError } from '../../../src/lib/auth/kindeCandidateClient';
import { isVaultUnlocked } from '../../../src/lib/sync/secureArchiveSession';
import { createDefaultNutritionPlanning } from '../../../src/lib/nutritionDefaults';
import { registerKindeCandidateFitnessRealmTestSetup, uid, owner, expected, browser } from './kindeCandidateFitnessRealmFixture';

let online: boolean;
registerKindeCandidateFitnessRealmTestSetup(catalogSource, () => online, () => { online = true; });

describe('Kinde fitness realm: nutrition planning and offline readiness', () => {
    it('confirms a nutrition planning edit through encrypted local storage and a verified D1 receipt', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            const plan = { ...createDefaultNutritionPlanning(), weight: 78, onDaysCount: 3, notes: 'Prova' };
            await expect(realm.submit({
                type: 'nutrition-planning.replace', value: plan, origin: 'user-edited',
            })).resolves.toMatchObject({ kind: 'cloud-acknowledged' });
            expect(realm.snapshot()?.data).toMatchObject({
                nutritionPlanning: plan, nutritionPlanningOrigin: 'user-edited',
            });
            expect(await get('logbook:v2:' + owner)).toMatch(/^tlb-sealed:v1:/);
            expect(client.paths).toContain('/v1/sync/receipt');
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            expect(isVaultUnlocked(owner)).toBe(false);
            realm.close();
        } finally { fixture.close(); }
    });

    it('refuses new offline operations and needs fresh readiness even when connectivity returns', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            const before = client.paths.length;
            const sealed = await get('logbook:v2:' + owner);
            online = false;
            for (const height of ['181', '184']) {
                await expect(realm.submit({ type: 'profile.patch', patch: { height } }))
                    .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
                expect(realm.snapshot()).toBeNull();
                expect(isVaultUnlocked(owner)).toBe(false);
            }
            await expect(openKindeCandidateFitnessRealm({ ...client, expected }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(await get('logbook:v2:' + owner)).toBe(sealed);
            expect(client.paths).toHaveLength(before);
            expect(fixture.count('sync_receipts', uid)).toBe(0);

            online = true;
            expect(realm.snapshot()).toBeNull();
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '190' } }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(client.paths).toHaveLength(before);
            await realm.refresh();
            expect(realm.snapshot()?.data.profile?.height).toBeUndefined();
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '184' } }))
                .resolves.toEqual({ kind: 'cloud-acknowledged', operations: 1 });
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            await realm.refresh();
            expect(fixture.count('sync_receipts', uid)).toBe(1);
            expect(isVaultUnlocked(owner)).toBe(false);
            realm.close();
        } finally { fixture.close(); }
    });
});
