import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SyncTimeoutError } from '../../../src/lib/db/db_core';
import { loadHistoryMonths } from '../../fixtures/accountReplica/db/db_training';
import { loadNutritionMonths } from '../../fixtures/accountReplica/db/db_nutrition';
import { sealCloudDocument, CloudCiphertextError } from '../../../src/lib/sync/cloudDocumentCipher';
import type { SyncMeta } from '../../../src/lib/sync/semanticProjection/contracts';

const cloudReads = vi.hoisted(() => ({ getDoc: vi.fn(), getDocFromServer: vi.fn() }));

vi.mock('../../fixtures/accountReplica/accountClient', () => ({ getDb: () => ({}) }));
vi.mock('../../fixtures/localDocumentStore', () => ({
    doc: (_db: unknown, ...segments: string[]) => segments.join('/'),
    getDoc: cloudReads.getDoc,
    getDocFromServer: async (path: string) => {
        const snap = await cloudReads.getDocFromServer(path);
        if (!snap?.exists?.()) return snap;
        const raw = snap.data();
        if (Object.hasOwn(raw, '_sealed')) return snap;
        const { _schemaVersion, _sync, ...business } = raw;
        const docPath = path.slice('users/owner-1/'.length);
        const sealed = sealCloudDocument(TEST_ADK, owner.uid, docPath, business, _sync as SyncMeta);
        return { ...snap, data: () => _schemaVersion === 1 ? sealed : { ...sealed, _schemaVersion } };
    },
}));

const TEST_ADK = new Uint8Array(32).fill(18);

const syncMeta: SyncMeta = {
    protocolVersion: 3,
    clock: {},
    fields: {},
    writer: { slot: 's00', replicaId: 'monthly-read-test', generation: 1, seq: 0 },
};

function snapshot(business: Record<string, unknown>, version = 1) {
    return {
        exists: () => true,
        data: () => ({ ...business, _schemaVersion: version, _sync: syncMeta }),
    };
}

function draft() {
    return {
        history: [] as unknown[],
        nutrition: {} as Record<string, unknown>,
    };
}

const owner = { uid: 'owner-1' };
const cloudDocuments = () => new Map<string, Record<string, unknown>>();

beforeEach(() => {
    cloudReads.getDocFromServer.mockReset();
    cloudReads.getDoc.mockReset();
});

afterEach(() => {
    vi.useRealTimers();
});

describe('monthly Documenti read boundaries', () => {

    it('authenticates encrypted monthly shards before publishing either business data or causal metadata', async () => {
        const key = crypto.getRandomValues(new Uint8Array(32));
        const meta = { ...syncMeta, fields: {} };
        const hist = sealCloudDocument(key, owner.uid, 'history_months/2026-05',
            { workout: { id: 'workout', date: '2026-05-11', exercises: [] } }, meta);
        const nut = sealCloudDocument(key, owner.uid, 'nutrition_months/2026-05',
            { '2026-05-11': { date: '2026-05-11', weight: 74 } }, meta);
        const state = draft();
        const docs = cloudDocuments();
        cloudReads.getDocFromServer.mockImplementation(async (path: string) => ({
            exists: () => true, data: () => path.includes('history_months') ? hist : nut,
        }));
        await Promise.all([
            loadHistoryMonths(owner, ['2026-05'], state, docs, key),
            loadNutritionMonths(owner, ['2026-05'], state, docs, key),
        ]);
        expect(state.history).toHaveLength(1);
        expect(state.nutrition['2026-05-11']).toMatchObject({ weight: 74 });
        expect(docs.get('history_months/2026-05')).not.toHaveProperty('_sealed');
        expect(docs.get('nutrition_months/2026-05')).not.toHaveProperty('_sealed');
        expect(docs.get('history_months/2026-05')?._sync).toEqual(meta);
    });

    it('rejects a wrong key or a sealed shard without its ADK, preserving empty hydration state', async () => {
        const key = crypto.getRandomValues(new Uint8Array(32));
        const nut = sealCloudDocument(key, owner.uid, 'nutrition_months/2026-05',
            { '2026-05-11': { date: '2026-05-11', weight: 74 } }, syncMeta);
        cloudReads.getDocFromServer.mockResolvedValue({ exists: () => true, data: () => nut });
        const state = draft();
        const docs = cloudDocuments();
        await expect(loadNutritionMonths(owner, ['2026-05'], state, docs, crypto.getRandomValues(new Uint8Array(32))))
            .rejects.toBeInstanceOf(CloudCiphertextError);
        await expect(loadNutritionMonths(owner, ['2026-05'], state, docs, TEST_ADK))
            .rejects.toBeInstanceOf(CloudCiphertextError);
        expect(state.nutrition).toEqual({});
        expect(docs.size).toBe(0);
    });

    it('ignores stale cached misses and loads both month types from the server', async () => {
        cloudReads.getDoc.mockResolvedValue({ exists: () => false }); // Cache lacks known cloud shards.
        cloudReads.getDocFromServer.mockImplementation(async (path: string) =>
            path.includes('history_months')
                ? snapshot({ workout: { id: 'workout', date: '2026-05-11', exercises: [] } })
                : snapshot({ '2026-05-11': { date: '2026-05-11', weight: 74 } })
        );
        const data = draft();
        const documents = cloudDocuments();
        await Promise.all([
            loadHistoryMonths(owner, ['2026-05'], data, documents, TEST_ADK),
            loadNutritionMonths(owner, ['2026-05'], data, documents, TEST_ADK),
        ]);
        expect(data.history).toHaveLength(1);
        expect(data.nutrition['2026-05-11']).toMatchObject({ weight: 74 });
        expect(documents.has('history_months/2026-05')).toBe(true);
        expect(documents.has('nutrition_months/2026-05')).toBe(true);
        expect(cloudReads.getDocFromServer).toHaveBeenCalledTimes(2);
        expect(cloudReads.getDoc).not.toHaveBeenCalled();
    });

    it('fails closed on a damaged history entry without publishing an incomplete month, then recovers on retry', async () => {
        const data = draft();
        const documents = cloudDocuments();
        cloudReads.getDocFromServer.mockImplementation(async (path: string) => {
            if (path.endsWith('/2026-06')) return { exists: () => false };
            return snapshot({
                good: { id: 'good', date: '2026-05-10', exercises: [] },
                damaged: { id: 'another-id', date: '2026-05-11', exercises: [] },
            });
        });

        await expect(loadHistoryMonths(owner, ['2026-06', '2026-05'], data, documents, TEST_ADK))
            .rejects.toThrow('Shard storico 2026-05 non integro');
        expect(data.history).toEqual([]);
        expect(documents.size).toBe(0);

        cloudReads.getDocFromServer.mockReset();
        cloudReads.getDocFromServer.mockResolvedValue(snapshot({ good: { id: 'good', date: '2026-05-10', exercises: [] } }));
        await loadHistoryMonths(owner, ['2026-05'], data, documents, TEST_ADK);
        expect(data.history).toHaveLength(1);
        expect(documents.get('history_months/2026-05')).toMatchObject({ good: { id: 'good' }, _sync: syncMeta });
    });

    it('rejects a corrupted explicit workout day or out-of-range start instant before cloud hydration', async () => {
        const startedAt = new Date(2026, 4, 11, 12, 0).getTime();
        const state = draft();
        const docs = cloudDocuments();

        for (const bad of [
            { date: '2026-05-32', globalStartTime: startedAt },
            { globalStartTime: Number.MAX_VALUE },
        ]) {
            cloudReads.getDocFromServer.mockResolvedValue(snapshot({
                workout: { id: 'workout', ...bad, exercises: [] },
            }));
            await expect(loadHistoryMonths(owner, ['2026-05'], state, docs, TEST_ADK))
                .rejects.toThrow('Shard storico 2026-05 non integro');
            expect(state.history).toEqual([]);
            expect(docs.size).toBe(0);
        }

        // The historical record with no explicit day is still recoverable when
        // the start instant is a genuine local calendar date.
        cloudReads.getDocFromServer.mockResolvedValue(snapshot({
            workout: { id: 'workout', globalStartTime: startedAt, exercises: [] },
        }));
        await loadHistoryMonths(owner, ['2026-05'], state, docs, TEST_ADK);
        expect(state.history).toHaveLength(1);
        expect(docs.get('history_months/2026-05')).toHaveProperty('_sync', syncMeta);
    });

    it('fails closed on a damaged nutrition date without publishing partial days, then recovers on retry', async () => {
        const data = draft();
        const documents = cloudDocuments();
        cloudReads.getDocFromServer.mockResolvedValue(snapshot({
            '2026-05-03': { date: '2026-05-03', weight: 74 },
            '2026-05-04': { date: '2026-05-05', weight: 75 },
        }));

        await expect(loadNutritionMonths(owner, ['2026-05'], data, documents, TEST_ADK))
            .rejects.toThrow('Shard nutrizione 2026-05 non integro');
        expect(data.nutrition).toEqual({});
        expect(documents.size).toBe(0);

        cloudReads.getDocFromServer.mockReset();
        cloudReads.getDocFromServer.mockResolvedValue(snapshot({ '2026-05-03': { date: '2026-05-03', weight: 74 } }));
        await loadNutritionMonths(owner, ['2026-05'], data, documents, TEST_ADK);
        expect(data.nutrition['2026-05-03']).toMatchObject({ date: '2026-05-03', weight: 74 });
        expect(documents.get('nutrition_months/2026-05')).toHaveProperty('_sync', syncMeta);
    });

    it('rejects lossy scalar fallbacks in monthly window hydration but accepts exact numeric conversions', async () => {
        const data = draft();
        const documents = cloudDocuments();
        cloudReads.getDocFromServer.mockResolvedValue(snapshot({
            '2026-05-03': { date: '2026-05-03', weight: 'corrupted' },
        }));
        await expect(loadNutritionMonths(owner, ['2026-05'], data, documents, TEST_ADK))
            .rejects.toThrow('Dati cloud non validi nel documento nutrition_months/2026-05');
        expect(data.nutrition).toEqual({});
        expect(documents.size).toBe(0);

        cloudReads.getDocFromServer.mockResolvedValue(snapshot({
            '2026-05-03': { date: '2026-05-03', weight: '74.5' },
        }));
        await loadNutritionMonths(owner, ['2026-05'], data, documents, TEST_ADK);
        expect(data.nutrition['2026-05-03']).toMatchObject({ weight: 74.5 });
    });

    it('blocks a nutrition day with quarantined nested meal identities before any hydration', async () => {
        const data = draft();
        const documents = cloudDocuments();
        cloudReads.getDocFromServer.mockResolvedValue(snapshot({
            '2026-05-03': {
                date: '2026-05-03',
                meals: [
                    { id: 'valid', name: 'Riso', meal: 'pranzo', quantity: 100, kcal: 100, carbs: 20, pro: 2, fat: 0 },
                    { id: '', name: 'Corrotto', meal: 'pranzo', quantity: 100, kcal: 100, carbs: 20, pro: 2, fat: 0 },
                ],
            },
        }));
        await expect(loadNutritionMonths(owner, ['2026-05'], data, documents, TEST_ADK))
            .rejects.toThrow('record annidati non validi');
        expect(data.nutrition).toEqual({});
        expect(documents.size).toBe(0);
    });

    it('refuses damaged nested workout sets and segments before treating a shard as complete', async () => {
        const state = draft();
        const docs = cloudDocuments();
        cloudReads.getDocFromServer.mockResolvedValue(snapshot({
            w: { id: 'w', date: '2026-05-11', exercises: [
                { exId: 'e1', sets: [{ id: 's1', segments: [
                    { id: 'good', kg: '10', reps: '10' },
                    { id: '', kg: '12', reps: '8' },
                ] }] },
            ] },
        }));
        await expect(loadHistoryMonths(owner, ['2026-05'], state, docs, TEST_ADK))
            .rejects.toThrow('Shard storico 2026-05 non integro');
        expect(state.history).toEqual([]);
        expect(docs.size).toBe(0);
    });

    it('does not publish an earlier valid shard if a later history shard is malformed', async () => {
        const state = draft();
        const docs = cloudDocuments();
        cloudReads.getDocFromServer.mockImplementation(async (path: string) => path.endsWith('2026-05')
            ? snapshot({ safe: { id: 'safe', date: '2026-05-10', exercises: [] } })
            : snapshot({ corrupt: { id: 'wrong', date: '2026-06-10', exercises: [] } }));
        await expect(loadHistoryMonths(owner, ['2026-05', '2026-06'], state, docs, TEST_ADK)).rejects.toThrow('Shard storico 2026-06 non integro');
        expect(state.history).toEqual([]);
        expect(docs.size).toBe(0);
    });

    it('does not publish an earlier nutrition month if a later month contains damaged nested data', async () => {
        const state = draft();
        const docs = cloudDocuments();
        cloudReads.getDocFromServer.mockImplementation(async (path: string) => path.endsWith('2026-05')
            ? snapshot({ '2026-05-01': { date: '2026-05-01', weight: 70 } })
            : snapshot({ '2026-06-01': { date: '2026-06-02', weight: 71 } }));
        await expect(loadNutritionMonths(owner, ['2026-05', '2026-06'], state, docs, TEST_ADK)).rejects.toThrow('Shard nutrizione 2026-06 non integro');
        expect(state.nutrition).toEqual({});
        expect(docs.size).toBe(0);
    });

    it('fails closed on an unsupported future data schema, then succeeds after correction', async () => {
        const data = draft();
        const documents = cloudDocuments();
        cloudReads.getDocFromServer.mockResolvedValueOnce(snapshot({
            safe: { id: 'safe', date: '2026-05-11', exercises: [] },
        }, 999));

        await expect(loadHistoryMonths(owner, ['2026-05'], data, documents, TEST_ADK)).rejects.toThrow();
        expect(data.history).toEqual([]);
        expect(documents.size).toBe(0);

        cloudReads.getDocFromServer.mockResolvedValueOnce(snapshot({
            safe: { id: 'safe', date: '2026-05-11', exercises: [] },
        }));
        await loadHistoryMonths(owner, ['2026-05'], data, documents, TEST_ADK);
        expect(data.history).toHaveLength(1);
    });

    it('does not apply partially resolved months when a parallel Documenti read rejects', async () => {
        const data = draft();
        const documents = cloudDocuments();
        cloudReads.getDocFromServer.mockImplementation((path: string) => path.endsWith('/2026-06')
            ? Promise.reject(new Error('Documenti temporarily unavailable'))
            : Promise.resolve(snapshot({
                safe: { id: 'safe', date: '2026-05-11', exercises: [] },
            })));

        await expect(loadHistoryMonths(owner, ['2026-05', '2026-06'], data, documents, TEST_ADK))
            .rejects.toThrow('Documenti temporarily unavailable');
        expect(data.history).toEqual([]);
        expect(documents.size).toBe(0);

        cloudReads.getDocFromServer.mockReset();
        cloudReads.getDocFromServer.mockResolvedValue(snapshot({
            safe: { id: 'safe', date: '2026-05-11', exercises: [] },
        }));
        await loadHistoryMonths(owner, ['2026-05'], data, documents, TEST_ADK);
        expect(data.history).toHaveLength(1);
    });

    it('keeps nutrition state untouched when one monthly fetch fails, then loads on retry', async () => {
        const data = draft();
        const documents = cloudDocuments();
        cloudReads.getDocFromServer.mockImplementation((path: string) => path.endsWith('/2026-06')
            ? Promise.reject(new Error('Temporary nutrition fetch failure'))
            : Promise.resolve(snapshot({
                '2026-05-03': { date: '2026-05-03', weight: 74 },
            })));

        await expect(loadNutritionMonths(owner, ['2026-05', '2026-06'], data, documents, TEST_ADK))
            .rejects.toThrow('Temporary nutrition fetch failure');
        expect(data.nutrition).toEqual({});
        expect(documents.size).toBe(0);

        cloudReads.getDocFromServer.mockReset();
        cloudReads.getDocFromServer.mockResolvedValue(snapshot({
            '2026-05-03': { date: '2026-05-03', weight: 74 },
        }));
        await loadNutritionMonths(owner, ['2026-05'], data, documents, TEST_ADK);
        expect(Object.keys(data.nutrition)).toEqual(['2026-05-03']);
        expect(data.nutrition).toMatchObject({ '2026-05-03': { date: '2026-05-03', weight: 74 } });
        expect(data.nutrition['2026-05-03']).toHaveProperty('meals', []);
        expect(documents.get('nutrition_months/2026-05')).toMatchObject({
            '2026-05-03': { date: '2026-05-03' },
            _sync: syncMeta,
        });
    });

    it('propagates a timeout without publishing incomplete nutrition results', async () => {
        vi.useFakeTimers();
        const data = draft();
        const documents = cloudDocuments();
        cloudReads.getDocFromServer.mockImplementation(() => new Promise(() => {}));

        const loading = loadNutritionMonths(owner, ['2026-05'], data, documents, TEST_ADK);
        const assertion = expect(loading).rejects.toBeInstanceOf(SyncTimeoutError);
        await vi.advanceTimersByTimeAsync(6000);
        await assertion;

        expect(data.nutrition).toEqual({});
        expect(documents.size).toBe(0);
    });
});
