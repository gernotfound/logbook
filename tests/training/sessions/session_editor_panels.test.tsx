import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TrainingSession from '../../../src/components/Training/TrainingSession';
import { initializeLocal } from '../../../src/lib/sync/localRepository';
import { captureSession } from '../../../src/lib/sync/session';
import { useAppStore } from '../../../src/store/useAppStore';
import { useDialogStore } from '../../../src/store/useDialogStore';
import type { WorkoutSession } from '../../../src/types';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { emptyUserData, renderWithReadyGuest } from '../../setup';

const NAMES = ['Panca', 'Squat', 'Stacco', 'Trazioni'];
const showConfirm = vi.mocked(useDialogStore.getState().showConfirm);
const live = () => useAppStore.getState().localWorkout!.exercises;
const card = (name: string) => within(screen.getByRole('heading', { level: 3, name }).closest('article')!);
const press = (name: string, button: string | RegExp) => act(async () => { fireEvent.click(card(name).getByRole('button', { name: button })); });
const edit = (field: HTMLElement, value: string) => act(async () => { fireEvent.change(field, { target: { value } }); fireEvent.blur(field); });
/** Exercises whose panel is open, in the order shown. */
const open = (panel: 'Storico' | 'Setup') => NAMES.filter(name => screen.queryByRole('heading', { level: 3, name }))
    .filter(name => card(name).getByRole('button', { name: panel }).getAttribute('aria-expanded') === 'true');

beforeEach(async () => {
    localStorage.clear();
    showConfirm.mockReset().mockResolvedValue(true);
    const { owner } = captureSession();
    await prepareUnlockedTestArchive(owner);
    const activeWorkout: WorkoutSession = {
        id: 'live', routineName: 'Completo', date: '2026-08-20', globalStartTime: Date.now(),
        exercises: NAMES.map(name => ({ id: `item-${name}`, exId: name, sets: [{ id: `set-${name}`, kg: '10', reps: '5' }], sessionNote: '' })),
    };
    const userData = {
        ...emptyUserData, activeWorkout,
        library: NAMES.map(name => ({ id: name, name, setsCount: 1, sets: [], trackingType: 'weight_reps' as const })),
    };
    await initializeLocal(owner, userData);
    renderWithReadyGuest(<TrainingSession />, { localWorkout: activeWorkout, userData });
    for (const name of NAMES) await press(name, new RegExp(name));
});

describe('panels of a live session', () => {
    it('follow their exercise when others are moved or removed', async () => {
        await press('Stacco', 'Storico');
        await press('Squat', 'Setup');
        await press('Panca', 'Cambia posizione esercizio');
        await press('Panca', '4ª posizione');
        expect(live().map(item => item.exId)).toEqual(['Squat', 'Stacco', 'Trazioni', 'Panca']);
        expect([open('Storico'), open('Setup')]).toEqual([['Stacco'], ['Squat']]);
        await press('Panca', 'Cambia posizione esercizio');
        await press('Panca', '1ª posizione');
        expect([open('Storico'), open('Setup')]).toEqual([['Stacco'], ['Squat']]);
        await press('Panca', 'Rimuovi esercizio dalla sessione');
        expect(live().map(item => item.exId)).toEqual(['Squat', 'Stacco', 'Trazioni']);
        expect([open('Storico'), open('Setup')]).toEqual([['Stacco'], ['Squat']]);
    });

    it('close with the exercise they belong to, without opening on the next one', async () => {
        await press('Squat', 'Storico');
        await press('Squat', 'Setup');
        showConfirm.mockResolvedValueOnce(false);
        await press('Squat', 'Rimuovi esercizio dalla sessione');
        expect([open('Storico'), open('Setup')]).toEqual([['Squat'], ['Squat']]);
        await press('Squat', 'Rimuovi esercizio dalla sessione');
        expect(live().map(item => item.exId)).toEqual(['Panca', 'Stacco', 'Trazioni']);
        expect([open('Storico'), open('Setup')]).toEqual([[], []]);
    });

    it('store notes and techniques in the right exercise only', async () => {
        await press('Squat', 'Setup');
        // Each field says how long its text lasts, also to a screen reader.
        const hint = (label: string) => document.getElementById(card('Squat').getByLabelText(label).getAttribute('aria-describedby')!)?.textContent;
        expect(hint('Standard tecnico di questa sessione')).toContain('solo per questa sessione');
        expect(hint('Note esercizio')).toContain('in tutte le prossime sessioni');
        await edit(card('Squat').getByLabelText('Standard tecnico di questa sessione'), 'Fermo 1 s');
        await edit(card('Squat').getByLabelText('Note esercizio'), 'Sedile 4');
        await press('Squat', 'Opzioni serie 1');
        await press('Squat', 'Dropset');
        expect(card('Squat').queryByRole('button', { name: 'Dropset' })).toBeNull();
        expect(live()[1]).toMatchObject({ technicalStandard: 'Fermo 1 s', sets: [{ segments: [{ technique: 'dropset' }] }] });
        expect(useAppStore.getState().userData?.library?.map(item => item.notes)).toEqual([undefined, 'Sedile 4', undefined, undefined]);
        showConfirm.mockResolvedValueOnce(false);
        await press('Squat', 'Rimuovi Dropset 1');
        expect(live()[1].sets[0].segments).toHaveLength(1);
        await press('Squat', 'Rimuovi Dropset 1');
        expect(live()[1].sets[0].segments ?? []).toEqual([]);
        expect([0, 2, 3].map(index => live()[index].sets)).toEqual(['Panca', 'Stacco', 'Trazioni'].map(name => [{ id: `set-${name}`, kg: '10', reps: '5' }]));
    });
});
