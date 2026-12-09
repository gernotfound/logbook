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
import { readLocal } from '../../../src/lib/sync/localArchiveBootstrap';
import { projectDocuments } from '../../../src/lib/sync/documentProjection';
import { parseSyncMeta } from '../../../src/lib/sync/semanticProjection';
import type { CachedGlobalCatalog } from '../../../src/types';
import { acquireCloudflareAccountKeyCandidate } from '../../../src/lib/sync/cloudflareAccountKeyCandidate';
import { readAuthenticatedCloudflareCheckpoint } from '../../../src/lib/sync/cloudReplicaCheckpoint';
import { createCloudflareReplicaTransport } from '../../../src/lib/sync/cloudReplicaTransport';
import { preserveKindeCandidateRetiredReplicaTransferDraft } from '../../../src/lib/sync/kindeCandidateRetiredReplicaTransferDraft';
import type { RetiredReplicaTransferDraft } from '../../../src/lib/sync/retiredReplicaTransferDraftRecord';
import { createDefaultNutritionPlanning } from '../../../src/lib/nutritionDefaults';
import { registerKindeCandidateFitnessRealmTestSetup, uid, owner, expected, catalog, browser } from './kindeCandidateFitnessRealmFixture';

let online: boolean;
registerKindeCandidateFitnessRealmTestSetup(catalogSource, () => online, () => { online = true; });

describe('Kinde fitness realm: nutrition planning and offline replica handoff', () => {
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

    it('journals two edits offline with no HTTP, then reconciles exactly once on reconnect', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const realm = await openKindeCandidateFitnessRealm({ ...client, expected });
            const before = client.paths.length;
            online = false;
            for (const [index, height] of ['181', '184'].entries()) {
                await expect(realm.submit({ type: 'profile.patch', patch: { height } }))
                    .resolves.toEqual({ kind: 'local-pending', pendingCount: index + 1 });
                expect(realm.snapshot()?.data.profile?.height).toBe(height);
                expect(isVaultUnlocked(owner)).toBe(false);
            }
            expect(client.paths).toHaveLength(before);
            expect(fixture.count('sync_receipts', uid)).toBe(0);
            const sealed = await get('logbook:v2:' + owner);
            expect(sealed).toMatch(/^tlb-sealed:v1:/);
            await expect(openKindeCandidateFitnessRealm({ ...client, expected }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(await get('logbook:v2:' + owner)).toBe(sealed);
            expect(client.paths).toHaveLength(before);

            online = true;
            expect(realm.snapshot()).toBeNull();
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '190' } }))
                .rejects.toBeInstanceOf(KindeCandidateBoundaryError);
            expect(client.paths).toHaveLength(before);
            await expect(realm.refresh()).resolves.toMatchObject({ data: { profile: { height: '184' } } });
            const receipts = fixture.count('sync_receipts', uid);
            expect(receipts).toBe(1);
            await realm.refresh();
            expect(fixture.count('sync_receipts', uid)).toBe(receipts);
            expect(isVaultUnlocked(owner)).toBe(false);
            realm.close();
        } finally { fixture.close(); }
    });

    it('completes retired handoff after another enrollment advances the registry before the first claim', async () => {
        const fixture = await createCloudKeyHttpFixture([uid]);
        try {
            await fixture.consent(uid);
            const client = browser(fixture);
            const request = { ...client, expected };
            const realm = await openKindeCandidateFitnessRealm(request);
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '180' } }))
                .resolves.toEqual({ kind: 'cloud-acknowledged', operations: 1 });
            online = false;
            await expect(realm.submit({ type: 'profile.patch', patch: { height: '183' } }))
                .resolves.toEqual({ kind: 'local-pending', pendingCount: 1 });
            realm.close();
            online = true;

            const transport = createCloudflareReplicaTransport(client.send);
            const csrf = fixture.sessions.get(uid)!.csrf;
            const initialControl = await transport.control();
            const [slot, original] = Object.entries(initialControl.replicas).find(([, entry]) => entry.status === 'active')!;
            const { replicaId, generation, lastSeq, checkpointAtMs, leaseUntilMs } = original;
            await expect(transport.replayStoredRetirement({
                mutationId: crypto.randomUUID(), expectedRevision: initialControl.revision,
                expectedFenceEpoch: initialControl.fenceEpoch, consentRevision: initialControl.consentRevision,
                replica: { slot, replicaId, generation },
                confirmation: { lastSeq, checkpointAtMs, leaseUntilMs },
            }, csrf)).resolves.toMatchObject({ action: 'retire' });

            const accountKey = await acquireCloudflareAccountKeyCandidate({
                expected: { uid, fenceEpoch: 1, consentRevision: 1 },
                purpose: 'recovery-inspect', stillCurrent: client.stillCurrent,
                csrfToken: () => csrf, send: client.send,
            });
            try {
                const before = await transport.scanAll();
                const verified = await readAuthenticatedCloudflareCheckpoint(
                    async () => before, uid, accountKey, 1, client.stillCurrent,
                );
                const beforePreservation = await unlockVaultForOwner(owner);
                try {
                    const local = (await readLocal(owner))!;
                    const cloudRoot = verified.documents.get('')!;
                    const projected = projectDocuments(local.baseline, catalog as CachedGlobalCatalog).get('')!;
                    expect(cloudRoot.business.legalConsent).toBeNull();
                    expect(local.baseline.legalConsent).toEqual(local.data.legalConsent);
                    expect(projected.nutritionPlanning).toEqual({});
                    expect({ ...projected, legalConsent: null, nutritionPlanning: null }).toEqual(cloudRoot.business);
                    expect(parseSyncMeta(local.syncMetaByDocument[''])).toEqual(parseSyncMeta(cloudRoot.sync));
                } finally { beforePreservation.release(); }

                const saved = await preserveKindeCandidateRetiredReplicaTransferDraft(request);
                const grant = await unlockVaultForOwner(owner);
                let draft: RetiredReplicaTransferDraft | undefined;
                try {
                    const local = (await readLocal(owner))!;
                    draft = local.retiredReplicaTransferDraft;
                    expect(draft?.sourcePending).toHaveLength(1);
                    expect(local.cloudflareReplicaClaim).toBeUndefined();
                } finally { grant.release(); }

                const beforePeer = await transport.control();
                expect(beforePeer.revision).toBe(saved.cloudRevision);
                const competing = await transport.claimCheckpoint(
                    verified, beforePeer, crypto.randomUUID(), null, crypto.randomUUID(), csrf,
                );
                expect(competing.revision).toBeGreaterThan(saved.cloudRevision);
                expect((await transport.scanAll()).documents).toEqual(before.documents);
                expect(fixture.count('sync_receipts', uid)).toBe(1);

                const reopened = await openKindeCandidateFitnessRealm(request);
                expect(reopened.snapshot()?.data.profile?.height).toBe('183');
                expect(fixture.count('sync_receipts', uid)).toBe(2);

                const after = await readAuthenticatedCloudflareCheckpoint(
                    () => transport.scanAll(), uid, accountKey, 1, client.stillCurrent,
                );
                expect(after.documents.get('')?.business).toMatchObject({
                    profile: { height: '183' }, legalConsent: null, nutritionPlanning: null,
                });
                const persisted = await unlockVaultForOwner(owner);
                try {
                    const local = (await readLocal(owner))!;
                    expect(local.replica?.replicaId).not.toBe(replicaId);
                    expect(local.replica?.replicaId).not.toBe(competing.replica.replicaId);
                    expect(local.pending).toEqual([]);
                    expect(local.cloudflareReplicaClaim).toBeUndefined();
                    expect(local.cloudflareDelivery).toBeUndefined();
                    expect(local.retiredReplicaTransferDraft).toEqual(draft);
                    expect(local.data.legalConsent).toEqual(draft?.sourceData.legalConsent);
                } finally { persisted.release(); }
                reopened.close();
            } finally { accountKey.fill(0); }
            expect(client.paths.filter(path => path === '/v1/sync/commit')).toHaveLength(2);
            expect(isVaultUnlocked(owner)).toBe(false);
        } finally { fixture.close(); }
    });

});
