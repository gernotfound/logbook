import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
const catalogSource = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/lib/catalog/catalogService', () => ({ getCachedCatalog: catalogSource.read }));
vi.mock('../../fixtures/accountReplica/accountClient', () => { throw Error('Recovery preflight must not load Account'); });
import { get } from 'idb-keyval';
import { UserDataSchema } from '../../../src/lib/schema';
import type { UserData } from '../../../src/types';
import { sealCloudDocument } from '../../../src/lib/sync/cloudDocumentCipher';
import type { CloudReplicaControlSnapshot } from '../../../src/lib/sync/cloudReplicaTransport';
import { projectDocuments } from '../../../src/lib/sync/documentProjection';
import { commitLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { preflightRetiredReplicaRecovery } from '../../../src/lib/sync/retiredReplicaRecoveryPreflight';
import { buildRetiredReplicaConflictCapsule, stageRetiredReplicaConflictCapsule } from '../../../src/lib/sync/retiredReplicaConflictCapsule';
import { buildRetiredReplicaTransferDraft, stageRetiredReplicaTransferDraft } from '../../../src/lib/sync/retiredReplicaTransferDraft';
import { adoptRetiredReplicaHandoff, matchRetiredReplicaDraftCloud } from '../../../src/lib/sync/retiredReplicaHandoff';
import { stageCloudflareReplicaClaim, resumeCloudflareReplicaClaim } from '../../../src/lib/sync/cloudReplicaClaimRecovery';
import { prepareCloudflareCommit } from '../../../src/lib/sync/cloudReplicaCommit';
import { readAccountCloudDocument } from '../../../src/lib/sync/cloudDocumentRead';
import { CloudReplicaCapacityError, CloudReplicaTransportError } from '../../../src/lib/sync/cloudReplicaTransport';
import { recordRetiredReplicaConflictDecision } from '../../../src/lib/sync/retiredReplicaConflictDecisions';
import { lockAllVaults } from '../../../src/lib/sync/secureArchiveSession';
import { updateArchiveRecord } from '../../../src/lib/sync/secureArchiveRepository';
import { applySemanticOperations, diffDocuments, parseSyncMeta } from '../../../src/lib/sync/semanticProjection';
import { registerRetiredReplicaRecoveryFixture, uid, owner, storageKey, expectedFrontier, accountKey, legal, data, catalog, control, checkpoint, competingEntitySources } from './retiredReplicaRecoveryFixture';

registerRetiredReplicaRecoveryFixture(catalogSource);

describe('retired replica handoff to a new causal actor', () => {
    const successor = { slot: 's04', replicaId: 'new-device-replica', generation: 1,
        leaseUntilMs: Date.now() + 86_400_000, checkpointAtMs: Date.now() };

    it('normalizes empty new-day collections without stamping over a concurrent meal', () => {
        const path = 'nutrition_months/2026-11';
        const date = '2026-11-14';
        const base = new Map([[path, {}]]);
        const empty = new Map([[path, { [date]: { date, weight: 70,
            meals: [], supplementsIntake: [], cardioSessions: [] } }]]);
        const withMeal = new Map([[path, { [date]: { date, weight: 70, meals: [{
            id: 'meal-peer', name: 'Pasto', meal: 'pranzo', quantity: 1,
            kcal: 100, carbs: 10, pro: 5, fat: 3,
        }], supplementsIntake: [], cardioSessions: [] } }]]);
        const mine = diffDocuments(base, empty, 's03', 1, { s03: 1 });
        const peer = diffDocuments(base, withMeal, 's01', 1, { s01: 1 });
        expect(mine.some(op => op.path[1] === 'meals')).toBe(false);
        for (const ordered of [[...mine, ...peer], [...peer, ...mine]]) {
            const result = applySemanticOperations(base, ordered).documents.get(path)?.[date];
            expect(result).toMatchObject({ weight: 70, meals: [expect.objectContaining({ id: 'meal-peer' })],
                supplementsIntake: [], cardioSessions: [] });
        }
    });

    async function staged() {
        const original = (await readLocal(owner))!;
        const cloud = await checkpoint();
        const draft = buildRetiredReplicaTransferDraft(uid, original, cloud, control(), catalog);
        await stageRetiredReplicaTransferDraft(owner, original, draft, () => true);
        const prepared = (await readLocal(owner))!;
        const intent = await stageCloudflareReplicaClaim(owner, cloud, control(), successor.replicaId,
            () => true, prepared.revision);
        return { cloud, draft, intent, source: (await readLocal(owner))! };
    }

    it('atomically resequences a recovered business edit and preserves the old journal across a reopened vault', async () => {
        const { cloud, draft, intent, source } = await staged();
        lockAllVaults();
        const grant = await (await import('../../../src/lib/sync/secureArchiveSession')).unlockVaultForOwner(owner);
        try {
            const reopened = (await readLocal(owner))!;
            expect(reopened).toEqual(source);
            const after = await adoptRetiredReplicaHandoff(owner, { identity: successor, baseSeq: 0 },
                cloud, catalog, intent.mutationId, reopened, () => true);
            expect(after.replica).toEqual(successor);
            expect(after.actorId).toBe('s04');
            expect(after.actorSeq).toBeGreaterThan(0);
            expect(after.pending).toEqual(expect.arrayContaining([expect.objectContaining({ actorId: 's04' })]));
            expect(after.data.profile?.height).toBe('171');
            expect(after.baseline.profile?.height).toBe('170');
            expect(after.cloudflareReplicaClaim).toBeUndefined();
            expect(after.retiredReplicaTransferDraft).toEqual(draft);
            expect(after.retiredReplicaTransferDraft?.sourcePending).toEqual(source.pending);
            expect((await readLocal(owner))!).toEqual(after);
            expect(await get<string>(storageKey)).not.toContain('retiredReplicaTransferDraft');
        } finally { grant.release(); }
    });

    it('rejects stale snapshots, foreign claim, changed local journal and session changes without touching ciphertext', async () => {
        const { cloud, draft, intent, source } = await staged();
        expect(matchRetiredReplicaDraftCloud(draft, cloud)).toBe(true);
        const old = await get(storageKey);
        const wrong = { ...cloud, documents: new Map(cloud.documents) };
        wrong.documents.set('', { ...cloud.documents.get('')!, business: { profile: { height: '999' } } });
        await expect(adoptRetiredReplicaHandoff(owner, { identity: successor, baseSeq: 0 },
            wrong, catalog, intent.mutationId, source, () => true)).rejects.toThrow();
        await expect(adoptRetiredReplicaHandoff(owner, { identity: successor, baseSeq: 0 },
            cloud, catalog, 'different-claim', source, () => true)).rejects.toThrow();
        await expect(adoptRetiredReplicaHandoff(owner, { identity: successor, baseSeq: 0 },
            cloud, catalog, intent.mutationId, source, () => false)).rejects.toThrow();
        expect(await get(storageKey)).toBe(old);
        await commitLocal(owner, data(172), source.data);
        const changed = await get(storageKey);
        await expect(adoptRetiredReplicaHandoff(owner, { identity: successor, baseSeq: 0 },
            cloud, catalog, intent.mutationId, source, () => true)).rejects.toThrow(/concorrente/);
        expect(await get(storageKey)).toBe(changed);
    });

    it('replays the exact staged D1 claim, checks the live membership and re-sequences only after AEAD proof', async () => {
        const { cloud, draft, intent } = await staged();
        const replicaControl = { ...control(), revision: 9, replicas: {
            ...control().replicas,
            s04: { ...successor, status: 'active' as const, lastSeq: 0, checkpointClock: {} },
        } };
        const transport = {
            replayStoredClaim: vi.fn(async () => ({ mutationId: intent.mutationId,
                action: 'register' as const, revision: 9, currentRevision: 9,
                reconciliationRequired: false, replayed: true, baseSeq: 0, replica: successor })),
            claimMutationOutcome: vi.fn(),
            control: vi.fn(async () => replicaControl),
            scanAll: vi.fn(async () => ({ revision: 9, fenceEpoch: 5, consentRevision: 1,
                documents: [...cloud.documents].map(([path, document]) => ({ path, revision: 9,
                    document: sealCloudDocument(accountKey, uid, path, document.business, parseSyncMeta(document.sync)) })),
            })),
        };
        const outcome = await resumeCloudflareReplicaClaim(owner, accountKey, transport,
            'csrf-token', () => true);
        expect(outcome).toBe('adopted');
        expect(transport.replayStoredClaim).toHaveBeenCalledWith(intent, 'csrf-token');
        expect(transport.claimMutationOutcome).not.toHaveBeenCalled();
        expect(transport.control).toHaveBeenCalledTimes(2);
        const saved = (await readLocal(owner))!;
        expect(saved.replica).toEqual(successor);
        expect(saved.pending.every(op => op.actorId === 's04')).toBe(true);
        expect(saved.retiredReplicaTransferDraft).toEqual(draft);
        const { batch } = prepareCloudflareCommit(uid, saved.pending, {
            revision: 9, fenceEpoch: 5, consentRevision: 1,
            documents: [{ path: '', revision: 9, document: sealCloudDocument(accountKey, uid, '',
                cloud.documents.get('')!.business, parseSyncMeta(cloud.documents.get('')!.sync)) }],
        }, replicaControl, successor, 'handoff-batch-0001', accountKey, () => true);
        expect(batch.replica).toEqual({ slot: 's04', replicaId: successor.replicaId, generation: 1 });
        expect(batch.lastSeq).toBe(saved.actorSeq);
        expect(readAccountCloudDocument(batch.documents[0].document, 'retired handoff test', uid, '', accountKey)
            .business.profile).toMatchObject({ height: '171' });
    });

    it('matches a null cloud consent field while preserving separately trusted local consent', async () => {
        const original = (await readLocal(owner))!;
        const cloud = await checkpoint();
        const root = cloud.documents.get('')!;
        const withCloudConsent = (consent: unknown) => ({ ...cloud, documents: new Map(cloud.documents)
            .set('', { ...root, business: { ...root.business, legalConsent: consent } }) });
        expect(preflightRetiredReplicaRecovery(uid, original, withCloudConsent(null), control(), catalog))
            .toMatchObject({ kind: 'baseline-unchanged' });
        expect(preflightRetiredReplicaRecovery(uid, original,
            withCloudConsent({ ...legal, acceptedAt: '2026-11-17T00:00:00.000Z' }), control(), catalog))
            .toMatchObject({ kind: 'reconciliation-required', reason: 'cloud-diverged' });
        expect(preflightRetiredReplicaRecovery(uid, {
            ...original, data: { ...original.data, legalConsent: { ...legal, acceptedAt: '2026-11-17T00:00:00.000Z' } },
        }, withCloudConsent(null), control(), catalog))
            .toMatchObject({ kind: 'reconciliation-required', reason: 'local-replay-diverged' });
    });

    it('matches only an absent plan without losing any saved planning field or origin', async () => {
        const original = (await readLocal(owner))!;
        const snapshot = await checkpoint();
        const root = snapshot.documents.get('')!;
        // The helper projects a local default. The real D1 writer seals null.
        const cloud = { ...snapshot, documents: new Map(snapshot.documents).set('', {
            ...root, business: { ...root.business, nutritionPlanning: null, nutritionPlanningOrigin: null },
        }) };
        const preview = (planning: Pick<UserData, 'nutritionPlanning' | 'nutritionPlanningOrigin'>) =>
            preflightRetiredReplicaRecovery(uid, {
                ...original, baseline: { ...original.baseline, ...planning }, data: { ...original.data, ...planning },
            }, cloud, control(), catalog);

        expect(preview({ nutritionPlanning: {} as UserData['nutritionPlanning'] }))
            .toMatchObject({ kind: 'baseline-unchanged' });
        expect(preview({ nutritionPlanning: { notes: 'Piano già salvato' } as UserData['nutritionPlanning'] }))
            .toMatchObject({ kind: 'reconciliation-required', reason: 'cloud-diverged' });
        expect(preview({ nutritionPlanning: {} as UserData['nutritionPlanning'], nutritionPlanningOrigin: 'user-edited' }))
            .toMatchObject({ kind: 'reconciliation-required', reason: 'cloud-diverged' });
    });

    it.each(['rollback', 'document', 'metadata', 'active-lineage', 'possible-lost-ack'] as const)(
        'preserves the unclaimed transfer and ciphertext if first staging sees %s', async reason => {
            const original = (await readLocal(owner))!;
            const cloud = await checkpoint();
            const draft = buildRetiredReplicaTransferDraft(uid, original, cloud, control(), catalog);
            await stageRetiredReplicaTransferDraft(owner, original, draft, () => true);
            const before = (await readLocal(owner))!;
            const ciphertext = await get(storageKey);
            const revision = reason === 'rollback' ? 7 : 9;
            const candidate = { ...cloud, revision, documents: new Map(cloud.documents) };
            const root = cloud.documents.get('')!;
            if (reason === 'document') candidate.documents.set('', { ...root, business: { ...root.business,
                profile: { height: '178' } } });
            if (reason === 'metadata') candidate.documents.set('', { ...root, sync: { ...parseSyncMeta(root.sync),
                clock: { s05: 1 } } });
            const nextControl = { ...control(reason === 'active-lineage' ? { status: 'active' }
                : reason === 'possible-lost-ack' ? { lastSeq: before.pending[0].seq } : {}), revision };
            await expect(stageCloudflareReplicaClaim(owner, candidate, nextControl,
                successor.replicaId, () => true, before.revision)).rejects.toThrow(/rientro D1 sospeso/);
            expect(await get(storageKey)).toBe(ciphertext);
            expect(await readLocal(owner)).toEqual(before);
        },
    );

    it('re-stages an uncommitted retired transfer after a membership-only revision change', async () => {
        const { cloud, draft, intent, source } = await staged();
        const newer = { ...control(), revision: 9 };
        const claimed = { ...newer, revision: 10, replicas: {
            ...newer.replicas,
            s04: { ...successor, status: 'active' as const, lastSeq: 0, checkpointClock: {} },
        } };
        let latestControl: CloudReplicaControlSnapshot = newer;
        const transport = {
            replayStoredClaim: vi.fn(async (request: typeof intent) => {
                if (request.mutationId === intent.mutationId) throw new CloudReplicaTransportError(409);
                latestControl = claimed;
                return { mutationId: request.mutationId, action: 'register' as const,
                    revision: 10, currentRevision: 10, reconciliationRequired: false,
                    replayed: false, baseSeq: 0, replica: successor };
            }),
            claimMutationOutcome: vi.fn(async () => ({
                outcome: 'not-committed' as const, currentRevision: 9,
            })),
            control: vi.fn(async () => latestControl),
            scanAll: vi.fn(async () => ({ revision: latestControl.revision, fenceEpoch: 5, consentRevision: 1,
                documents: [...cloud.documents].map(([path, document]) => ({ path, revision: 8,
                    document: sealCloudDocument(accountKey, uid, path, document.business, parseSyncMeta(document.sync)) })),
            })),
        };

        expect(await resumeCloudflareReplicaClaim(owner, accountKey, transport, 'csrf-token', () => true))
            .toBe('retry-staged');
        expect(transport.claimMutationOutcome).toHaveBeenCalledWith(intent, 'csrf-token');
        expect(transport.control).toHaveBeenCalledTimes(2);
        expect(transport.replayStoredClaim).toHaveBeenCalledOnce();
        const stored = (await readLocal(owner))!;
        expect(stored.cloudflareReplicaClaim).toMatchObject({ expectedRevision: 9, currentReplica: intent.currentReplica });
        expect(stored.cloudflareReplicaClaim?.mutationId).not.toBe(intent.mutationId);
        expect(stored.retiredReplicaTransferDraft).toEqual(draft);
        expect(stored.pending).toEqual(source.pending);
        expect(stored.replica).toEqual(source.replica);

        expect(await resumeCloudflareReplicaClaim(owner, accountKey, transport, 'csrf-token', () => true)).toBe('adopted');
        expect(transport.replayStoredClaim).toHaveBeenNthCalledWith(2, stored.cloudflareReplicaClaim, 'csrf-token');
        const adopted = (await readLocal(owner))!;
        expect(adopted.replica).toEqual(successor);
        expect(adopted.data.profile?.height).toBe('171');
        expect(adopted.pending.every(op => op.actorId === 's04')).toBe(true);
        expect(adopted.retiredReplicaTransferDraft).toEqual(draft);
        expect(adopted.cloudflareReplicaClaim).toBeUndefined();
    });

    it.each(['changed-document', 'possible-lost-ack'] as const)(
        'keeps the original ciphertext and claim when a retired rebase sees %s', async reason => {
            const { cloud, intent, source } = await staged();
            const oldCiphertext = await get(storageKey);
            const transport = {
                replayStoredClaim: vi.fn(async () => { throw new CloudReplicaTransportError(409); }),
                claimMutationOutcome: vi.fn(async () => ({ outcome: 'not-committed' as const, currentRevision: 9 })),
                control: vi.fn(async () => ({
                    ...control(reason === 'possible-lost-ack' ? { lastSeq: source.pending[0].seq } : {}), revision: 9,
                })),
                scanAll: vi.fn(async () => ({ revision: 9, fenceEpoch: 5, consentRevision: 1,
                    documents: [...cloud.documents].map(([path, item]) => ({ path, revision: 9,
                        document: sealCloudDocument(accountKey, uid, path,
                            reason === 'changed-document' ? { ...item.business, profile: { height: '176' } } : item.business,
                            parseSyncMeta(item.sync)) })),
                })),
            };

            expect(await resumeCloudflareReplicaClaim(owner, accountKey, transport, 'csrf-token', () => true))
                .toBe('reconciliation-required');
            expect(transport.replayStoredClaim).toHaveBeenCalledOnce();
            expect(transport.claimMutationOutcome).toHaveBeenCalledWith(intent, 'csrf-token');
            expect(transport.scanAll).toHaveBeenCalledOnce();
            expect(await get(storageKey)).toBe(oldCiphertext);
            expect(await readLocal(owner)).toEqual(source);
        },
    );

    it('stops after an unexpected concurrent old-actor edit even if the claim response was successful', async () => {
        const { cloud, intent, source } = await staged();
        const transport = {
            replayStoredClaim: vi.fn(async () => {
                await commitLocal(owner, data(172), source.data);
                return { mutationId: intent.mutationId, action: 'register' as const,
                    revision: 9, currentRevision: 9, reconciliationRequired: false,
                    replayed: false, baseSeq: 0, replica: successor };
            }),
            claimMutationOutcome: vi.fn(),
            control: vi.fn(async () => ({ ...control(), revision: 9, replicas: {
                ...control().replicas,
                s04: { ...successor, status: 'active' as const, lastSeq: 0, checkpointClock: {} },
            } })),
            scanAll: vi.fn(async () => ({ revision: 9, fenceEpoch: 5, consentRevision: 1,
                documents: [...cloud.documents].map(([path, document]) => ({ path, revision: 9,
                    document: sealCloudDocument(accountKey, uid, path, document.business, parseSyncMeta(document.sync)) })),
            })),
        };
        expect(await resumeCloudflareReplicaClaim(owner, accountKey, transport, 'csrf-token', () => true))
            .toBe('reconciliation-required');
        expect(transport.scanAll).not.toHaveBeenCalled();
        const after = (await readLocal(owner))!;
        expect(after.replica).toEqual(source.replica);
        expect(after.cloudflareReplicaClaim).toEqual(intent);
        expect(after.data.profile?.height).toBe('172');
    });

    it('keeps the old encrypted actor, journal, and exact claim when D1 rejects the sixth active replica', async () => {
        const { intent, source } = await staged();
        const sealed = await get(storageKey);
        const transport = {
            replayStoredClaim: vi.fn(async () => { throw new CloudReplicaCapacityError(); }),
            claimMutationOutcome: vi.fn(), control: vi.fn(), scanAll: vi.fn(),
        };
        await expect(resumeCloudflareReplicaClaim(owner, accountKey, transport, 'csrf-token', () => true))
            .rejects.toBeInstanceOf(CloudReplicaCapacityError);
        expect(transport.replayStoredClaim).toHaveBeenCalledWith(intent, 'csrf-token');
        expect(transport.scanAll).not.toHaveBeenCalled();
        expect(await get(storageKey)).toBe(sealed);
        expect((await readLocal(owner))!).toEqual(source);
    });

    it('re-sequences the chosen same-day combination, keeping the three historic versions in encrypted escrow', async () => {
        const date = '2026-11-13';
        const baseline = UserDataSchema.parse({ ...data(170), nutrition: {
            [date]: { date, weight: 70, sleepHours: '07:00' },
        } }) as unknown as UserData;
        const desired = UserDataSchema.parse({ ...baseline, nutrition: {
            [date]: { ...baseline.nutrition![date], weight: 71 },
        } }) as unknown as UserData;
        const remote = UserDataSchema.parse({ ...baseline, nutrition: {
            [date]: { ...baseline.nutrition![date], sleepHours: '08:00' },
        } }) as unknown as UserData;
        const sources = await competingEntitySources({ baseline, desired, remote,
            changedPath: ['nutrition_months/2026-11', date, 'sleepHours'] });
        await updateArchiveRecord(owner, () => sources.local);
        const capsule = buildRetiredReplicaConflictCapsule(uid, sources.local, sources.cloud, control(), catalog);
        await stageRetiredReplicaConflictCapsule(owner, sources.local, capsule, () => true);
        const chosen = (await readLocal(owner))!;
        const identity = { kind: 'nutrition' as const, entityId: date };
        await recordRetiredReplicaConflictDecision(owner, chosen.revision,
            { ...identity, choice: 'combined' }, identity, legal, expectedFrontier, () => true);
        const withChoice = (await readLocal(owner))!;
        const draft = buildRetiredReplicaTransferDraft(uid, withChoice, sources.cloud, control(), catalog);
        await stageRetiredReplicaTransferDraft(owner, withChoice, draft, () => true);
        const escrow = (await readLocal(owner))!;
        const intent = await stageCloudflareReplicaClaim(owner, sources.cloud, control(), successor.replicaId,
            () => true, escrow.revision);
        const saved = await adoptRetiredReplicaHandoff(owner, { identity: successor, baseSeq: 0 },
            sources.cloud, catalog, intent.mutationId, (await readLocal(owner))!, () => true);
        expect(saved.data.nutrition?.[date]).toMatchObject({ weight: 71, sleepHours: '08:00' });
        expect(saved.baseline.nutrition?.[date]).toMatchObject({ weight: 70, sleepHours: '08:00' });
        expect(saved.pending.length).toBeGreaterThan(0);
        expect(saved.pending.every(op => op.actorId === 's04')).toBe(true);
        expect(saved.retiredReplicaConflictCapsule?.entries[0]).toMatchObject({
            baseline: { value: { weight: 70 } }, device: { value: { weight: 71 } },
            cloud: { value: { sleepHours: '08:00' } },
        });
        expect(saved.retiredReplicaTransferDraft).toEqual(draft);
    });

    it('creates a new month with its own causal pending operation when the recovered workout was not in the cloud', async () => {
        const original = (await readLocal(owner))!;
        const workout = { id: 'new-workout', date: '2026-12-01', sessionNote: 'offline', exercises: [] };
        const desired = UserDataSchema.parse({ ...original.data, history: [workout] }) as unknown as UserData;
        await commitLocal(owner, desired, original.data);
        const before = (await readLocal(owner))!;
        const cloud = await checkpoint();
        expect(applySemanticOperations(projectDocuments(before.baseline, catalog), before.pending, before.syncMetaByDocument).documents)
            .toEqual(projectDocuments(before.data, catalog));
        expect(preflightRetiredReplicaRecovery(uid, before, cloud, control(), catalog)).toEqual({ kind: 'baseline-unchanged', pendingOperations: before.pending.length, cloudRevision: 8 });
        const draft = buildRetiredReplicaTransferDraft(uid, before, cloud, control(), catalog);
        expect(draft.proposedDocuments.some(doc => doc.path === 'history_months/2026-12')).toBe(true);
        await stageRetiredReplicaTransferDraft(owner, before, draft, () => true);
        const escrow = (await readLocal(owner))!;
        const intent = await stageCloudflareReplicaClaim(owner, cloud, control(), successor.replicaId,
            () => true, escrow.revision);
        const adopted = await adoptRetiredReplicaHandoff(owner, { identity: successor, baseSeq: 0 },
            cloud, catalog, intent.mutationId, (await readLocal(owner))!, () => true);
        expect(adopted.data.history).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'new-workout' })]));
        expect(adopted.pending.some(op => op.docPath === 'history_months/2026-12')).toBe(true);
        expect(adopted.completeMonths).toContain('2026-12');
    });
});
