import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KindeCandidateSleep } from '../../../src/components/Data/KindeCandidateSleep';
import type { useKindeCandidateFitnessLifecycle } from '../../../src/contexts/auth/useKindeCandidateFitnessLifecycle';
import type { KindeSleepDraft } from '../../../src/lib/auth/kindeCandidateSleepDraft';
import { useAppStore } from '../../../src/store/useAppStore';
import { useDialogStore } from '../../../src/store/useDialogStore';

const original = () => useAppStore.getState();
afterEach(() => { cleanup(); });

function fixture() {
    let current = true;
    const draft: KindeSleepDraft = {
        initial: {
            date: '2026-11-20', hasExisting: false, submitted: false,
            values: { sleepHours: '', sleepDeep: '', sleepLight: '',
                sleepRem: '', sleepAwake: '' },
            saved: { sleepHours: '', sleepDeep: '', sleepLight: '',
                sleepRem: '', sleepAwake: '' },
        },
        write: vi.fn(),
        discard: vi.fn(),
        close: vi.fn(),
    };
    const realm = {
        state: {
            phase: 'ready',
            snapshot: { owner: 'user:k_' + 'X'.repeat(43),
                principal: { uid: 'k_' + 'X'.repeat(43), fenceEpoch: 1, healthConsentRevision: 1 },
                data: { nutrition: {} },
            },
        },
        captureEditWitness: () => ({ isCurrent: () => current }),
        openSleepDraft: vi.fn(async () => draft),
        saveSleepDraft: vi.fn(async () => ({
            outcome: { kind: 'cloud-acknowledged' as const }, draftCleared: true,
        })),
    } as unknown as ReturnType<typeof useKindeCandidateFitnessLifecycle>;
    return { draft, realm, invalidate: () => { current = false; } };
}

function SleepHarness({ realm }: { realm: ReturnType<typeof useKindeCandidateFitnessLifecycle> }) {
    const [chosenDate, setChosenDate] = useState<string | null>(null);
    return <KindeCandidateSleep realm={realm} chosenDate={chosenDate} onChooseDate={setChosenDate} />;
}

describe('Kinde candidate sleep UI', () => {
    it('keeps a recovered sleep draft on its original day when history selects another date', async () => {
        const { draft, realm } = fixture();
        const onChooseDate = vi.fn();
        const { rerender } = render(<KindeCandidateSleep realm={realm} chosenDate="2026-11-20" onChooseDate={onChooseDate} />);
        fireEvent.click(screen.getByRole('button', { name: 'Inserisci sonno' }));
        await waitFor(() => expect(screen.getByLabelText('Ore di sonno totali')).toBeDefined());
        rerender(<KindeCandidateSleep realm={realm} chosenDate="2026-11-19" onChooseDate={onChooseDate} />);
        expect(screen.getByLabelText('Data della notte')).toHaveProperty('value', '2026-11-20');
        expect(screen.getByText(/lasciato a metà il sonno del 20\/11\/2026.*passare al 19\/11\/2026/)).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
        expect(screen.getByLabelText('Data della notte')).toHaveProperty('value', '2026-11-19');
        expect(draft.discard).toHaveBeenCalledOnce();
        expect(draft.write).not.toHaveBeenCalled();
        expect(realm.saveSleepDraft).not.toHaveBeenCalled();
    });

    it('writes each input through the Kinde draft and sends exactly one realm save, not the guest writer', async () => {
        const { draft, realm } = fixture();
        const state = original();
        const guestWrite = vi.fn();
        useAppStore.setState({ dispatchDomainOperation: guestWrite as typeof state.dispatchDomainOperation });
        try {
            render(<SleepHarness realm={realm} />);
            fireEvent.change(screen.getByLabelText('Data della notte'), { target: { value: '2026-11-20' } });
            fireEvent.click(screen.getByRole('button', { name: 'Inserisci sonno' }));
            await waitFor(() => expect(realm.openSleepDraft).toHaveBeenCalledWith('2026-11-20'));
            await waitFor(() => expect((screen.getByRole('button', { name: 'Giorno precedente' }) as HTMLButtonElement).disabled).toBe(true));
            expect((screen.getByLabelText('Data della notte') as HTMLInputElement).disabled).toBe(true);
            fireEvent.change(screen.getByLabelText('Ore di sonno totali'), { target: { value: '07:30' } });
            expect(draft.write).toHaveBeenCalledWith(expect.objectContaining({ sleepHours: '07:30' }));
            fireEvent.click(screen.getByRole('button', { name: 'Salva sonno' }));
            await waitFor(() => expect(realm.saveSleepDraft).toHaveBeenCalledTimes(1));
            expect(realm.saveSleepDraft).toHaveBeenCalledWith(draft);
            expect(guestWrite).not.toHaveBeenCalled();
        } finally {
            useAppStore.setState({ dispatchDomainOperation: state.dispatchDomainOperation });
        }
    });

    it('stores every phase of the night under its own field', async () => {
        const { draft, realm } = fixture();
        render(<KindeCandidateSleep realm={realm} chosenDate="2026-11-20" onChooseDate={vi.fn()} />);
        fireEvent.click(screen.getByRole('button', { name: 'Inserisci sonno' }));
        await screen.findByLabelText('Ore di sonno totali');
        const fields = [['Ore di sonno totali', 'sleepHours', '07:30'], ['Sonno profondo', 'sleepDeep', '01:10'],
            ['Sonno leggero', 'sleepLight', '04:20'], ['Sonno REM', 'sleepRem', '02:00'], ['Tempo sveglio', 'sleepAwake', '00:15']];
        for (const [label, , value] of fields) fireEvent.change(screen.getByLabelText(label), { target: { value } });
        expect(vi.mocked(draft.write).mock.lastCall![0]).toEqual(Object.fromEntries(fields.map(([, field, value]) => [field, value])));
    });

    it('hides all account sleep controls without ready consent and does not adopt guest data', () => {
        const { realm } = fixture();
        const closed = { ...realm, state: { phase: 'closed' } } as ReturnType<typeof useKindeCandidateFitnessLifecycle>;
        const { rerender } = render(<SleepHarness realm={closed} />);
        expect(screen.queryByRole('region', { name: 'Sonno account' })).toBeNull();
        rerender(<SleepHarness realm={realm} />);
        expect(screen.getByRole('region', { name: 'Sonno account' })).toBeDefined();
        expect(screen.queryByText('Sonno inserito da ospite')).toBeNull();
    });

    it('does not allow input writes after an owner/session witness becomes invalid', async () => {
        const { draft, realm, invalidate } = fixture();
        render(<SleepHarness realm={realm} />);
        fireEvent.click(screen.getByRole('button', { name: 'Inserisci sonno' }));
        await waitFor(() => expect(screen.getByLabelText('Ore di sonno totali')).toBeDefined());
        invalidate();
        fireEvent.change(screen.getByLabelText('Ore di sonno totali'), { target: { value: '08:00' } });
        expect(draft.write).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Salva sonno' }));
        expect(realm.saveSleepDraft).not.toHaveBeenCalled();
    });

    it('returns to the day once the night is saved or cancelled', async () => {
        vi.mocked(useDialogStore.getState().showConfirm).mockReset().mockResolvedValue(true);
        const { draft, realm } = fixture();
        render(<SleepHarness realm={realm} />);
        const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
        for (const leave of ['Salva sonno', 'Annulla']) {
            await press('Inserisci sonno');
            expect(screen.getByRole('region', { name: 'Modulo sonno account' })).toBeDefined();
            await press(leave);
            expect(screen.queryByRole('region', { name: 'Modulo sonno account' })).toBeNull();
        }
        expect(realm.saveSleepDraft).toHaveBeenCalledOnce();
        expect(draft.discard).toHaveBeenCalledOnce();
    });

    describe('when something goes wrong', () => {
        const button = (name: string) => screen.getByRole('button', { name });
        const { showAlert, showConfirm } = useDialogStore.getState();
        beforeEach(() => {
            vi.mocked(showAlert).mockReset().mockResolvedValue(undefined);
            vi.mocked(showConfirm).mockReset().mockResolvedValue(true);
        });
        async function opened() {
            const setup = fixture();
            render(<SleepHarness realm={setup.realm} />);
            await act(async () => { fireEvent.click(button('Inserisci sonno')); });
            return setup;
        }

        it('keeps the form open after a failed save', async () => {
            const { realm } = await opened();
            vi.mocked(realm.saveSleepDraft).mockRejectedValueOnce(new Error('offline'));
            fireEvent.change(screen.getByLabelText('Ore di sonno totali'), { target: { value: '07:30' } });
            await act(async () => { fireEvent.click(button('Salva sonno')); });
            expect(showAlert).toHaveBeenCalledExactlyOnceWith('Il salvataggio online non è confermato. Quello che hai scritto resta su questo dispositivo: riprova.');
            expect(screen.getByLabelText<HTMLInputElement>('Ore di sonno totali').value).toBe('07:30');
        });

        it('stops editing as soon as the device refuses a value', async () => {
            const { draft, realm } = await opened();
            vi.mocked(draft.write).mockImplementation(() => { throw new Error('quota'); });
            fireEvent.change(screen.getByLabelText('Ore di sonno totali'), { target: { value: '07:30' } });
            expect(screen.getByRole('alert').textContent).toContain('L’ultima modifica non è stata salvata');
            expect(screen.queryByRole('button', { name: 'Salva sonno' })).toBeNull();
            expect(realm.saveSleepDraft).not.toHaveBeenCalled();
            fireEvent.click(button('Chiudi'));
            expect(draft.close).toHaveBeenCalledOnce();
            expect(draft.discard).not.toHaveBeenCalled();
        });

        it('asks before dropping a typed night', async () => {
            const { draft } = await opened();
            fireEvent.change(screen.getByLabelText('Ore di sonno totali'), { target: { value: '07:30' } });
            vi.mocked(showConfirm).mockResolvedValueOnce(false);
            await act(async () => { fireEvent.click(button('Annulla')); });
            expect(draft.discard).not.toHaveBeenCalled();
            expect(screen.getByLabelText<HTMLInputElement>('Ore di sonno totali').value).toBe('07:30');
            await act(async () => { fireEvent.click(button('Annulla')); });
            expect(showConfirm).toHaveBeenCalledTimes(2);
            expect(draft.discard).toHaveBeenCalledOnce();
        });

        it('leaves the form even when the device refuses to drop the input', async () => {
            const { draft } = await opened();
            vi.mocked(draft.discard).mockImplementationOnce(() => { throw new Error('storage'); });
            await act(async () => { fireEvent.click(button('Annulla')); });
            expect(showConfirm).not.toHaveBeenCalled();
            expect(showAlert).toHaveBeenCalledExactlyOnceWith('L’annullamento non è riuscito: quello che hai scritto è ancora su questo dispositivo. Riprova.');
            expect(draft.close).toHaveBeenCalledOnce();
            expect(button('Inserisci sonno')).toBeDefined();
        });

        it('explains a draft that cannot be opened and closes one that opens too late', async () => {
            const { realm, draft, invalidate } = fixture();
            render(<SleepHarness realm={realm} />);
            vi.mocked(realm.openSleepDraft).mockRejectedValueOnce(new Error('locked'))
                .mockImplementationOnce(async () => { invalidate(); return draft; });
            await act(async () => { fireEvent.click(button('Inserisci sonno')); });
            expect(showAlert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Non è stato possibile aprire il sonno'));
            await act(async () => { fireEvent.click(button('Inserisci sonno')); });
            expect(draft.close).toHaveBeenCalledOnce();
            expect(screen.queryByLabelText('Ore di sonno totali')).toBeNull();
        });
    });
});
