import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import type { KindeCandidateFitnessSnapshot } from '../../lib/auth/kindeCandidateFitnessRealm';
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
        </div>)}
        <p>Modifica: {onEditItem ? 'sì' : 'no'}</p>
        <p>Elimina: {onDelete ? 'sì' : 'no'}</p>
    </div>,
}));

const exercise = (id: string, isDefault: boolean): Exercise => ({
    id, name: id, isDefault, muscles: [], secondaryMuscles: [], setsCount: 3, sets: [],
    trackingType: 'weight_reps',
});

function createRealm() {
    const uid = 'k_' + 'X'.repeat(43);
    const snapshot = {
        owner: 'user:' + uid, principal: { uid, fenceEpoch: 1, healthConsentRevision: 1 },
        data: { library: [exercise('Personale', false), exercise('Globale', true)] },
    } as unknown as KindeCandidateFitnessSnapshot;
    return {
        state: { phase: 'ready', snapshot },
        submit: vi.fn().mockResolvedValue({ kind: 'cloud-acknowledged' }),
        captureEditWitness: () => ({ owner: snapshot.owner, isCurrent: () => true }),
    } as unknown as ReturnType<typeof useKindeCandidateFitnessLifecycle>;
}

describe('catalogo esercizi Kinde', () => {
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
});
