import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useDialogStore } from '../../../src/store/useDialogStore';
import { SessionPainPicker } from '../../../src/components/Training/session/SessionPainPicker';

function open(initial: string[] = []) {
    let current = initial;
    function Picker() {
        const [pains, setPains] = useState(initial);
        current = pains;
        return <SessionPainPicker pains={pains} onTogglePain={id =>
            setPains(list => list.includes(id) ? list.filter(pain => pain !== id) : [...list, id])} />;
    }
    render(<Picker />);
    fireEvent.click(screen.getByRole('button', { name: /Dolori muscolari/ }));
    return { pains: () => current, search: (value: string) => fireEvent.change(screen.getByPlaceholderText(/Cerca muscolo/), { target: { value } }) };
}

describe('sore muscles after the workout', () => {
    it('stays closed and optional until the person opens it', () => {
        render(<SessionPainPicker pains={[]} />);
        const toggle = screen.getByRole('button', { name: /Dolori muscolari.*Opzionale/ });
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(toggle);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toBeTruthy();
        fireEvent.click(toggle);
        expect(screen.queryByPlaceholderText(/Cerca muscolo/)).toBeNull();
    });

    it('adds a searched muscle, then removes it from the list after confirmation', async () => {
        const { pains, search } = open(['back_lats']);
        search('petto');
        fireEvent.click(screen.getByRole('button', { name: 'Petto Aggiungi' }));
        expect(pains()).toEqual(['back_lats', 'chest']);
        expect(screen.getByRole('button', { name: 'Petto Dolorante' })).toBeTruthy();
        expect(within(screen.getByRole('button', { name: /Dolori muscolari/ })).getByText('2 selezionati')).toBeTruthy();
        // The search result removes as well: it asks like the X.
        for (const name of ['Petto Dolorante', 'Rimuovi dolore Petto']) {
            vi.mocked(useDialogStore.getState().showConfirm).mockResolvedValueOnce(false);
            await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
            expect(pains()).toEqual(['back_lats', 'chest']);
        }
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Rimuovi dolore Petto' })); });
        expect(pains()).toEqual(['back_lats']);
    });

    it('never adds back a pain that another tab removed while the question was open', async () => {
        let answer!: (confirmed: boolean) => void;
        vi.mocked(useDialogStore.getState().showConfirm).mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
        const onTogglePain = vi.fn();
        const { rerender } = render(<SessionPainPicker pains={['chest']} onTogglePain={onTogglePain} />);
        fireEvent.click(screen.getByRole('button', { name: /Dolori muscolari/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Rimuovi dolore Petto' }));
        rerender(<SessionPainPicker pains={[]} onTogglePain={onTogglePain} />);
        await act(async () => { answer(true); });
        expect(onTogglePain).not.toHaveBeenCalled();
    });

    it('says when no muscle matches and clears the search', () => {
        const { search } = open();
        search('xyzxyz');
        expect(screen.getByText('Nessun muscolo trovato')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Cancella ricerca' }));
        expect(screen.queryByText('Nessun muscolo trovato')).toBeNull();
    });
});
