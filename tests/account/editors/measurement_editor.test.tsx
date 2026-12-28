import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KindeCandidateMeasurementTabs } from '../../../src/components/Data/KindeCandidateMeasurements';
import { getLocalDateString, shiftDateString } from '../../../src/lib/utils/date';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';
import type { NutritionDay, UserData } from '../../../src/types';
import { accountRealm, confirmed, dayOf, deferred, deviceDraft, dialogs, type Realm } from './accountEditorFixture';

const today = getLocalDateString();
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
let dialog: ReturnType<typeof dialogs>;
beforeEach(() => { dialog = dialogs(); });
afterEach(cleanup);

const emptyValues = {
    measureTime: '', weight: '', bf: '', waist: '', neck: '', hip: '', chest: '', shoulders: '',
    biceps: '', thighs: '', calves: '', calculateBf: false,
};

function fixture(initial: Record<string, unknown> = {}, nutrition: Record<string, NutritionDay> = {}, profile: UserData['profile'] = {}) {
    const draft = deviceDraft({ date: today, hasExisting: false, submitted: false, values: { ...emptyValues }, saved: { ...emptyValues }, ...initial });
    const openMeasurementDraft = vi.fn(async (_date: string) => draft);
    const saveMeasurementDraft = vi.fn(async (_draft: unknown): Promise<unknown> => confirmed);
    const account = accountRealm({ profile, nutrition }, { openMeasurementDraft, saveMeasurementDraft });
    return { ...account, draft, openMeasurementDraft, saveMeasurementDraft };
}
function renderTabs(realm: Realm, activeTab = 'measurements') {
    const onSelectHistory = vi.fn();
    const onSelectMeasurements = vi.fn();
    const Tabs = ({ tab }: { tab: string }) => {
        const [date, setDate] = useState<string | null>(null);
        return <KindeCandidateMeasurementTabs realm={realm} dataId="data" activeTab={tab}
        chosenDate={date} onChooseDate={setDate} onSelectMeasurements={onSelectMeasurements} onSelectHistory={onSelectHistory} onSelectSleepDate={vi.fn()} />;
    };
    const view = render(<Tabs tab={activeTab} />);
    return { onSelectHistory, onSelectMeasurements, show: (tab: string) => view.rerender(<Tabs tab={tab} />) };
}
async function openEditor() {
    fireEvent.click(button('Inserisci misurazione'));
    await screen.findByRole('region', { name: 'Modulo misurazione account' });
}
const weight = () => screen.getByLabelText<HTMLInputElement>(/^Peso/);

describe('account measurement editor', () => {
    it('keeps the typed value and the encrypted draft when the save fails, then saves on retry', async () => {
        const { realm, draft, saveMeasurementDraft } = fixture();
        saveMeasurementDraft.mockRejectedValueOnce(new Error('offline'));
        renderTabs(realm);
        await openEditor();
        fireEvent.change(weight(), { target: { value: '80.5' } });
        expect(draft.write).toHaveBeenLastCalledWith(expect.objectContaining({ weight: '80.5' }));
        fireEvent.click(button(/^Salva/));
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Il salvataggio online non è confermato. Quello che hai scritto resta su questo dispositivo: riprova.'));
        expect(weight().value).toBe('80.5');
        expect(draft.discard).not.toHaveBeenCalled();
        fireEvent.click(button(/^Salva/));
        await waitFor(() => expect(screen.queryByRole('region', { name: 'Modulo misurazione account' })).toBeNull());
        expect(saveMeasurementDraft).toHaveBeenCalledTimes(2);
    });

    it('explains an impossible weight and sends nothing', async () => {
        const { realm, saveMeasurementDraft } = fixture();
        renderTabs(realm);
        await openEditor();
        fireEvent.change(weight(), { target: { value: '999999' } });
        fireEvent.click(button(/^Salva/));
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('da 20 a 500 kg')));
        expect(saveMeasurementDraft).not.toHaveBeenCalled();
        expect(weight().value).toBe('999999');
    });

    it('stores each measure under its own field', async () => {
        const { realm, draft } = fixture({}, {}, { gender: 'F' });
        renderTabs(realm);
        await openEditor();
        const fields = [['Vita', 'waist', '80'], ['Collo', 'neck', '38'], ['Fianchi', 'hip', '95'], ['Torace', 'chest', '100'],
            ['Spalle', 'shoulders', '120'], ['Braccia', 'biceps', '36'], ['Cosce', 'thighs', '58'], ['Polpacci', 'calves', '37']];
        for (const [label, , value] of fields) fireEvent.change(screen.getByLabelText(new RegExp('^' + label)), { target: { value } });
        expect(draft.write.mock.lastCall![0]).toEqual({ ...emptyValues, ...Object.fromEntries(fields.map(([, field, value]) => [field, value])) });
    });

    it('hides the form as soon as the device refuses a keystroke', async () => {
        const { realm, draft, saveMeasurementDraft } = fixture();
        draft.write.mockImplementation(() => { throw new Error('quota'); });
        renderTabs(realm);
        await openEditor();
        fireEvent.change(weight(), { target: { value: '80.5' } });
        expect((await screen.findByRole('alert')).textContent).toContain('L’ultima modifica non è stata salvata');
        expect(screen.queryByLabelText(/^Peso/)).toBeNull();
        expect(saveMeasurementDraft).not.toHaveBeenCalled();
        fireEvent.click(button('Chiudi'));
        expect(draft.close).toHaveBeenCalledOnce();
        expect(draft.discard).not.toHaveBeenCalled();
    });

    it('ignores typing and saving after the session ended', async () => {
        const { realm, draft, saveMeasurementDraft, endSession } = fixture();
        renderTabs(realm);
        await openEditor();
        endSession();
        fireEvent.change(weight(), { target: { value: '80.5' } });
        fireEvent.click(button(/^Salva/));
        await act(async () => {});
        expect(draft.write).not.toHaveBeenCalled();
        expect(saveMeasurementDraft).not.toHaveBeenCalled();
    });

    it('releases a draft that finishes opening after the session ended', async () => {
        const { realm, draft, openMeasurementDraft, endSession } = fixture();
        const opening = deferred<typeof draft>();
        openMeasurementDraft.mockReturnValueOnce(opening.promise);
        renderTabs(realm);
        fireEvent.click(button('Inserisci misurazione'));
        endSession();
        await act(async () => { opening.resolve(draft); });
        expect(draft.close).toHaveBeenCalledOnce();
        expect(screen.queryByRole('region', { name: 'Modulo misurazione account' })).toBeNull();
    });

    it('asks before «Annulla» drops the input, without mentioning drafts', async () => {
        const { realm, draft, saveMeasurementDraft } = fixture();
        renderTabs(realm);
        await openEditor();
        expect(document.body.textContent).not.toMatch(/bozza/i);
        fireEvent.change(weight(), { target: { value: '80.5' } });
        dialog.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(button('Annulla')); });
        expect(draft.discard).not.toHaveBeenCalled();
        expect(weight().value).toBe('80.5');
        await act(async () => { fireEvent.click(button('Annulla')); });
        expect(draft.discard).toHaveBeenCalledOnce();
        expect(dialog.confirm).toHaveBeenCalledTimes(2);
        expect(saveMeasurementDraft).not.toHaveBeenCalled();
        expect(button('Inserisci misurazione')).toBeDefined();
    });

    it('asks about input found again on the device, not about an untouched form', async () => {
        const resumed = fixture({ values: { ...emptyValues, weight: '80.5' } });
        renderTabs(resumed.realm);
        await openEditor();
        await act(async () => { fireEvent.click(button('Annulla')); });
        expect(dialog.confirm).toHaveBeenCalledOnce();
        cleanup();
        const untouched = fixture();
        renderTabs(untouched.realm);
        await openEditor();
        await act(async () => { fireEvent.click(button('Annulla')); });
        expect(dialog.confirm).toHaveBeenCalledOnce();
        expect(untouched.draft.discard).toHaveBeenCalledOnce();
    });

    it('leaves the form but keeps the device copy when the session has ended', async () => {
        const { realm, draft, endSession } = fixture();
        renderTabs(realm);
        await openEditor();
        endSession();
        fireEvent.click(button('Annulla'));
        expect(draft.discard).not.toHaveBeenCalled();
        expect(draft.close).toHaveBeenCalledOnce();
        expect(screen.queryByRole('region', { name: 'Modulo misurazione account' })).toBeNull();
    });

    it('says when the device refuses to drop the input, without trapping the person in the form', async () => {
        const { realm, draft } = fixture();
        draft.discard.mockImplementation(() => { throw new Error('locked'); });
        renderTabs(realm);
        await openEditor();
        fireEvent.click(button('Annulla'));
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('L’annullamento non è riuscito: quello che hai scritto è ancora su questo dispositivo. Riprova.');
        expect(draft.close).toHaveBeenCalledOnce();
        expect(button('Inserisci misurazione')).toBeDefined();
    });

    it('stores a typed body fat and refuses an impossible one before sending', async () => {
        const { realm, draft, saveMeasurementDraft } = fixture();
        renderTabs(realm);
        await openEditor();
        const bodyFat = screen.getByLabelText(/^Percentuale di massa grassa/);
        fireEvent.change(weight(), { target: { value: '80.5' } });
        fireEvent.change(bodyFat, { target: { value: '184' } });
        fireEvent.click(button(/^Salva/));
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Inserisci una massa grassa valida. Valori ammessi: da 2 a 75%.'));
        expect(saveMeasurementDraft).not.toHaveBeenCalled();
        fireEvent.change(bodyFat, { target: { value: '18.4' } });
        expect(draft.write).toHaveBeenLastCalledWith(expect.objectContaining({ bf: '18.4', calculateBf: false }));
        fireEvent.click(button(/^Salva/));
        await waitFor(() => expect(saveMeasurementDraft).toHaveBeenCalledOnce());
    });

    it('explains what the estimate still needs instead of blaming the connection', async () => {
        const { realm, saveMeasurementDraft } = fixture({ values: { ...emptyValues, weight: '80', calculateBf: true } });
        renderTabs(realm);
        await openEditor();
        fireEvent.click(button(/^Salva/));
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Imposta il sesso nella sezione Biometria per calcolare la massa grassa.'));
        expect(saveMeasurementDraft).not.toHaveBeenCalled();
    });

    it('names the day of a recovered draft instead of saving it under the selected day', async () => {
        const { realm } = fixture({ date: '2026-01-10' });
        renderTabs(realm);
        await openEditor();
        expect(screen.getByText(/lasciato a metà la misurazione del 10\/01\/2026/)).toBeDefined();
        const date = screen.getByLabelText<HTMLInputElement>('Data della misurazione');
        expect(date.value).toBe('2026-01-10');
        expect(date.disabled).toBe(true);
    });

    it('explains a failed opening', async () => {
        const { realm, openMeasurementDraft } = fixture();
        openMeasurementDraft.mockRejectedValueOnce(new Error('locked'));
        renderTabs(realm);
        fireEvent.click(button('Inserisci misurazione'));
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledWith(expect.stringContaining('Non è stato possibile aprire la misurazione')));
    });
});

describe('account measurement of the chosen day', () => {
    const recorded = () => within(screen.getByRole('region', { name: 'Misurazioni corporee account' }));
    const day = dayOf(today, { weight: 80.5, waist: 86, measurementTime: '07:50', kcal: 2000 });

    it('shows the recorded values and offers to edit them', async () => {
        const { realm, openMeasurementDraft } = fixture({}, { [today]: day });
        renderTabs(realm);
        expect(recorded().getByText('80,5 kg')).toBeDefined();
        expect(recorded().getByText('86 cm')).toBeDefined();
        expect(screen.getByText('Rilevata alle 07:50')).toBeDefined();
        expect(recorded().queryByText('Collo')).toBeNull();
        expect(screen.queryByText(/bozza|riprendi/i)).toBeNull();
        fireEvent.click(button('Modifica'));
        await waitFor(() => expect(openMeasurementDraft).toHaveBeenCalledExactlyOnceWith(today));
    });

    it('offers to resume only when this account has one on the device', () => {
        const { realm } = fixture({}, { [today]: day });
        const key = protectedDeviceKey('draft_measurement', 'user:k_' + 'X'.repeat(43));
        localStorage.setItem(protectedDeviceKey('draft_measurement', 'user:k_' + 'Y'.repeat(43)), 'altrui');
        renderTabs(realm);
        expect(button('Modifica')).toBeDefined();
        cleanup();
        localStorage.setItem(key, 'cifrata');
        renderTabs(realm);
        expect(button('Riprendi')).toBeDefined();
        expect(recorded().getByText('80,5 kg')).toBeDefined();
        localStorage.clear();
    });
});

describe('account measurement history', () => {
    const yesterday = shiftDateString(today, -1);
    const nutrition = { [yesterday]: dayOf(yesterday, { weight: '79', steps: 5000 }) };
    const choose = (action: string) => {
        fireEvent.click(button(/^(Azioni|Opzioni|Menu)/));
        fireEvent.click(screen.getByRole('menuitem', { name: action }));
    };

    it('deletes only the measurement, using the displayed values as precondition', async () => {
        const { realm, submit } = fixture({}, nutrition);
        renderTabs(realm, 'history');
        choose('Elimina misurazione');
        await waitFor(() => expect(submit).toHaveBeenCalledExactlyOnceWith({
            type: 'measurement.delete', date: yesterday, expected: expect.objectContaining({ weight: '79' }),
        }));
        expect(submit.mock.calls[0][0]).not.toHaveProperty('expected.steps');
    });

    it.each(['refused', 'session ended'])('does not delete when the confirmation is %s', async reason => {
        const { realm, submit, endSession } = fixture({}, nutrition);
        const answer = deferred<boolean>();
        dialog.confirm.mockReturnValueOnce(answer.promise);
        renderTabs(realm, 'history');
        choose('Elimina misurazione');
        if (reason === 'session ended') endSession();
        await act(async () => { answer.resolve(reason === 'session ended'); });
        expect(submit).not.toHaveBeenCalled();
        expect(dialog.alert).not.toHaveBeenCalled();
    });

    it('reports a rejected deletion', async () => {
        const { realm, submit } = fixture({}, nutrition);
        submit.mockRejectedValueOnce(new Error('conflict'));
        renderTabs(realm, 'history');
        choose('Elimina misurazione');
        await waitFor(() => expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('L’eliminazione della misurazione non è confermata. Controlla prima di riprovare.'));
    });

    it('opens the chosen day and returns to the history after saving', async () => {
        const { realm, openMeasurementDraft } = fixture({ date: yesterday, hasExisting: true, values: { ...emptyValues, weight: '79' } }, nutrition);
        const view = renderTabs(realm, 'history');
        choose('Modifica misurazione');
        await waitFor(() => expect(openMeasurementDraft).toHaveBeenCalledExactlyOnceWith(yesterday));
        expect(view.onSelectMeasurements).toHaveBeenCalledOnce();
        view.show('measurements');
        fireEvent.click(await screen.findByRole('button', { name: /^Salva/ }));
        await waitFor(() => expect(view.onSelectHistory).toHaveBeenCalledOnce());
    });
});
