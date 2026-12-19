import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import type { KindeCandidateFitnessSnapshot } from '../../lib/auth/kindeCandidateFitnessRealm';
import { KindeCandidateSharePanel } from './KindeCandidateSharePanel';
import { createKindeCandidatePreparedJson } from '../../lib/auth/kindeCandidatePreparedJson';
import { decodeImport } from '../../lib/backup';

vi.mock('../../store/useAppStore', () => ({
    useAppStore: () => { throw new Error('Account share cannot read guest business data'); },
}));

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
const files: Blob[] = [];
const create = vi.fn((blob: Blob) => {
    files.push(blob);
    return 'blob:share-' + files.length;
});
const revoke = vi.fn();
const owner = 'user:k_' + 'X'.repeat(43);

function fixture(accountOwner = owner) {
    const snapshot = {
        owner: accountOwner, principal: {},
        data: {
            library: [
                { id: 'ex-1', name: 'Squat', setsCount: 3, sets: [] },
                { id: 'ex-2', name: 'Panca', setsCount: 3, sets: [] },
            ],
            routines: [
                { id: 'r-1', name: 'Forza', exercises: [{ exId: 'ex-1', setsCount: 3 }] },
                { id: 'r-2', name: 'Altro', exercises: [{ exId: 'ex-2', setsCount: 3 }] },
            ],
            trainingCycles: [{ id: 'c-1', name: 'Ciclo forza', durationWeeks: 4, routines: [{ routineId: 'r-1', frequencyPerWeek: 2 }] }],
            history: [{ id: 'private-history', date: '2026-10-12', exercises: [] }],
            profile: { height: '181' },
            nutrition: { '2026-10-12': { weight: 71 } },
        },
    } as unknown as KindeCandidateFitnessSnapshot;
    const witness = { current: true };
    const captureEditWitness = vi.fn(() => ({ owner: accountOwner, isCurrent: () => witness.current }));
    const realm = { state: { phase: 'ready', snapshot }, captureEditWitness } as unknown as Realm;
    return { realm, witness, captureEditWitness };
}

const prepare = () => fireEvent.click(screen.getByRole('button', { name: 'Prepara JSON da condividere' }));
const changeSelection = (title: string, value: string) =>
    fireEvent.change(screen.getByLabelText('Modalità selezione ' + title), { target: { value } });

describe('Kinde selective share export', () => {
    beforeEach(() => {
        files.length = 0;
        create.mockClear();
        revoke.mockClear();
        Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create });
        Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revoke });
    });
    afterEach(() => {
        cleanup();
        if (createDescriptor) Object.defineProperty(URL, 'createObjectURL', createDescriptor);
        else Reflect.deleteProperty(URL, 'createObjectURL');
        if (revokeDescriptor) Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor);
        else Reflect.deleteProperty(URL, 'revokeObjectURL');
    });

    it('exports selected cycles and their exact dependencies, excluding private data and account identity', async () => {
        const { realm } = fixture();
        render(<KindeCandidateSharePanel realm={realm} busy={false} />);
        changeSelection('Esercizi (Libreria)', 'none');
        changeSelection('Schede (Routines)', 'none');
        changeSelection('Pianificazioni (Cicli)', 'custom');
        expect(screen.getByRole('button', { name: 'Prepara JSON da condividere' })).toHaveProperty('disabled', true);
        fireEvent.click(screen.getByRole('checkbox', { name: 'Ciclo forza' }));
        prepare();
        expect(files).toHaveLength(1);
        expect(screen.getByRole('link', { name: 'Scarica JSON da condividere' }).getAttribute('download')).toBe('logbook_condivisione.json');
        const payload = JSON.parse(await files[0].text());
        expect(payload).toMatchObject({ format: 'logbook-backup', version: 3, type: 'share', owner: null, syncProtocolVersion: 4 });
        expect(Object.keys(payload.userData).sort()).toEqual(['library', 'routines', 'trainingCycles']);
        expect(payload.recovery).toBeUndefined();
        expect(payload.userData.library.map((item: { id: string }) => item.id)).toEqual(['ex-1']);
        expect(payload.userData.routines.map((item: { id: string }) => item.id)).toEqual(['r-1']);
        expect(payload.userData.trainingCycles.map((item: { id: string }) => item.id)).toEqual(['c-1']);
        expect(decodeImport(payload, 'user:k_' + 'Y'.repeat(43)).share).toBe(true);
    });

    it('invalidates prepared files when selection, snapshot or session changes', () => {
        const { realm, witness } = fixture();
        const view = render(<KindeCandidateSharePanel realm={realm} busy={false} />);
        prepare();
        changeSelection('Esercizi (Libreria)', 'none');
        expect(screen.queryByRole('link')).toBeNull();
        expect(revoke).toHaveBeenCalledWith('blob:share-1');
        prepare();
        witness.current = false;
        expect(fireEvent.click(screen.getByRole('link'))).toBe(false);
        expect(screen.queryByRole('link')).toBeNull();
        expect(revoke).toHaveBeenCalledWith('blob:share-2');
        prepare();
        expect(files).toHaveLength(2);
        witness.current = true;
        prepare();
        const next = fixture();
        view.rerender(<KindeCandidateSharePanel realm={next.realm} busy={false} />);
        expect(screen.queryByRole('link')).toBeNull();
        expect(revoke).toHaveBeenCalledWith('blob:share-3');
        prepare();
        view.unmount();
        expect(revoke).toHaveBeenCalledWith('blob:share-4');
    });

    it('does not prepare a file without a matching owner witness and releases a URL if post-allocation verification throws', () => {
        const { realm, captureEditWitness } = fixture();
        captureEditWitness.mockReturnValue({ owner: 'user:other', isCurrent: () => true });
        render(<KindeCandidateSharePanel realm={realm} busy={false} />);
        prepare();
        expect(create).not.toHaveBeenCalled();
        expect(screen.getByRole('alert')).toBeDefined();
        const guard = vi.fn().mockReturnValueOnce(true).mockImplementationOnce(() => { throw new Error('Fence unreadable'); });
        expect(() => createKindeCandidatePreparedJson({ json: '{}', filename: 'test.json' }, guard)).toThrow('Fence unreadable');
        expect(revoke).toHaveBeenCalledWith('blob:share-1');
    });
});
