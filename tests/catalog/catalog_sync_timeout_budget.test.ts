import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCatalogCache, getCachedCatalog, getSeedCatalog, saveCatalogToCache } from '../../src/lib/catalog/catalogService';
import { syncStaticCatalog } from '../../src/lib/catalog/staticCatalogAdapter';

const response = (data: unknown) => new Response(JSON.stringify(data), {
  status: 200, headers: { 'content-type': 'application/json' },
});

describe('Static catalog hydration timeout', () => {
  beforeEach(async () => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    vi.stubGlobal('navigator', { onLine: true });
    await clearCatalogCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('shares one timeout across the manifest and both document reads without overwriting an offline cache', async () => {
    const cached = getSeedCatalog();
    await saveCatalogToCache(cached);
    const exercises = [{ id: 'remote-ex', name: 'Exercise', trackingType: 'weight_reps' }];
    const foods = [{ id: 'remote-food', name: 'Food', kcal: 100, pro: 5, carbs: 20, fat: 0 }];
    const bodies = {
      exercises: JSON.stringify({ items: exercises }),
      foods: JSON.stringify({ items: foods }),
    };
    const digest = (body: string) => createHash('sha256').update(body).digest('hex');
    const manifest = {
      ...cached.manifest,
      version: 'remote-v2',
      updatedAt: '2026-12-08T09:00:00.000Z',
      docRefs: {
        exercises: 'exercises_remote-v2_' + digest(bodies.exercises) + '.json',
        foods: 'foods_remote-v2_' + digest(bodies.foods) + '.json',
      },
      itemCounts: { exercises: 1, foods: 1 },
      digests: { exercises: digest(bodies.exercises), foods: digest(bodies.foods) },
    };

    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/catalog/manifest.json') {
        await new Promise(resolve => setTimeout(resolve, 600));
        return response(manifest);
      }
      if (url.endsWith(manifest.docRefs.exercises)) {
        return new Promise<Response>(() => {});
      }
      return response({ items: foods });
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.useFakeTimers();

    const settled = vi.fn();
    const syncing = syncStaticCatalog({ timeoutMs: 1000 }).then(settled);
    await vi.advanceTimersByTimeAsync(1100);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(settled).toHaveBeenCalledWith({ catalog: cached, updated: false });
    await syncing;
    expect(await getCachedCatalog()).toEqual(cached);
  });

  it('never sends a static asset request while offline, retaining the durable cache', async () => {
    const cached = getSeedCatalog();
    await saveCatalogToCache(cached);
    vi.stubGlobal('navigator', { onLine: false });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await syncStaticCatalog();
    expect(result.catalog).toEqual(cached);
    expect(result.updated).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
