import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import type { KindeCandidateFitnessSnapshot } from '../../lib/auth/kindeCandidateFitnessRealm';
import { KindeCandidateCsvPanel } from './KindeCandidateCsvPanel';

vi.mock('../../store/useAppStore', () => ({
    useAppStore: () => { throw new Error('Account CSV cannot read guest business data'); },
}));

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
const created: Blob[] = [];
const createURL = vi.fn((blob: Blob) => {
    created.push(blob);
    return `blob:account-csv-${created.length}`;
});
const revokeURL = vi.fn();

const snapshot = (owner = 'k_account'): KindeCandidateFitnessSnapshot => ({
    owner,
    principal: {},
    data: {
        history: [{ id: 'session-1', date: '2026-11-30', routineName: '=unsafe', exercises: [] }],
        nutrition: { '2026-11-30': { date: '2026-11-30', weight: 72, steps: 1500 } },
    },
}) as unknown as KindeCandidateFitnessSnapshot;

function ready(data = snapshot(), witness = { current: true }) {
    const captureEditWitness = vi.fn(() => ({ owner: data.owner, isCurrent: () => witness.current }));
    return { realm: {
        state: { phase: 'ready', snapshot: data }, captureEditWitness,
    } as unknown as Realm, captureEditWitness, witness };
}

describe('Kinde account CSV portability', () => {
    beforeEach(() => {
        created.length = 0;
        createURL.mockClear();
        revokeURL.mockClear();
        Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createURL });
        Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeURL });
    });

    afterEach(() => {
        if (createDescriptor) Object.defineProperty(URL, 'createObjectURL', createDescriptor);
        else Reflect.deleteProperty(URL, 'createObjectURL');
        if (revokeDescriptor) Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor);
        else Reflect.deleteProperty(URL, 'revokeObjectURL');
    });

    it('prepares only current owner data as explicit BOM-prefixed CSV downloads', async () => {
        const { realm } = ready();
        render(<KindeCandidateCsvPanel realm={realm} busy={false} />);
        expect(screen.queryByRole('link')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Prepara file CSV' }));
        expect(screen.getAllByRole('link').map(link => link.getAttribute('download')))
            .toEqual(['allenamenti.csv', 'misurazioni.csv', 'passi.csv']);
        expect(screen.queryByRole('link', { name: 'Scarica cardio.csv' })).toBeNull();
        expect(created).toHaveLength(3);
        for (const file of created) {
            expect(file.type).toBe('text/csv;charset=utf-8');
            const bytes = new Uint8Array(await file.arrayBuffer());
            expect([...bytes.slice(0, 3)]).toEqual([239, 187, 191]);
            expect([...bytes.slice(3, 6)]).not.toEqual([239, 187, 191]);
        }
        expect(await created[0].text()).toContain('"\'=unsafe"');
        expect(screen.getByText(/non sono cifrati/)).toBeDefined();
        expect(screen.getByText(/non può confermare che sia stato salvato/)).toBeDefined();
    });

    it('rejects downloads after the session fence changes and disposes every URL', () => {
        const { realm, witness } = ready();
        render(<KindeCandidateCsvPanel realm={realm} busy={false} />);
        fireEvent.click(screen.getByRole('button', { name: 'Prepara file CSV' }));
        witness.current = false;
        const link = screen.getByRole('link', { name: 'Scarica allenamenti.csv' });
        expect(fireEvent.click(link)).toBe(false);
        expect(screen.queryByRole('link')).toBeNull();
        expect(revokeURL).toHaveBeenCalledTimes(3);
        expect(screen.getByRole('alert')).toBeDefined();
    });

    it('releases plaintext file URLs on snapshot replacement, discard and unmount', () => {
        const { realm } = ready();
        const view = render(<KindeCandidateCsvPanel realm={realm} busy={false} />);
        fireEvent.click(screen.getByRole('button', { name: 'Prepara file CSV' }));
        const next = ready(snapshot('k_other'));
        view.rerender(<KindeCandidateCsvPanel realm={next.realm} busy={false} />);
        expect(screen.queryByRole('link')).toBeNull();
        expect(revokeURL).toHaveBeenCalledTimes(3);
        fireEvent.click(screen.getByRole('button', { name: 'Prepara file CSV' }));
        fireEvent.click(screen.getByRole('button', { name: 'Scarta file CSV temporanei' }));
        expect(revokeURL).toHaveBeenCalledTimes(6);
        fireEvent.click(screen.getByRole('button', { name: 'Prepara file CSV' }));
        view.unmount();
        expect(revokeURL).toHaveBeenCalledTimes(9);
    });

    it('fails closed without a verified realm, data, or complete Blob URL allocation', () => {
        const invalid = ready();
        invalid.witness.current = false;
        const view = render(<KindeCandidateCsvPanel realm={invalid.realm} busy={false} />);
        fireEvent.click(screen.getByRole('button', { name: 'Prepara file CSV' }));
        expect(screen.getByRole('alert')).toBeDefined();
        expect(createURL).not.toHaveBeenCalled();

        const mismatched = ready();
        mismatched.captureEditWitness.mockReturnValue({ owner: 'k_foreign', isCurrent: () => true });
        view.rerender(<KindeCandidateCsvPanel realm={mismatched.realm} busy={false} />);
        fireEvent.click(screen.getByRole('button', { name: 'Prepara file CSV' }));
        expect(createURL).not.toHaveBeenCalled();

        const empty = ready({ ...snapshot(), data: { history: [], nutrition: {} } } as KindeCandidateFitnessSnapshot);
        view.rerender(<KindeCandidateCsvPanel realm={empty.realm} busy={false} />);
        fireEvent.click(screen.getByRole('button', { name: 'Prepara file CSV' }));
        expect(screen.getByText(/Non ci sono allenamenti/)).toBeDefined();

        const valid = ready();
        view.rerender(<KindeCandidateCsvPanel realm={valid.realm} busy={false} />);
        createURL.mockImplementationOnce(blob => {
            created.push(blob);
            return 'blob:account-csv-partial';
        }).mockImplementationOnce(() => { throw new Error('disk unavailable'); });
        fireEvent.click(screen.getByRole('button', { name: 'Prepara file CSV' }));
        expect(revokeURL).toHaveBeenCalledWith('blob:account-csv-partial');
        expect(screen.queryByRole('link')).toBeNull();
        expect(screen.getByRole('alert')).toBeDefined();
    });
});
