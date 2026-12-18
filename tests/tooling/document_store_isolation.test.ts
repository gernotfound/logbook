import { describe, expect, it } from 'vitest';
import { doc, getDoc, getDocFromServer, getDocumenti, runTransaction } from '../fixtures/localDocumentStore';
import { documentMockStore } from '../setup';

describe('shared Documenti UI fixture snapshot isolation', () => {
  it.each([
    { name: 'cached read', read: getDoc },
    { name: 'server read', read: getDocFromServer },
  ])('keeps a $name immutable after data() mutations and later writes', async ({ read }) => {
    const ref = doc(getDocumenti(), 'users', 'fixture-snapshot');
    const initial = { profile: { height: '170' } };
    documentMockStore[ref.path] = structuredClone(initial);

    const captured = await read(ref);
    expect(captured.exists()).toBe(true);
    captured.data()!.profile.height = '999';

    expect(documentMockStore[ref.path]).toEqual(initial);
    expect(captured.data()).toEqual(initial);

    documentMockStore[ref.path].profile.height = '180';
    expect(captured.data()).toEqual(initial);
    expect((await read(ref)).data()).toEqual({ profile: { height: '180' } });
  });

  it('does not persist an in-place mutation from a transaction read without set()', async () => {
    const ref = doc(getDocumenti(), 'users', 'fixture-tx');
    const initial = { profile: { height: '170' } };
    documentMockStore[ref.path] = structuredClone(initial);

    await runTransaction(getDocumenti(), async transaction => {
      const current = await transaction.get(ref);
      current.data()!.profile.height = '999';
      expect(current.data()).toEqual(initial);
      return { conflicts: [] };
    });

    expect(documentMockStore[ref.path]).toEqual(initial);
    expect((await getDoc(ref)).data()).toEqual(initial);
  });
});
