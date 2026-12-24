import { get as idbGet, set as idbSet } from 'idb-keyval';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    CATALOG_CACHE_KEY, clearCatalogCache, getCachedCatalog, getInMemoryCatalog, getSeedCatalog,
} from '../../src/lib/catalog/catalogService';

const stored = {
    manifest: {
        version: '2.0.0', updatedAt: '2026-08-22T00:00:00.000Z', schemaVersion: 1,
        docRefs: { exercises: 'exercises_v1', foods: 'foods_v1' }, itemCounts: { exercises: 1, foods: 1 },
    },
    exercises: [{ id: 'bench', name: 'Panca', trackingType: 'weight_reps' }],
    foods: [{ id: 'rice', name: 'Riso', kcal: 350, pro: 7, carbs: 78, fat: 1 }],
    cachedAt: 1,
};

describe('catalog available offline', () => {
    beforeEach(clearCatalogCache);

    it('starts from the empty bundled catalog, never shared between callers', () => {
        expect(getInMemoryCatalog(false)).toBeNull();
        expect(getInMemoryCatalog()).toMatchObject({ manifest: { version: '1.0.0', itemCounts: { exercises: 0, foods: 0 } }, exercises: [], foods: [] });
        expect(getInMemoryCatalog(false)).not.toBeNull();
        expect(getSeedCatalog().exercises).not.toBe(getSeedCatalog().exercises);
    });

    it('gives the stored catalog to many simultaneous readers', async () => {
        await idbSet(CATALOG_CACHE_KEY, stored);
        // A screen may already have shown the bundled catalog.
        getInMemoryCatalog();
        const results = await Promise.all(Array.from({ length: 20 }, () => getCachedCatalog()));
        for (const catalog of results) expect(catalog).toMatchObject(stored);
        expect(getInMemoryCatalog()).toBe(await getCachedCatalog());
    });

    it.each(['damaged', { ...stored, foods: [] }, { ...stored, manifest: null }])('uses the bundled catalog without rewriting an unreadable one', async value => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await idbSet(CATALOG_CACHE_KEY, value);
        expect((await getCachedCatalog()).manifest.version).toBe('1.0.0');
        expect(await idbGet(CATALOG_CACHE_KEY)).toEqual(value);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('corrotta'));
        warn.mockRestore();
    });
});
