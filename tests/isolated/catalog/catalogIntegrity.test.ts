import 'fake-indexeddb/auto';
const storageFault = vi.hoisted(() => ({
    failNextSet: false,
    failGetCount: 0,
    stallNextGet: false,
    resolveGet: null as null | ((value: unknown) => void),
    rejectGet: null as null | ((reason: Error) => void),
    setCalls: 0,
}));
vi.mock('idb-keyval', async (importOriginal) => {
    const original = await importOriginal<typeof import('idb-keyval')>();
    return {
        ...original,
        get: (...args: Parameters<typeof original.get>) => {
            if (storageFault.failGetCount > 0) {
                storageFault.failGetCount -= 1;
                return Promise.reject(new Error('temporary IndexedDB read failure'));
            }
            if (storageFault.stallNextGet) {
                storageFault.stallNextGet = false;
                return new Promise((resolve, reject) => {
                    storageFault.resolveGet = resolve;
                    storageFault.rejectGet = reject;
                });
            }
            return original.get(...args);
        },
        set: (...args: Parameters<typeof original.set>) => {
            storageFault.setCalls += 1;
            if (storageFault.failNextSet) {
                storageFault.failNextSet = false;
                return Promise.reject(new Error('quota exceeded'));
            }
            return original.set(...args);
        },
    };
});
import { beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
const documents = new Map<string, string>();
const remoteFetch = vi.fn(async (url: string) => {
    const body = documents.get(url);
    return new Response(body ?? '{}', { status: body === undefined ? 404 : 200,
        headers: { 'content-type': 'application/json' } });
});
import { clearCatalogCache, getSeedCatalog, saveCatalogToCache, getCachedCatalog } from '../../../src/lib/catalog/catalogService';
import { syncStaticCatalog } from '../../../src/lib/catalog/staticCatalogAdapter';
import { resolveEffectiveExercises, resolveEffectiveFoods } from '../../../src/lib/catalog/deltaResolver';
import { filterCustomExercises, filterCustomFoods } from '../../../src/lib/userDataPresence';
const exercise = { id: 'a', name: 'Omonimo', trackingType: 'weight_reps' as const };
const food = { id: '0', name: 'Omonimo', kcal: 100, pro: 0, carbs: 25, fat: 0 };
beforeEach(async () => {
    await clearCatalogCache();
    vi.unstubAllGlobals();
    remoteFetch.mockReset();
    documents.clear();
    storageFault.failNextSet = false;
    storageFault.failGetCount = 0;
    storageFault.stallNextGet = false;
    storageFault.resolveGet = null;
    storageFault.rejectGet = null;
    storageFault.setCalls = 0;
    vi.stubGlobal('navigator', { onLine: true });
});
const arrange = (exercises: unknown = [exercise], foods: unknown = [food], version = '1.0.0') => {
    const doc = (items: unknown) => JSON.stringify({ items });
    const exerciseBody = doc(exercises);
    const foodBody = doc(foods);
    const digest = (body: string) => createHash('sha256').update(body).digest('hex');
    const hashes = { exercises: digest(exerciseBody), foods: digest(foodBody) };
    const manifest = {
        ...getSeedCatalog().manifest,
        version, updatedAt: '2026-12-08T09:00:00.000Z',
        docRefs: {
            exercises: 'exercises_' + version + '_' + hashes.exercises + '.json',
            foods: 'foods_' + version + '_' + hashes.foods + '.json',
        },
        itemCounts: {
            exercises: Array.isArray(exercises) ? exercises.length : 1,
            foods: Array.isArray(foods) ? foods.length : 1,
        },
        digests: hashes,
    };
    documents.set('/catalog/manifest.json', JSON.stringify(manifest));
    documents.set('/catalog/' + manifest.docRefs.exercises, exerciseBody);
    documents.set('/catalog/' + manifest.docRefs.foods, foodBody);
    vi.stubGlobal('fetch', remoteFetch);
    return manifest;
};
it('does not persist the reproducible empty seed or overwrite the cache on a failed read', async () => {
    const empty = await getCachedCatalog();
    expect(empty.exercises).toEqual([]);
    expect(storageFault.setCalls).toBe(0);
    expect(await (await import('idb-keyval')).get('logbook_cached_global_catalog')).toBeUndefined();
});

it('recovers the persisted catalog within the first call after one transient IndexedDB read failure', async () => {
    const previous = getSeedCatalog();
    const durable = {
        ...previous,
        manifest: { ...previous.manifest, version: 'persisted-v7', itemCounts: { exercises: 1, foods: 1 } },
        exercises: [exercise],
        foods: [food],
    };
    await (await import('idb-keyval')).set('logbook_cached_global_catalog', durable);
    storageFault.setCalls = 0;
    storageFault.failGetCount = 1;

    const recovered = await getCachedCatalog();
    expect(recovered.manifest.version).toBe('persisted-v7');
    expect(recovered.exercises.map(item => item.id)).toEqual(['a']);
    expect(recovered.foods.map(item => item.id)).toEqual(['0']);
    expect(storageFault.setCalls).toBe(0);
});

it('rechecks durable catalog before classifying unflagged global entries during guest migration', async () => {
    const seed = getSeedCatalog();
    const preserved = {
        ...seed,
        manifest: { ...seed.manifest, version: 'catalog-global-v8', itemCounts: { exercises: 1, foods: 1 } },
        exercises: [exercise],
        foods: [food],
    };
    await (await import('idb-keyval')).set('logbook_cached_global_catalog', preserved);
    storageFault.failGetCount = 2;
    await getCachedCatalog();

    const unflaggedExercise = [{ ...exercise }] as Parameters<typeof filterCustomExercises>[0];
    const unflaggedFood = [{ ...food }] as Parameters<typeof filterCustomFoods>[0];
    expect(filterCustomExercises(unflaggedExercise)).toHaveLength(1);
    expect(filterCustomFoods(unflaggedFood)).toHaveLength(1);

    await getCachedCatalog();
    expect(filterCustomExercises(unflaggedExercise)).toEqual([]);
    expect(filterCustomFoods(unflaggedFood)).toEqual([]);
});

it.each(['fulfilled', 'rejected'] as const)('a stale %s IndexedDB read cannot undo a concurrent catalog save', async outcome => {
    storageFault.stallNextGet = true;
    const pending = getCachedCatalog();
    expect(storageFault.resolveGet).toBeTypeOf('function');
    const fresh = {
        ...getSeedCatalog(),
        manifest: { ...getSeedCatalog().manifest, version: 'newer-v6', itemCounts: { exercises: 1, foods: 1 } },
        exercises: [exercise],
        foods: [food],
    };
    expect(await saveCatalogToCache(fresh)).toBe(true);
    if (outcome === 'fulfilled') storageFault.resolveGet!(undefined);
    else storageFault.rejectGet!(new Error('database temporarily unavailable'));
    const resolved = await pending;
    expect(resolved.manifest.version).toBe('newer-v6');
    expect(resolved.exercises.map(item => item.id)).toEqual(['a']);
    expect((await getCachedCatalog()).manifest.version).toBe('newer-v6');
    expect(storageFault.setCalls).toBe(1);
});

it.each(['not-a-number', -1, Infinity])('rejects a cached food whose kcal value is %s rather than silently replacing it with zero', async kcal => {
    const malformed = {
        ...getSeedCatalog(),
        manifest: { ...getSeedCatalog().manifest, version: 'broken-v1', itemCounts: { exercises: 1, foods: 1 } },
        exercises: [exercise],
        foods: [{ ...food, kcal }],
    };
    await (await import('idb-keyval')).set('logbook_cached_global_catalog', malformed);
    const cached = await getCachedCatalog();
    expect(cached.manifest.version).toBe(getSeedCatalog().manifest.version);
    expect(cached.foods).toEqual([]);
    // The invalid raw cache is not overwritten with a guessed version.
    expect((await (await import('idb-keyval')).get<Record<string, unknown>>('logbook_cached_global_catalog'))?.manifest)
        .toEqual(malformed.manifest);
});

it.each(['not-a-number', -1, Infinity])('rejects remote %s kcal values and retains the last complete catalog', async kcal => {
    const before = getSeedCatalog();
    await saveCatalogToCache(before);
    arrange([exercise], [{ ...food, kcal }], 'invalid-remote-v1');
    const failed = await syncStaticCatalog();
    expect(failed.updated).toBe(false);
    expect((await getCachedCatalog()).manifest.version).toBe(before.manifest.version);
    arrange([exercise], [food], 'valid-remote-v2');
    expect((await syncStaticCatalog()).catalog.manifest.version).toBe('valid-remote-v2');
});

it('downloads a populated manifest even when the empty seed shares its version', async () => {
    arrange(); const result = await syncStaticCatalog();
    expect(result.updated).toBe(true); expect(result.catalog.exercises.map(item => item.id)).toEqual(['a']);
    expect(result.catalog.foods.map(item => item.id)).toEqual(['0']); expect(remoteFetch).toHaveBeenCalledTimes(3);
    remoteFetch.mockClear(); expect((await syncStaticCatalog()).updated).toBe(false);
    expect(remoteFetch).toHaveBeenCalledTimes(1);
});
it.each([null, [], [{ id: '', name: 'Rotto' }], [exercise, exercise]])('retains the previous manifest after an incomplete exercise document: %j', async items => {
    const before = getSeedCatalog(); await saveCatalogToCache(before); arrange(items, [food], '2.0.0');
    expect((await syncStaticCatalog()).updated).toBe(false);
    expect((await getCachedCatalog()).manifest.version).toBe('1.0.0');
    arrange(); expect((await syncStaticCatalog()).updated).toBe(true);
});
it('does not advance freshness when one document is absent', async () => {
    const manifest = arrange(); const get = remoteFetch.getMockImplementation()!;
    remoteFetch.mockImplementation((path: string) => path.endsWith(manifest.docRefs.foods)
        ? Promise.resolve(new Response('not found', { status: 404 })) : get(path));
    const result = await syncStaticCatalog();
    expect(result.updated).toBe(false);
    expect(result.catalog.exercises).toEqual(getSeedCatalog().exercises);
    expect((await getCachedCatalog()).manifest.version).toBe(getSeedCatalog().manifest.version);
    expect(remoteFetch).toHaveBeenCalledTimes(3);
});
it('coalesces simultaneous downloads into one manifest and document request', async () => {
    arrange(); const [a, b] = await Promise.all([syncStaticCatalog(), syncStaticCatalog()]);
    expect(a).toEqual(b); expect(remoteFetch).toHaveBeenCalledTimes(3);
});
it('ignores a timed-out obsolete manifest response after a later successful sync', async () => {
    const before = getSeedCatalog();
    await saveCatalogToCache(before);
    let resolveObsolete!: (value: Response) => void;
    arrange();
    remoteFetch.mockImplementationOnce(() => new Promise(resolve => { resolveObsolete = resolve; }));
    const stale = await syncStaticCatalog({ timeoutMs: 10 });
    expect(stale.updated).toBe(false);

    arrange([exercise], [food], 'fresh-v4');
    const fresh = await syncStaticCatalog();
    expect(fresh.updated).toBe(true);
    expect(fresh.catalog.manifest.version).toBe('fresh-v4');

    resolveObsolete(new Response(JSON.stringify({ ...before.manifest, version: 'stale-v2' }), { headers: { 'content-type': 'application/json' } }));
    await Promise.resolve();
    expect((await getCachedCatalog()).manifest.version).toBe('fresh-v4');
});

it('preserves distinct IDs sharing a name and gives the custom identity precedence on ID collision', () => {
    const custom = { ...exercise, id: 'b', sets: [], setsCount: 3, isDefault: false };
    expect(resolveEffectiveExercises([exercise], [custom]).map(item => item.id)).toEqual(['b', 'a']);
    expect(resolveEffectiveFoods([food], [{ ...food, id: 'b', isCustom: true }]).map(item => item.id)).toEqual(['b', '0']);
    expect(resolveEffectiveFoods([food], [{ ...food, name: 'Locale', isCustom: true }])).toHaveLength(1);
    expect(resolveEffectiveFoods([food], [{ ...food, name: 'Locale', isCustom: true }])[0].name).toBe('Locale');
});


it('reports a new catalog as memory-only if IndexedDB rejects the write', async () => {
    await saveCatalogToCache(getSeedCatalog());
    arrange();
    storageFault.failNextSet = true;
    const result = await syncStaticCatalog();
    expect(result.updated).toBe(true);
    expect(result.persisted).toBe(false);
    expect((await getCachedCatalog()).exercises.map(item => item.id)).toEqual(['a']);
    // A fresh module has no in-memory copy. The failed IDB write must not
    // masquerade as durable data after restart.
    vi.resetModules();
    const restarted = await import('../../../src/lib/catalog/catalogService');
    const offline = await restarted.getCachedCatalog();
    expect(offline.exercises).toEqual(getSeedCatalog().exercises);
    expect(offline.manifest.version).toBe(getSeedCatalog().manifest.version);
});
