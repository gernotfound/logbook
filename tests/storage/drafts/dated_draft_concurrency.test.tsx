import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useNutritionMeasurements } from '../../../src/hooks/useNutritionMeasurements';
import { useAppStore } from '../../../src/store/useAppStore';
import { storageOwner } from '../../../src/lib/sync/session';
import { deviceKey, protectedDeviceKey, writeDeviceValue } from '../../../src/lib/sync/deviceStorage';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { readDatedDraft, writeDatedDraft } from '../../../src/lib/sync/datedDraftStorage';
import { draftRegistry } from '../../../src/lib/utils/draftRegistry';
import type { SyncResult } from '../../../src/types';
import { installDatedDraftFixtures, storeItem } from './datedDraftFixtures';

installDatedDraftFixtures();

const date = '2026-09-11';
const name = 'draft:measurement:' + date;
const mount = () => renderHook(() => useNutritionMeasurements(date));
const blocked = () => useAppStore.getState().localPersistenceBlocked;
const acceptSaves = () => {
    const dispatch = vi.fn().mockResolvedValue({ ok: true, status: 'synced' } as SyncResult);
    useAppStore.setState({ dispatchDomainOperation: dispatch });
    return dispatch;
};
const save = (hook: ReturnType<typeof mount>) => act(async () => { await hook.result.current.calculateAndSave(); });

describe('The same dated form open in two tabs', () => {
it('keeps the last edit, blocks neither form and reopens on it', async () => {
    const owner = storageOwner();
    await prepareUnlockedTestArchive(owner);
    const first = mount();
    const second = mount();
    act(() => first.result.current.setWeight('75'));
    act(() => second.result.current.setWeight('76'));
    expect(first.result.current.weight).toBe('75');
    expect(second.result.current.weight).toBe('76');
    expect(readDatedDraft(name, owner).values?.weight).toBe('76');
    act(() => draftRegistry.flushAll({ strict: true }));
    expect(readDatedDraft(name, owner).values?.weight).toBe('76');
    expect(blocked()).toBe(false);
    first.unmount(); second.unmount();

    const dispatch = acceptSaves();
    const reopened = mount();
    expect(reopened.result.current.weight).toBe('76');
    act(() => reopened.result.current.setWeight('77'));
    await save(reopened);
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ patch: expect.objectContaining({ weight: 77 }) }));
    expect(localStorage.getItem(protectedDeviceKey(name, owner))).toBeNull();
    expect(blocked()).toBe(false);
    reopened.unmount();
});

it('saves what each form shows and leaves alone a draft typed later in the other tab', async () => {
    const owner = storageOwner();
    await prepareUnlockedTestArchive(owner);
    const dispatch = acceptSaves();
    const first = mount();
    const second = mount();
    act(() => first.result.current.setWeight('75'));
    act(() => second.result.current.setWeight('76'));
    const later = localStorage.getItem(protectedDeviceKey(name, owner));

    await save(first);
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ patch: expect.objectContaining({ weight: 75 }) }));
    expect(localStorage.getItem(protectedDeviceKey(name, owner))).toBe(later);

    await save(second);
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ patch: expect.objectContaining({ weight: 76 }) }));
    expect(localStorage.getItem(protectedDeviceKey(name, owner))).toBeNull();
    expect(blocked()).toBe(false);
    first.unmount(); second.unmount();
});

it('lets a form keep typing after the other tab saved and cleared the draft it had loaded', async () => {
    const owner = storageOwner();
    await prepareUnlockedTestArchive(owner);
    acceptSaves();
    const first = mount();
    act(() => first.result.current.setWeight('75'));
    const second = mount();
    expect(second.result.current.weight).toBe('75');
    await save(second);
    expect(localStorage.getItem(protectedDeviceKey(name, owner))).toBeNull();

    act(() => first.result.current.setWeight('77'));
    expect(readDatedDraft(name, owner).values?.weight).toBe('77');
    expect(blocked()).toBe(false);
    first.unmount(); second.unmount();
});

it('opens a form that an earlier version had left with competing copies', async () => {
    const owner = storageOwner();
    await prepareUnlockedTestArchive(owner);
    writeDatedDraft(name, owner, { weight: '75' });
    for (const [id, weight] of [['a', '75'], ['b', '76']]) {
        writeDeviceValue('draft:dated-intent:' + id.repeat(32), JSON.stringify({
            __logbookDatedWriterIntent: 1, owner, draftName: name, revisionId: id.repeat(32), values: { weight },
        }), owner);
    }
    const dispatch = acceptSaves();
    const hook = mount();
    expect(hook.result.current.weight).toBe('75');
    act(() => hook.result.current.setWeight('78'));
    await save(hook);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(blocked()).toBe(false);
    hook.unmount();
});
});

describe('A draft the device cannot store', () => {
it('stays on screen, refuses save and reload, and recovers when space returns', async () => {
    const owner = storageOwner();
    await prepareUnlockedTestArchive(owner);
    const dispatch = acceptSaves();
    const hook = mount();
    act(() => hook.result.current.setWeight('75'));
    const stored = localStorage.getItem(protectedDeviceKey(name, owner));
    vi.mocked(localStorage.setItem).mockImplementation((key, value) => {
        if (key === protectedDeviceKey(name, owner)) throw new DOMException('Quota exceeded', 'QuotaExceededError');
        storeItem(key, value);
    });
    act(() => hook.result.current.setWeight('76'));
    expect(hook.result.current.weight).toBe('76');
    expect(useAppStore.getState().saveError).toContain('se chiudi l’app lo perdi');
    await save(hook);
    expect(dispatch).not.toHaveBeenCalled();
    expect(() => draftRegistry.flushAll({ strict: true })).toThrow('bozze');
    expect(localStorage.getItem(protectedDeviceKey(name, owner))).toBe(stored);
    expect(localStorage.getItem(deviceKey(name, owner))).toBeNull();

    vi.mocked(localStorage.setItem).mockImplementation(storeItem);
    await save(hook);
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ patch: expect.objectContaining({ weight: 76 }) }));
    expect(localStorage.getItem(protectedDeviceKey(name, owner))).toBeNull();
    hook.unmount();
});

it('blocks the form on an unreadable copy without touching its bytes', async () => {
    const owner = storageOwner();
    await prepareUnlockedTestArchive(owner);
    writeDeviceValue(name, JSON.stringify({ __logbookDatedDraft: 3, owner, values: { weight: '75' } }), owner);
    const bytes = localStorage.getItem(protectedDeviceKey(name, owner));
    const dispatch = acceptSaves();
    const hook = mount();
    expect(hook.result.current.weight).toBe('');
    expect(blocked()).toBe(true);
    act(() => hook.result.current.setWeight('80'));
    await save(hook);
    expect(dispatch).not.toHaveBeenCalled();
    expect(() => draftRegistry.flushAll({ strict: true })).toThrow('bozze');
    expect(hook.result.current.handleCancelEdit()).toBe(false);
    expect(localStorage.getItem(protectedDeviceKey(name, owner))).toBe(bytes);
    hook.unmount();
});
});
