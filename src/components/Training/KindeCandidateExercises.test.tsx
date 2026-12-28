import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import type { KindeCandidateFitnessSnapshot } from '../../lib/auth/kindeCandidateFitnessRealm';
import { useDialogStore } from '../../store/useDialogStore';
import type { Exercise } from '../../types';
import { KindeCandidateExercises } from './KindeCandidateExercises';

vi.mock('../../store/useAppStore', () => ({
    useAppStore: () => { throw new Error('Catalogo account non deve accedere allo store guest'); },
}));
vi.mock('./exercises/ExerciseArchive', () => ({
    ExerciseArchive: ({ library, heading, onDuplicate, onEditItem, onDelete }: {
        library: Exercise[];
        heading: string;
        onDuplicate: (item: Exercise) => Promise<void>;
        onEditItem?: (item: Exercise) => void;
        onDelete?: (id: string) => void;
    }) => <div>
        <h3>{heading}</h3>
        {library.map(item => <div key={item.id}>
            <span>{item.name}</span>
            <button type="button" onClick={() => { void onDuplicate(item); }}>Duplica {item.name}</button>
            {onEditItem && <button type="button" onClick={() => { onEditItem(item); }}>Modifica {item.name}</button>}
            {onDelete && <button type="button" onClick={() => { onDelete(item.id); }}>Elimina {item.name}</button>}
        </div>)}
        <p>Modifica: {onEditItem ? 'sì' : 'no'}</p>
        <p>Elimina: {onDelete ? 'sì' : 'no'}</p>
    </div>,
}));

const exercise = (id: string, isDefault: boolean): Exercise => ({
    id, name: id, isDefault, muscles: [], secondaryMuscles: [], setsCount: 3, sets: [],
    trackingType: 'weight_reps',
});

function createRealm(library = [exercise('Personale', false), exercise('Globale', true)], routines: unknown[] = [], methods = {}) {
    const uid = 'k_' + 'X'.repeat(43);
    const snapshot = {
        owner: 'user:' + uid, principal: { uid, fenceEpoch: 1, healthConsentRevision: 1 },
        data: { library, routines },
    } as unknown as KindeCandidateFitnessSnapshot;
    return {
        state: { phase: 'ready', snapshot },
        submit: vi.fn().mockResolvedValue({ kind: 'cloud-acknowledged' }),
        captureEditWitness: () => ({ owner: snapshot.owner, isCurrent: () => true }),
        ...methods,
    } as unknown as ReturnType<typeof useKindeCandidateFitnessLifecycle>;
}

describe('catalogo esercizi Kinde', () => {
    it('shows only the personal archive if no catalog entries are present, including after a refresh', () => {
        const personal = createRealm([exercise('Personale', false)]);
        const { rerender } = render(<KindeCandidateExercises realm={personal} />);
        expect(screen.getByText('La tua libreria')).toBeDefined();
        expect(screen.queryByRole('group', { name: 'Fonte esercizi account' })).toBeNull();
        expect(screen.getByText('Personale')).toBeDefined();
        expect(screen.getByText('Modifica: sì')).toBeDefined();

        rerender(<KindeCandidateExercises realm={createRealm()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Catalogo (1)' }));
        expect(screen.getByText('Globale')).toBeDefined();
        rerender(<KindeCandidateExercises realm={personal} />);
        expect(screen.queryByRole('group', { name: 'Fonte esercizi account' })).toBeNull();
        expect(screen.getByRole('region', { name: 'Esercizi personali account' })).toBeDefined();
        expect(screen.getByText('Personale')).toBeDefined();
        expect(screen.queryByText('Globale')).toBeNull();
        expect(personal.submit).not.toHaveBeenCalled();
    });

    it('separa personali e catalogo e duplica nel solo realm account', async () => {
        const realm = createRealm();
        render(<KindeCandidateExercises realm={realm} />);
        expect(screen.getByRole('region', { name: 'Esercizi personali account' })).toBeDefined();
        expect(screen.getByText('Personale')).toBeDefined();
        expect(screen.queryByText('Globale')).toBeNull();
        expect(screen.getByText('Modifica: sì')).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: 'Catalogo (1)' }));
        expect(screen.getByRole('region', { name: 'Catalogo esercizi account' })).toBeDefined();
        expect(screen.queryByRole('region', { name: 'Esercizi personali account' })).toBeNull();
        expect(screen.getByText('Globale')).toBeDefined();
        expect(screen.queryByText('Personale')).toBeNull();
        expect(screen.getByText('Modifica: no')).toBeDefined();
        expect(screen.getByText('Elimina: no')).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: 'Duplica Globale' }));
        await waitFor(() => expect(realm.submit).toHaveBeenCalledOnce());
        const operation = vi.mocked(realm.submit).mock.calls[0][0];
        expect(operation).toMatchObject({
            type: 'exercise.upsert', exercise: { isDefault: false, name: 'Globale - 1' },
        });
    });

    it.each([
        [0, 'Eliminare questo esercizio dall’archivio personale?'],
        [1, 'Eliminare questo esercizio dall’archivio e dalla scheda che lo usa?'],
        [2, 'Eliminare questo esercizio dall’archivio e dalle 2 schede che lo usano?'],
    ])('names the %i routines affected and deletes only after confirmation', async (count, message) => {
        const { showConfirm, showAlert } = vi.mocked(useDialogStore.getState());
        const routines = Array.from({ length: count }, (_, index) => ({ id: `r${index}`, name: 'Scheda', exercises: [{ exId: 'Personale' }] }));
        const realm = createRealm(undefined, routines);
        render(<KindeCandidateExercises realm={realm} />);
        const remove = screen.getByRole('button', { name: 'Elimina Personale' });
        vi.mocked(showConfirm).mockReset().mockResolvedValueOnce(false).mockResolvedValue(true);
        vi.mocked(showAlert).mockReset().mockResolvedValue(undefined);
        await act(async () => { fireEvent.click(remove); });
        expect(showConfirm).toHaveBeenCalledExactlyOnceWith(message);
        expect(realm.submit).not.toHaveBeenCalled();
        vi.mocked(realm.submit).mockRejectedValueOnce(new Error('refused'));
        await act(async () => { fireEvent.click(remove); });
        expect(realm.submit).toHaveBeenCalledExactlyOnceWith({
            type: 'exercise.delete', id: 'Personale', expectedRoutineIds: routines.map(routine => routine.id),
        });
        expect(showAlert).toHaveBeenCalledExactlyOnceWith('L’eliminazione dell’esercizio non è confermata. Controlla prima di riprovare.');
    });

    it('explains a draft that cannot be opened and closes one that opens too late', async () => {
        const showAlert = vi.mocked(useDialogStore.getState().showAlert);
        showAlert.mockReset().mockResolvedValue(undefined);
        let current = true;
        let finish!: (draft: unknown) => void;
        const openExerciseDraft = vi.fn().mockRejectedValueOnce(new Error('locked')).mockRejectedValueOnce(new Error('locked'))
            .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
        render(<KindeCandidateExercises realm={createRealm(undefined, [], {
            openExerciseDraft, captureEditWitness: () => ({ isCurrent: () => current }),
        })} />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Modifica Personale' })); });
        expect(openExerciseDraft).toHaveBeenLastCalledWith('Personale');
        expect(showAlert).toHaveBeenLastCalledWith(expect.stringContaining('premi «Riprendi» o «Crea» per ritrovarlo'));
        const create = screen.getByRole<HTMLButtonElement>('button', { name: 'Crea esercizio' });
        await act(async () => { fireEvent.click(create); });
        expect(showAlert).toHaveBeenLastCalledWith(expect.stringContaining('è ancora su questo dispositivo'));
        fireEvent.click(create);
        expect(create.disabled).toBe(true);
        current = false;
        const close = vi.fn();
        await act(async () => { finish({ close }); });
        expect(close).toHaveBeenCalledOnce();
        expect(screen.getByText('Esercizi personali')).toBeDefined();
    });
});
