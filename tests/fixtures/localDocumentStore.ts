import { vi } from 'vitest';

export const documentMockStore: Record<string, any> = {};

export function clearDocumentMockStore(): void {
  for (const key of Object.keys(documentMockStore)) delete documentMockStore[key];
}

const refPath = (ref: { path?: string } | string | null | undefined) =>
  typeof ref === 'string' ? ref : typeof ref?.path === 'string' ? ref.path : '';

function snapshot(data: unknown) {
  const captured = data === undefined ? undefined : structuredClone(data);
  return {
    exists: () => captured !== undefined,
    data: () => captured === undefined ? undefined : structuredClone(captured) as any,
  };
}

function defaultControl() {
  const now = Date.now();
  return {
    protocolVersion: 3,
    replicas: {
      s00: {
        replicaId: 'test-replica',
        generation: 1,
        status: 'active',
        lastSeq: 0,
        checkpointAtMs: now,
        leaseUntilMs: now + 360 * 24 * 60 * 60 * 1000,
        checkpointClock: {},
      },
    },
    mutation: { slot: 's00', action: 'checkpoint' },
  };
}

export const getDoc = vi.fn(async (ref: { path?: string }) => snapshot(documentMockStore[refPath(ref)]));
export const getDocFromServer = vi.fn(async (ref: { path?: string }) => snapshot(documentMockStore[refPath(ref)]));

function createBatch() {
  const staged: Array<{ kind: 'set' | 'delete'; ref: { path?: string }; data?: unknown }> = [];
  return {
    set: vi.fn((ref: { path?: string }, data: unknown) => staged.push({ kind: 'set', ref, data: structuredClone(data) })),
    delete: vi.fn((ref: { path?: string }) => staged.push({ kind: 'delete', ref })),
    commit: vi.fn(async () => {
      for (const item of staged) {
        const path = refPath(item.ref);
        if (!path) continue;
        if (item.kind === 'delete') delete documentMockStore[path];
        else documentMockStore[path] = structuredClone(item.data);
      }
    }),
  };
}

export const writeBatch = vi.fn(() => createBatch());
export const getDocumenti = vi.fn(() => ({}));
export const initializeDocumenti = vi.fn(() => ({}));
export const memoryLocalCache = vi.fn(() => ({}));
export const waitForPendingWrites = vi.fn().mockResolvedValue(undefined);
export const doc = vi.fn((_db: unknown, ...parts: string[]) => ({ path: parts.join('/') }));
export const setDoc = vi.fn(async (ref: { path?: string }, data: unknown) => { documentMockStore[refPath(ref)] = structuredClone(data); });
export const deleteDoc = vi.fn(async (ref: { path?: string }) => { delete documentMockStore[refPath(ref)]; });
export const collection = vi.fn((_db: unknown, ...parts: string[]) => ({ path: parts.join('/') }));
const emptyPage = () => ({ docs: [] as QueryDocumentSnapshot[], size: 0 });
export const getDocs = vi.fn(async (..._args: unknown[]) => emptyPage());
export const getDocsFromServer = vi.fn(async (..._args: unknown[]) => emptyPage());
export const documentId = vi.fn(() => '__name__');
export const orderBy = vi.fn((..._args: unknown[]) => ({}));
export const limit = vi.fn((..._args: unknown[]) => ({}));
export const startAfter = vi.fn((..._args: unknown[]) => ({}));
export const query = vi.fn((ref: unknown, ..._constraints: unknown[]) => ref);
export const deleteField = vi.fn();

export const runTransaction = vi.fn(async <T>(_db: unknown, callback: (tx: {
  get: (ref: { path?: string }) => Promise<ReturnType<typeof snapshot>>;
  set: (ref: { path?: string }, data: unknown) => void;
  delete: (ref: { path?: string }) => void;
}) => Promise<T>, _options?: unknown): Promise<T> => {
  const batch = writeBatch();
  const txGet = async (ref: { path?: string }) => {
    const path = refPath(ref);
    if (documentMockStore[path] !== undefined) return snapshot(documentMockStore[path]);
    if (path.endsWith('/sync_control/state')) return snapshot(defaultControl());
    return getDoc(ref);
  };
  const result = await callback({ get: txGet, set: batch.set, delete: batch.delete });
  const conflicts = result && typeof result === 'object' && 'conflicts' in result
    ? (result as { conflicts?: unknown[] }).conflicts
    : undefined;
  if (!conflicts?.length) await batch.commit();
  return result;
});

export type Documenti = object;
export type QueryConstraint = unknown;
export type QueryDocumentSnapshot = { id: string; data: () => Record<string, unknown> };
