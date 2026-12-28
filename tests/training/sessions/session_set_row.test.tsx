import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import SessionSetRow from '../../../src/components/Training/session/SessionSetRow';
import SessionExerciseCard from '../../../src/components/Training/session/SessionExerciseCard';
import { DurableWorkoutEditScope } from '../../../src/components/UI/bufferedWorkoutScope';
import { useDialogStore } from '../../../src/store/useDialogStore';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { renderWithReadyGuest } from '../../setup';

type Row = ComponentProps<typeof SessionSetRow>;
const row = (props: Partial<Row> = {}) => <SessionSetRow
    set={{ id: 's1', kg: '80', reps: '10' }} sIndex={0} exIndex={0} isOpenMenu={false} onToggleMenu={vi.fn()}
    onRemoveSet={vi.fn()} onUpdateSet={vi.fn()} onUpdateSetTarget={vi.fn()} onAddSpecialSet={vi.fn()}
    onUpdateSpecialSet={vi.fn()} onRemoveSpecialSet={vi.fn()} {...props} />;
const edit = (field: HTMLElement, value: string) => { fireEvent.change(field, { target: { value } }); fireEvent.blur(field); };

describe('set row', () => {
    it('the options menu offers the techniques and says when it is open', () => {
        const onToggleMenu = vi.fn();
        const onAddSpecialSet = vi.fn();
        const { rerender } = render(row({ onToggleMenu }));
        const options = screen.getByRole('button', { name: 'Opzioni serie 1' });
        expect(options.getAttribute('aria-expanded')).toBe('false');
        expect(screen.queryByText('Dropset')).toBeNull();
        fireEvent.click(options);
        expect(onToggleMenu).toHaveBeenCalledExactlyOnceWith('s1');
        rerender(row({ isOpenMenu: true, onAddSpecialSet }));
        expect(options.getAttribute('aria-expanded')).toBe('true');
        fireEvent.click(screen.getByText('Dropset'));
        fireEvent.click(screen.getByText('Isometria'));
        expect(onAddSpecialSet.mock.calls).toEqual([[0, 'dropset', 's1'], [0, 'isometry', 's1']]);
    });

    it('numbers each technique, and edits or removes the right segment', async () => {
        await prepareUnlockedTestArchive('guest');
        const onUpdateSet = vi.fn();
        const onUpdateSpecialSet = vi.fn();
        const onRemoveSpecialSet = vi.fn();
        renderWithReadyGuest(row({ onUpdateSet, onUpdateSpecialSet, onRemoveSpecialSet, set: { id: 's1', kg: '90', reps: '8', segments: [
            { technique: 'dropset', id: 'd1', kg: '70', reps: '6' }, { technique: 'dropset', id: 'd2', kg: '60', reps: '5' },
            { technique: 'isometry', id: 'i1', kg: '40', reps: '', time: '30' }, { technique: 'isometry', id: 'i2', kg: '35', reps: '', time: '15' },
        ] } }));
        expect(screen.getAllByText(/^↳/).map(label => label.textContent)).toEqual(['↳ Dropset 1', '↳ Dropset 2', '↳ Isometria 1', '↳ Isometria 2']);
        edit(screen.getByDisplayValue('90'), '95');
        expect(onUpdateSet).toHaveBeenCalledExactlyOnceWith(0, 's1', 'kg', '95');
        edit(screen.getByDisplayValue('60'), '55');
        edit(screen.getByDisplayValue('30'), '25');
        expect(onUpdateSpecialSet.mock.calls).toEqual([[0, 's1', 'segments', 'd2', 'kg', '55'], [0, 's1', 'segments', 'i1', 'time', '25']]);
        const showConfirm = vi.mocked(useDialogStore.getState().showConfirm).mockReset();
        const remove = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Rimuovi Dropset 2' })); });
        showConfirm.mockResolvedValueOnce(false);
        await remove();
        expect(showConfirm).toHaveBeenCalledExactlyOnceWith('Vuoi davvero rimuovere Dropset 2 da questa serie?');
        expect(onRemoveSpecialSet).not.toHaveBeenCalled();
        showConfirm.mockResolvedValue(true);
        await remove();
        expect(onRemoveSpecialSet).toHaveBeenCalledExactlyOnceWith(0, 's1', 'segments', 'd2');
    });

    it('removes no technique if the diary changed while the question was open', async () => {
        const onRemoveSpecialSet = vi.fn();
        const isCurrent = vi.fn(() => false);
        vi.mocked(useDialogStore.getState().showConfirm).mockReset().mockResolvedValue(true);
        render(<DurableWorkoutEditScope.Provider value={() => isCurrent}>
            {row({ onRemoveSpecialSet, set: { id: 's1', kg: '', reps: '', segments: [{ technique: 'dropset', id: 'd1', kg: '', reps: '' }] } })}
        </DurableWorkoutEditScope.Provider>);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Rimuovi Dropset 1' })); });
        expect(isCurrent).toHaveBeenCalled();
        expect(onRemoveSpecialSet).not.toHaveBeenCalled();
    });

    it('asks a time for exercises measured in time', () => {
        render(row({ trackingType: 'time', set: { id: 's1', kg: '', reps: '', time: '60s' } }));
        expect(screen.getByPlaceholderText<HTMLInputElement>('Tempo (es. 60s)').value).toBe('60s');
    });
});

describe('live workout callback freshness with memoized set rows', () => {
    it('routes an unchanged row to the latest callbacks after a parent update', () => {
        const set = { id: 'set-1', kg: '', reps: '' };
        const oldToggle = vi.fn();
        const currentToggle = vi.fn();
        const oldRemove = vi.fn();
        const currentRemove = vi.fn();
        const handlers = {
            onUpdateSet: vi.fn(),
            onAddSpecialSet: vi.fn(),
            onUpdateSpecialSet: vi.fn(),
            onRemoveSpecialSet: vi.fn(),
            onUpdateSetTarget: vi.fn(),
        };
        const props = { set, sIndex: 2, exIndex: 3, trackingType: 'weight_reps',
            isOpenMenu: false, onToggleMenu: oldToggle, onRemoveSet: oldRemove, ...handlers };
        const { rerender } = render(<SessionSetRow {...props} />);
        rerender(<SessionSetRow {...props} onToggleMenu={currentToggle} onRemoveSet={currentRemove} />);
        fireEvent.click(screen.getByRole('button', { name: 'Opzioni serie 3' }));
        fireEvent.click(screen.getByRole('button', { name: 'Rimuovi serie 3' }));
        expect(currentToggle).toHaveBeenCalledWith('set-1');
        expect(currentRemove).toHaveBeenCalledWith(3, 2, 'set-1', undefined, null, set);
        expect(oldToggle).not.toHaveBeenCalled();
        expect(oldRemove).not.toHaveBeenCalled();
    });

    it('uses fresh RIR callbacks while its selector remains open after a memoized parent update', () => {
        const originalUpdate = vi.fn();
        const currentUpdate = vi.fn();
        const originalToggle = vi.fn();
        const currentToggle = vi.fn();
        const props = {
            set: { id: 'set-rir', kg: '35', reps: '8' },
            sIndex: 1, exIndex: 2, trackingType: 'weight_reps', isOpenMenu: true,
            onToggleMenu: originalToggle, onRemoveSet: vi.fn(), onUpdateSet: originalUpdate,
            onAddSpecialSet: vi.fn(), onUpdateSpecialSet: vi.fn(),
            onRemoveSpecialSet: vi.fn(), onUpdateSetTarget: vi.fn(),
        };
        const { rerender } = render(<SessionSetRow {...props} />);
        fireEvent.click(screen.getByRole('button', { name: 'Imposta RIR serie 2: non registrato' }));
        expect(screen.getAllByRole('menuitemradio')).toHaveLength(11);
        rerender(<SessionSetRow {...props} onUpdateSet={currentUpdate} onToggleMenu={currentToggle} />);
        fireEvent.click(screen.getByRole('menuitemradio', { name: '0' }));
        expect(currentUpdate).toHaveBeenCalledWith(2, 'set-rir', 'rir', 0);
        expect(currentToggle).toHaveBeenCalledWith('set-rir');
        expect(originalUpdate).not.toHaveBeenCalled();
        expect(originalToggle).not.toHaveBeenCalled();
    });
    it('keeps the exercise index when adding an advanced technique', () => {
        const addSpecial = vi.fn();
        render(<SessionSetRow
            set={{ id: 'set-2', kg: '30', reps: '10' }}
            exIndex={4} sIndex={0} isOpenMenu={true}
            onToggleMenu={vi.fn()} onRemoveSet={vi.fn()} onUpdateSet={vi.fn()}
            onAddSpecialSet={addSpecial} onUpdateSpecialSet={vi.fn()}
            onRemoveSpecialSet={vi.fn()} onUpdateSetTarget={vi.fn()}
        />);
        fireEvent.click(screen.getByRole('button', { name: 'Dropset' }));
        expect(addSpecial).toHaveBeenCalledWith(4, 'dropset', 'set-2');
    });

    it('updates callbacks through the memoized exercise card without changing set identity', () => {
        const originalRemove = vi.fn();
        const nextRemove = vi.fn();
        const exItem = { exId: 'press', sessionNote: '', sets: [{ id: 'set-3', kg: '', reps: '' }] };
        const props = {
            exItem, exIndex: 5, totalExercises: 1,
            libDef: { name: 'Press', trackingType: 'weight_reps' },
            pastWorkouts: [], isHistoryOpen: false, isSetupOpen: false,
            openSpecialMenuId: null,
            onToggleHistory: vi.fn(), onToggleSetup: vi.fn(),
            onRemoveExercise: vi.fn(), onUpdateSetupNote: vi.fn(),
            onUpdateSessionNote: vi.fn(), onUpdateTechnicalStandard: vi.fn(),
            onAddSet: vi.fn(), onRemoveSet: originalRemove,
            onUpdateSet: vi.fn(), onAddSpecialSet: vi.fn(),
            onUpdateSpecialSet: vi.fn(), onRemoveSpecialSet: vi.fn(),
            onUpdateSetTarget: vi.fn(), onToggleSpecialMenu: vi.fn(),
        };
        const { rerender } = render(<SessionExerciseCard {...props} />);
        rerender(<SessionExerciseCard {...props} onRemoveSet={nextRemove} />);
        fireEvent.click(screen.getByRole('button', { name: 'Rimuovi serie 1' }));
        expect(nextRemove.mock.calls[0].slice(0, 3)).toEqual([5, 0, 'set-3']);
        expect(originalRemove).not.toHaveBeenCalled();
    });
});
