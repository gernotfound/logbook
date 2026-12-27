import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useNutritionMeasurements } from '../../../src/hooks/useNutritionMeasurements';
import { useAppStore } from '../../../src/store/useAppStore';
import { storageOwner } from '../../../src/lib/sync/session';
import { deviceKey, protectedDeviceKey } from '../../../src/lib/sync/deviceStorage';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { readDatedDraft } from '../../../src/lib/sync/datedDraftStorage';
import { draftRegistry } from '../../../src/lib/utils/draftRegistry';
import type { SyncResult } from '../../../src/types';
import { installDatedDraftFixtures } from './datedDraftFixtures';

installDatedDraftFixtures();

const name = 'draft:measurement:2026-09-11';
const mount = () => renderHook(() => useNutritionMeasurements('2026-09-11'));

describe('Dated draft recovery and cleanup', () => {
it('recovers sequential edits across remounts in one encrypted copy, removed after the save', async () => {
    const owner = storageOwner();
    await prepareUnlockedTestArchive(owner);
    const sealedKey = protectedDeviceKey(name, owner);
    let previous = '';
    for (const weight of ['75', '76', '77']) {
        const hook = mount();
        expect(hook.result.current.weight).toBe(previous);
        act(() => hook.result.current.setWeight(weight));
        hook.unmount();
        previous = weight;
        expect(localStorage.getItem(sealedKey)).toMatch(/^tlb-sealed:v1:/);
        expect(localStorage.getItem(deviceKey(name, owner))).toBeNull();
        expect(Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).filter(key => key?.includes('draft:'))).toEqual([sealedKey]);
    }
    const dispatch = vi.fn().mockResolvedValue({ ok: true, status: 'synced' } as SyncResult);
    useAppStore.setState({ dispatchDomainOperation: dispatch });
    const confirmed = mount();
    await act(async () => { await confirmed.result.current.calculateAndSave(); });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(sealedKey)).toBeNull();

    // The same form accepts a new edit after its save.
    act(() => confirmed.result.current.setWeight('78'));
    expect(readDatedDraft(name, owner).values?.weight).toBe('78');
    expect(useAppStore.getState().localPersistenceBlocked).toBe(false);
    confirmed.unmount();
});

it('does not rewrite a stored or recovered draft when an update or background flush has nothing new', async () => {
    const owner = storageOwner();
    await prepareUnlockedTestArchive(owner);
    const sealedKey = protectedDeviceKey(name, owner);
    const editor = mount();
    act(() => editor.result.current.setWeight('75'));
    const ciphertext = localStorage.getItem(sealedKey);
    act(() => draftRegistry.flushAll({ strict: true }));
    editor.rerender();
    act(() => draftRegistry.flushAll({ strict: true }));
    expect(localStorage.getItem(sealedKey)).toBe(ciphertext);
    editor.unmount();

    const recovered = mount();
    expect(recovered.result.current.weight).toBe('75');
    act(() => draftRegistry.flushAll({ strict: true }));
    expect(localStorage.getItem(sealedKey)).toBe(ciphertext);
    recovered.unmount();
});
});
