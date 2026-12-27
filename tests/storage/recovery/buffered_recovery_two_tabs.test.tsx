import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import { BufferedWorkoutScope } from '../../../src/components/UI/bufferedWorkoutScope';
import type { WorkoutSession } from '../../../src/types';
import { protectedDeviceKey, readDeviceValueStrict, writeDeviceValue } from '../../../src/lib/sync/deviceStorage';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { captureSession } from '../../../src/lib/sync/session';
import { requiredUpdateRecoveryRegistry } from '../../../src/lib/sync/requiredUpdateRecovery';
import { useAppStore } from '../../../src/store/useAppStore';
import { localStorageMock } from '../../setup';
import { field, initialGetItem, initialSetItem } from './bufferedRecoveryFixtures';

describe.each(['input', 'textarea'] as const)('one workout %s open in two tabs', kind => {
    const workoutId = 'same-workout';
    const draftName = `draft:buffered:${kind}:${workoutId}:stable-draft`;
    const scoped = (update: (value: string) => void, value = '') => (
        <BufferedWorkoutScope.Provider value={workoutId}>{field(kind, update, value)}</BufferedWorkoutScope.Provider>
    );
    const mount = (update: (value: string) => void, value = '') => render(scoped(update, value));
    const edited = (view: ReturnType<typeof render>) =>
        view.container.querySelector(kind === 'input' ? 'input' : 'textarea') as HTMLInputElement | HTMLTextAreaElement;
    const type = (view: ReturnType<typeof render>, value: string) => fireEvent.change(edited(view), { target: { value } });
    const blocked = () => useAppStore.getState().localPersistenceBlocked;
    let owner: string;
    const stored = () => readDeviceValueStrict(draftName, owner);
    const sealed = () => localStorage.getItem(protectedDeviceKey(draftName, owner));

    beforeEach(async () => {
        localStorageMock.getItem.mockImplementation(initialGetItem);
        localStorageMock.setItem.mockImplementation(initialSetItem);
        localStorage.clear();
        useAppStore.setState({
            localWorkout: { id: workoutId } as WorkoutSession,
            localPersistenceBlocked: false, syncHealth: 'synced',
            syncPresentation: 'normal', saveError: null,
        });
        owner = captureSession().owner;
        await prepareUnlockedTestArchive(owner);
    });
    afterEach(() => {
        useAppStore.setState({ localWorkout: null });
        vi.restoreAllMocks();
    });

    it('keeps the last edit, commits each tab\'s own text and blocks neither', () => {
        const firstUpdate = vi.fn();
        const secondUpdate = vi.fn();
        const first = mount(firstUpdate);
        const second = mount(secondUpdate);
        type(first, 'First tab');
        type(second, 'Second tab');
        expect(stored()).toBe('Second tab');
        expect(sealed()).toMatch(/^tlb-sealed:v1:/);
        act(() => requiredUpdateRecoveryRegistry.captureAll());

        fireEvent.blur(edited(first));
        expect(firstUpdate).toHaveBeenCalledExactlyOnceWith('First tab');
        first.rerender(scoped(firstUpdate, 'First tab'));
        expect(stored()).toBe('Second tab'); // typed later in the other tab

        fireEvent.blur(edited(second));
        expect(secondUpdate).toHaveBeenCalledExactlyOnceWith('Second tab');
        second.rerender(scoped(secondUpdate, 'Second tab'));
        expect(stored()).toBeNull();
        expect(blocked()).toBe(false);
        first.unmount(); second.unmount();
    });

    it('recovers the last edit after both tabs disappear without committing', () => {
        const first = mount(vi.fn());
        const second = mount(vi.fn());
        type(first, 'First tab');
        type(second, 'Second tab');
        const bytes = sealed();
        const update = vi.fn();
        const reopened = mount(update);
        expect(edited(reopened).value).toBe('Second tab');
        // Nothing new was typed: an update capture must not rewrite the copy.
        act(() => requiredUpdateRecoveryRegistry.captureAll());
        expect(sealed()).toBe(bytes);
        fireEvent.blur(edited(reopened));
        expect(update).toHaveBeenCalledExactlyOnceWith('Second tab');
        expect(blocked()).toBe(false);
        reopened.unmount(); first.unmount(); second.unmount();
    });

    it.each(['edited', 'committed'] as const)('never commits a draft it only loaded once the other tab has %s it', outcome => {
        const typing = mount(vi.fn());
        type(typing, 'Half a sen');
        const update = vi.fn();
        const untouched = mount(update, 'saved text');
        expect(edited(untouched).value).toBe('Half a sen');
        if (outcome === 'edited') type(typing, 'Half a sentence');
        else writeDeviceValue(draftName, null, owner);
        const after = sealed();

        fireEvent.blur(edited(untouched));
        expect(update).not.toHaveBeenCalled();
        expect(edited(untouched).value).toBe('saved text');
        expect(sealed()).toBe(after);

        type(untouched, 'New text');
        fireEvent.blur(edited(untouched));
        expect(update).toHaveBeenCalledExactlyOnceWith('New text');
        expect(blocked()).toBe(false);
        untouched.unmount(); typing.unmount();
    });

    it('opens a field that an earlier version had left with competing copies', () => {
        writeDeviceValue(draftName, 'Shared copy', owner);
        for (const [id, value] of [['a', 'Shared copy'], ['b', 'Other copy']]) {
            writeDeviceValue('draft:buffered-intent:' + id.repeat(32), JSON.stringify({
                __logbookBufferedWriterIntent: 1, owner, draftName, revisionId: id.repeat(32), value,
            }), owner);
        }
        const update = vi.fn();
        const view = mount(update);
        expect(edited(view).value).toBe('Shared copy');
        type(view, 'Continued');
        fireEvent.blur(edited(view));
        expect(update).toHaveBeenCalledExactlyOnceWith('Continued');
        expect(blocked()).toBe(false);
        view.unmount();
    });

    it('revises its own draft repeatedly and clears it only on acknowledgement', () => {
        const update = vi.fn();
        const view = mount(update);
        type(view, 'A');
        const firstCiphertext = sealed();
        type(view, 'B');
        expect(stored()).toBe('B');
        expect(sealed()).not.toBe(firstCiphertext);
        fireEvent.blur(edited(view));
        expect(update).toHaveBeenCalledExactlyOnceWith('B');
        expect(stored()).toBe('B');
        view.rerender(scoped(update, 'B'));
        expect(sealed()).toBeNull();
        expect(blocked()).toBe(false);
        view.unmount();
    });
});
