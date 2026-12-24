import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKindeCustomFoodEditor } from '../../../src/hooks/useKindeCustomFoodEditor';
import { useKindeMealPortionEditor } from '../../../src/hooks/useKindeMealPortionEditor';
import { useKindeSupplementEditor } from '../../../src/hooks/useKindeSupplementEditor';
import type { SupplementDraftRecord } from '../../../src/lib/auth/kindeCandidateSupplementDraft';
import { emptyCustomFoodDraft } from '../../../src/lib/nutrition/customFoodDraft';
import type { LoggedMealItem, Supplement, UserData } from '../../../src/types';
import { accountRealm, confirmed, dayOf, deviceDraft, dialogs, type Realm } from './accountEditorFixture';

const DATE = '2026-11-20';
let dialog: ReturnType<typeof dialogs>;
beforeEach(() => { dialog = dialogs(); });
afterEach(cleanup);
const snapshotOf = (realm: Realm) => {
    if (realm.state.phase !== 'ready') throw new Error('Fixture not ready');
    return realm.state.snapshot;
};
const queued = { outcome: { kind: 'local-pending' as const }, draftCleared: false };

describe('account meal portion draft', () => {
    const item: LoggedMealItem = { id: 'm1', name: 'Riso', meal: 'Pranzo', quantity: 100, kcal: 350, carbs: 78, pro: 7, fat: 1 };
    const activeOf = (quantity = '100', date = DATE) => ({ date, basis: item, values: { quantity, meal: 'Pranzo' } });

    function setup({ data = { nutrition: { [DATE]: dayOf(DATE, { meals: [item] }) } }, active = null, submitted = false }: {
        data?: Partial<UserData>; active?: ReturnType<typeof activeOf> | null; submitted?: boolean;
    } = {}) {
        const draft = {
            ...deviceDraft({ active, submitted }),
            start: vi.fn((date: string, _id: string) => activeOf('100', date)),
            write: vi.fn((values: { quantity: string | number; meal: string }) => ({ date: DATE, basis: item, values })),
            matchesBasis: vi.fn(() => true),
            discardPristine: vi.fn(() => false),
        };
        const openMealPortionDraft = vi.fn(async () => draft);
        const saveMealPortionDraft = vi.fn(async (_draft: unknown): Promise<unknown> => confirmed);
        const removeMealPortionDraft = vi.fn(async (_draft: unknown): Promise<unknown> => confirmed);
        const account = accountRealm(data, { openMealPortionDraft, saveMealPortionDraft, removeMealPortionDraft });
        const snapshot = snapshotOf(account.realm);
        const selectDate = vi.fn();
        const hook = renderHook(() => useKindeMealPortionEditor(account.realm, snapshot, DATE, selectDate));
        return { ...account, ...hook, draft, selectDate, openMealPortionDraft, saveMealPortionDraft, removeMealPortionDraft };
    }

    it('stores each change before showing it and saves once', async () => {
        const { result, draft, saveMealPortionDraft } = setup();
        await waitFor(() => expect(result.current.ready).toBe(true));
        act(() => result.current.start(item));
        act(() => result.current.input!.write({ quantity: '150', meal: 'Pranzo' }));
        expect(draft.write).toHaveBeenCalledExactlyOnceWith({ quantity: '150', meal: 'Pranzo' });
        expect(result.current.input?.values.quantity).toBe('150');
        await act(async () => { expect(await result.current.save()).toBe(true); });
        expect(saveMealPortionDraft).toHaveBeenCalledExactlyOnceWith(draft);
    });

    it('keeps the previous value visible when the device refuses the change', async () => {
        const { result, draft } = setup({ active: activeOf('120') });
        await waitFor(() => expect(result.current.ready).toBe(true));
        draft.write.mockImplementation(() => { throw new Error('quota'); });
        act(() => result.current.input!.write({ quantity: '150', meal: 'Pranzo' }));
        expect(result.current.input?.values.quantity).toBe('120');
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Impossibile conservare la modifica. La bozza precedente è conservata.');
    });

    it('does not send an unchanged or invalid portion', async () => {
        const { result, draft, saveMealPortionDraft } = setup({ active: activeOf() });
        await waitFor(() => expect(result.current.ready).toBe(true));
        await act(async () => { expect(await result.current.save()).toBe(true); });
        act(() => result.current.input!.write({ quantity: '-5', meal: 'Pranzo' }));
        expect(draft.write).toHaveBeenCalled();
        saveMealPortionDraft.mockClear();
        await act(async () => { expect(await result.current.save()).toBe(false); });
        expect(saveMealPortionDraft).not.toHaveBeenCalled();
    });

    it('refuses to overwrite a meal changed on the server', async () => {
        const { result, draft, saveMealPortionDraft, removeMealPortionDraft } = setup({ active: activeOf('150') });
        draft.matchesBasis.mockReturnValue(false);
        await waitFor(() => expect(result.current.ready).toBe(true));
        await act(async () => { expect(await result.current.save()).toBe(false); });
        await act(async () => { expect(await result.current.save(true)).toBe(false); });
        expect(dialog.alert).toHaveBeenCalledWith('Il pasto è cambiato sul server. La bozza cifrata è conservata.');
        expect(saveMealPortionDraft).not.toHaveBeenCalled();
        expect(removeMealPortionDraft).not.toHaveBeenCalled();
    });

    it('marks a portion as stale when its meal no longer exists', async () => {
        const { result } = setup({ active: activeOf('150'), data: { nutrition: { [DATE]: dayOf(DATE, { meals: [] }) } } });
        await waitFor(() => expect(result.current.ready).toBe(true));
        expect(result.current.stale).toBe(true);
        expect(result.current.input?.readOnly).toBe(true);
    });

    it('does not report success until the server acknowledged and the draft is cleared', async () => {
        const { result, saveMealPortionDraft } = setup({ active: activeOf('150') });
        await waitFor(() => expect(result.current.ready).toBe(true));
        saveMealPortionDraft.mockResolvedValueOnce(queued);
        await act(async () => { expect(await result.current.save()).toBe(false); });
        saveMealPortionDraft.mockRejectedValueOnce(new Error('offline'));
        await act(async () => { expect(await result.current.save()).toBe(false); });
        expect(dialog.alert).toHaveBeenLastCalledWith('Errore durante il salvataggio del pasto.');
    });

    it('removes a meal through its own writer', async () => {
        const { result, draft, saveMealPortionDraft, removeMealPortionDraft } = setup({ active: activeOf() });
        await waitFor(() => expect(result.current.ready).toBe(true));
        await act(async () => { expect(await result.current.save(true)).toBe(true); });
        expect(removeMealPortionDraft).toHaveBeenCalledExactlyOnceWith(draft);
        expect(saveMealPortionDraft).not.toHaveBeenCalled();
    });

    it('resumes a draft on its own day and never writes it on another', async () => {
        const { result, draft, selectDate, saveMealPortionDraft } = setup({ active: activeOf('150', '2026-11-19') });
        await waitFor(() => expect(result.current.ready).toBe(true));
        expect(result.current.input).toBeUndefined();
        await act(async () => { expect(await result.current.save()).toBe(false); });
        act(() => result.current.resume());
        expect(selectDate).toHaveBeenCalledExactlyOnceWith('2026-11-19');
        expect(draft.write).not.toHaveBeenCalled();
        expect(saveMealPortionDraft).not.toHaveBeenCalled();
    });

    it('blocks a new edit while a previous save needs verification', async () => {
        const { result, draft } = setup({ active: activeOf('150'), submitted: true });
        await waitFor(() => expect(result.current.ready).toBe(true));
        act(() => result.current.start(item));
        expect(draft.start).not.toHaveBeenCalled();
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Salvataggio da verificare. La bozza è conservata.');
    });

    it('does nothing after the session ended', async () => {
        const { result, draft, saveMealPortionDraft, endSession } = setup({ active: activeOf('150') });
        await waitFor(() => expect(result.current.ready).toBe(true));
        const { input, save, resume } = result.current;
        endSession();
        act(() => { input!.write({ quantity: '1', meal: 'Pranzo' }); resume(); });
        await act(async () => { expect(await save()).toBe(false); });
        expect(draft.write).not.toHaveBeenCalled();
        expect(saveMealPortionDraft).not.toHaveBeenCalled();
    });

    it('reopens after a failed opening', async () => {
        const failing = setup();
        await waitFor(() => expect(failing.result.current.ready).toBe(true));
        failing.openMealPortionDraft.mockRejectedValueOnce(new Error('locked'));
        act(() => failing.result.current.reopen());
        await waitFor(() => expect(failing.result.current.failed).toBe(true));
        act(() => failing.result.current.reopen());
        await waitFor(() => expect(failing.result.current.ready).toBe(true));
        expect(failing.result.current.failed).toBe(false);
    });

    it('closing keeps modified input but frees an untouched portion', async () => {
        const { result, draft, openMealPortionDraft } = setup({ active: activeOf('150') });
        act(() => result.current.start(item));
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Editor porzione non ancora disponibile. Riprova.');
        await waitFor(() => expect(result.current.ready).toBe(true));
        act(() => result.current.start(null));
        expect(result.current.input).toBeUndefined();
        expect(result.current.active?.values.quantity).toBe('150');
        act(() => result.current.resume());
        expect(result.current.input?.values.quantity).toBe('150');
        draft.discardPristine.mockReturnValue(true);
        act(() => result.current.start(null));
        await waitFor(() => expect(openMealPortionDraft).toHaveBeenCalledTimes(2));
    });

    it('never frees a portion whose save needs verification', async () => {
        const { result, draft } = setup({ active: activeOf('150'), submitted: true });
        await waitFor(() => expect(result.current.ready).toBe(true));
        act(() => { result.current.input!.write({ quantity: '1', meal: 'Pranzo' }); result.current.start(null); });
        await act(async () => { expect(await result.current.save()).toBe(false); });
        expect(draft.discardPristine).not.toHaveBeenCalled();
        expect(draft.write).not.toHaveBeenCalled();
        expect(result.current.input).toBeUndefined();
    });

    it('reports a draft that the device cannot open or close', async () => {
        const { result, draft } = setup({ active: activeOf('150') });
        await waitFor(() => expect(result.current.ready).toBe(true));
        draft.start.mockImplementationOnce(() => { throw new Error('Bozza già aperta.'); });
        act(() => result.current.start(item));
        expect(dialog.alert).toHaveBeenLastCalledWith('Bozza già aperta.');
        draft.discardPristine.mockImplementationOnce(() => { throw new Error('quota'); });
        act(() => result.current.start(null));
        expect(dialog.alert).toHaveBeenLastCalledWith('Impossibile chiudere la bozza. Copia conservata.');
        expect(result.current.input?.values.quantity).toBe('150');
    });

    it('confirms only a cleared draft and stays silent when the session ends during the save', async () => {
        const { result, saveMealPortionDraft, endSession } = setup({ active: activeOf('150') });
        await waitFor(() => expect(result.current.ready).toBe(true));
        expect(result.current.stale).toBe(false);
        saveMealPortionDraft.mockResolvedValueOnce({ ...confirmed, draftCleared: false });
        await act(async () => { expect(await result.current.save()).toBe(false); });
        saveMealPortionDraft.mockImplementationOnce(async () => { endSession(); throw new Error('closed'); });
        await act(async () => { expect(await result.current.save()).toBe(false); });
        expect(dialog.alert).not.toHaveBeenCalled();
    });
});

describe('account custom food draft', () => {
    const values = { ...emptyCustomFoodDraft(), name: 'Pane', kcal: '265', carbs: '49', pro: '9', fat: '3' };
    type Location = 'meals' | 'archive';
    const activeOf = (location: Location, basis: unknown = null, current = values) => ({ location, basis, id: 'f1', values: current });

    function setup({ active = null, submitted = false }: { active?: ReturnType<typeof activeOf> | null; submitted?: boolean } = {}) {
        const draft = {
            ...deviceDraft({ active, submitted }),
            start: vi.fn((location: Location, id?: string | number) => activeOf(location, id === undefined ? null : { id })),
            write: vi.fn((next: typeof values) => activeOf('archive', null, next)),
            matchesBasis: vi.fn(() => true),
            discardPristine: vi.fn(() => false),
        };
        const openCustomFoodDraft = vi.fn(async () => draft);
        const saveCustomFoodDraft = vi.fn(async (_draft: unknown): Promise<unknown> => confirmed);
        const account = accountRealm({ customFoods: [] }, { openCustomFoodDraft, saveCustomFoodDraft });
        const snapshot = snapshotOf(account.realm);
        const select = vi.fn();
        const hook = renderHook(() => useKindeCustomFoodEditor(account.realm, snapshot, select));
        return { ...account, ...hook, draft, select, openCustomFoodDraft, saveCustomFoodDraft };
    }

    it('saves a valid food and returns to the archive after editing it from the diary', async () => {
        const { result, select, saveCustomFoodDraft } = setup({ active: activeOf('meals', { id: 'f1' }) });
        await waitFor(() => expect(result.current.ready).toBe(true));
        expect(result.current.editingId).toBe('f1');
        await act(async () => { expect(await result.current.save()).toBe(true); });
        expect(saveCustomFoodDraft).toHaveBeenCalledOnce();
        expect(select).toHaveBeenCalledExactlyOnceWith('archive');
    });

    it('explains invalid values and sends nothing', async () => {
        const { result, saveCustomFoodDraft } = setup({ active: activeOf('archive', null, { ...values, name: '' }) });
        await waitFor(() => expect(result.current.ready).toBe(true));
        await act(async () => { expect(await result.current.save()).toBe(false); });
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('errori nei dati dell’alimento'));
        expect(saveCustomFoodDraft).not.toHaveBeenCalled();
    });

    it('refuses to overwrite a food changed on the server', async () => {
        const { result, draft, saveCustomFoodDraft } = setup({ active: activeOf('archive', { id: 'f1' }) });
        draft.matchesBasis.mockReturnValue(false);
        await waitFor(() => expect(result.current.ready).toBe(true));
        expect(result.current.stale).toBe(true);
        expect(result.current.visibleIn('archive')).toBe(false);
        await act(async () => { expect(await result.current.save()).toBe(false); });
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('L’alimento è cambiato sul server. La bozza cifrata è conservata.');
        expect(saveCustomFoodDraft).not.toHaveBeenCalled();
    });

    it('does not report success for a queued or failed save', async () => {
        const { result, saveCustomFoodDraft, select } = setup({ active: activeOf('meals', { id: 'f1' }) });
        await waitFor(() => expect(result.current.ready).toBe(true));
        saveCustomFoodDraft.mockResolvedValueOnce(queued);
        await act(async () => { expect(await result.current.save()).toBe(false); });
        saveCustomFoodDraft.mockRejectedValueOnce(new Error('offline'));
        await act(async () => { expect(await result.current.save()).toBe(false); });
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Errore durante il salvataggio dell’alimento.');
        expect(select).not.toHaveBeenCalled();
    });

    it('closing keeps modified input but frees an untouched form', async () => {
        const { result, draft, openCustomFoodDraft } = setup({ active: activeOf('archive') });
        await waitFor(() => expect(result.current.ready).toBe(true));
        act(() => result.current.close());
        expect(result.current.active?.values.name).toBe('Pane');
        expect(result.current.visibleIn('archive')).toBe(false);
        expect(draft.discard).not.toHaveBeenCalled();
        draft.discardPristine.mockReturnValue(true);
        act(() => result.current.close());
        await waitFor(() => expect(openCustomFoodDraft).toHaveBeenCalledTimes(2));
    });

    it('blocks editing while a previous save needs verification', async () => {
        const { result, draft } = setup({ active: activeOf('archive'), submitted: true });
        await waitFor(() => expect(result.current.ready).toBe(true));
        act(() => { result.current.start('archive'); result.current.setValues({ ...values, name: 'Altro' }); });
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Salvataggio da verificare. La bozza è conservata.');
        expect(draft.start).not.toHaveBeenCalled();
        expect(draft.write).not.toHaveBeenCalled();
    });

    it('rejects a food without identity', async () => {
        const { result, draft } = setup();
        await waitFor(() => expect(result.current.ready).toBe(true));
        act(() => result.current.start('meals', { name: 'Senza id', kcal: 1, carbs: 0, pro: 0, fat: 0 } as Parameters<typeof result.current.start>[1]));
        expect(draft.start).not.toHaveBeenCalled();
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Alimento senza identificativo valido.');
    });

    it('opens new and existing foods where the draft belongs', async () => {
        const { result, draft, select } = setup();
        act(() => result.current.start('archive'));
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Editor alimento non ancora disponibile. Riprova.');
        await waitFor(() => expect(result.current.ready).toBe(true));
        expect(result.current.visibleIn('archive')).toBe(false);
        act(() => result.current.start('archive'));
        expect(draft.start).toHaveBeenLastCalledWith('archive', undefined);
        expect(result.current.editingId).toBeNull();
        expect(result.current.visibleIn('archive')).toBe(true);
        act(() => result.current.start('meals', { id: 'f1', name: 'Pane', kcal: 265, carbs: 49, pro: 9, fat: 3 }));
        expect(draft.start).toHaveBeenLastCalledWith('meals', 'f1');
        expect(result.current.editingId).toBe('f1');
        expect([result.current.visibleIn('meals'), result.current.visibleIn('archive')]).toEqual([true, false]);
        expect(select.mock.calls).toEqual([['archive'], ['meals']]);
    });

    it('stores each change before showing it and keeps the previous one on failure', async () => {
        const { result, draft } = setup({ active: activeOf('archive') });
        await waitFor(() => expect(result.current.ready).toBe(true));
        act(() => result.current.setValues(previous => ({ ...previous, name: previous.name + ' integrale' })));
        expect(draft.write).toHaveBeenCalledExactlyOnceWith({ ...values, name: 'Pane integrale' });
        expect(result.current.values.name).toBe('Pane integrale');
        draft.write.mockImplementationOnce(() => { throw new Error('quota'); });
        act(() => result.current.setValues({ ...values, name: 'Perso' }));
        expect(result.current.values.name).toBe('Pane integrale');
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Impossibile conservare la modifica. La bozza precedente è conservata.');
    });

    it.each([
        ['meals', { id: 'f1' }, 1], ['meals', null, 0], ['archive', { id: 'f1' }, 0],
    ] as const)('closing from %s with basis %j returns to the archive %i times', async (location, basis, times) => {
        const { result, select } = setup({ active: activeOf(location, basis) });
        await waitFor(() => expect(result.current.ready).toBe(true));
        act(() => result.current.close());
        expect(select).toHaveBeenCalledTimes(times);
        await act(async () => { expect(await result.current.save()).toBe(true); });
        expect(select).toHaveBeenCalledTimes(times * 2);
    });

    it('keeps the form open when the device cannot close it', async () => {
        const { result, draft } = setup({ active: activeOf('archive') });
        await waitFor(() => expect(result.current.ready).toBe(true));
        draft.discardPristine.mockImplementationOnce(() => { throw new Error('quota'); });
        act(() => result.current.close());
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Impossibile chiudere la bozza. Copia conservata.');
        expect(result.current.visibleIn('archive')).toBe(true);
    });

    it('does not report success while the draft is still on the device', async () => {
        const { result, saveCustomFoodDraft } = setup({ active: activeOf('archive') });
        await waitFor(() => expect(result.current.ready).toBe(true));
        saveCustomFoodDraft.mockResolvedValueOnce({ ...confirmed, draftCleared: false });
        await act(async () => { expect(await result.current.save()).toBe(false); });
    });

    it('does nothing after the session ended', async () => {
        const { result, draft, select, saveCustomFoodDraft, endSession } = setup({ active: activeOf('meals', { id: 'f1' }) });
        await waitFor(() => expect(result.current.ready).toBe(true));
        const { start, close, setValues, save } = result.current;
        endSession();
        act(() => { start('archive'); close(); setValues(values); });
        await act(async () => { expect(await save()).toBe(false); });
        for (const call of [draft.start, draft.write, draft.discardPristine, select, saveCustomFoodDraft]) expect(call).not.toHaveBeenCalled();
    });

    it('stays silent when the session ends during the save', async () => {
        const { result, saveCustomFoodDraft, endSession } = setup({ active: activeOf('archive') });
        await waitFor(() => expect(result.current.ready).toBe(true));
        expect(result.current.stale).toBe(false);
        saveCustomFoodDraft.mockImplementationOnce(async () => { endSession(); throw new Error('closed'); });
        await act(async () => { expect(await result.current.save()).toBe(false); });
        expect(dialog.alert).not.toHaveBeenCalled();
    });
});

describe('account supplement drafts', () => {
    const creatine: Supplement = { id: 's1', name: 'Creatina', unit: 'g', portion: 5 };
    const form = (values: Partial<NonNullable<SupplementDraftRecord['form']>['values']> = {}, basis: Supplement | null = creatine) =>
        ({ id: 's1', basis, values: { name: 'Creatina', unit: 'g', target: '', portion: '5', ...values } });
    const intake = (amount: string, date = DATE) => ({ id: 'i-' + date, date, basis: { id: 's1', name: 'Creatina', unit: 'g' }, amount });

    function setup(record: Record<string, unknown> = {}, supplements: Supplement[] = [creatine]) {
        const initial = { form: null, intakes: [], submitted: false, ...record } as unknown as SupplementDraftRecord;
        const draft = {
            ...deviceDraft(initial),
            startForm: vi.fn((_id?: string) => ({ ...initial, form: form() })),
            writeForm: vi.fn((field: string, value: string) => ({ ...initial, form: form({ [field]: value }) })),
            closePristineForm: vi.fn(() => initial),
            writeIntake: vi.fn((date: string, _id: string, amount: string) => ({ ...initial, intakes: [intake(amount, date)] })),
            ensureIntake: vi.fn((_date: string, _id: string) => initial),
            discardForm: vi.fn((_form: unknown) => ({ ...initial, form: null })),
            discardIntake: vi.fn((_entry: unknown) => ({ ...initial, intakes: [] })),
        };
        const openSupplementDraft = vi.fn(async () => draft);
        const saveSupplementDraft = vi.fn(async (_draft: unknown): Promise<unknown> => confirmed);
        const saveSupplementIntakeDraft = vi.fn(async (_draft: unknown, _selection: unknown): Promise<unknown> => confirmed);
        const account = accountRealm({ supplements, nutrition: {} }, { openSupplementDraft, saveSupplementDraft, saveSupplementIntakeDraft });
        const snapshot = snapshotOf(account.realm);
        const hook = renderHook(() => useKindeSupplementEditor(account.realm, snapshot, DATE));
        return { ...account, ...hook, draft, saveSupplementDraft, saveSupplementIntakeDraft };
    }

    it('records an intake with its own date and supplement', async () => {
        const { result, draft, saveSupplementIntakeDraft } = setup();
        await waitFor(() => expect(result.current.ready).toBe(true));
        act(() => result.current.editor.changeQuickInput('s1', '3'));
        expect(draft.writeIntake).toHaveBeenCalledExactlyOnceWith(DATE, 's1', '3');
        expect(result.current.editor.quickInputs.s1).toBe('3');
        await act(async () => { await result.current.editor.recordIntake(creatine); });
        expect(saveSupplementIntakeDraft).toHaveBeenCalledExactlyOnceWith(draft, {
            kind: 'supplement-intake', date: DATE, supplementId: 's1',
        });
    });

    it.each(['0', '-2', 'abc'])('rejects the amount %j', async amount => {
        const { result, saveSupplementIntakeDraft } = setup({ intakes: [intake(amount)] });
        await waitFor(() => expect(result.current.ready).toBe(true));
        await act(async () => { await result.current.editor.recordIntake(creatine); });
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Inserisci una quantità valida da assumere.');
        expect(saveSupplementIntakeDraft).not.toHaveBeenCalled();
    });

    it('does not record an amount typed for a different unit', async () => {
        const capsules = { ...creatine, unit: 'capsule' };
        const { result, saveSupplementIntakeDraft } = setup({ intakes: [intake('3')] }, [capsules]);
        await waitFor(() => expect(result.current.ready).toBe(true));
        expect(result.current.intakeDisabled('s1')).toBe(true);
        await act(async () => { await result.current.editor.recordIntake(capsules); });
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Integratore cambiato: quantità originale conservata.');
        expect(saveSupplementIntakeDraft).not.toHaveBeenCalled();
    });

    it('validates the form, reports a failed save and keeps the draft', async () => {
        const { result, draft, saveSupplementDraft } = setup({ form: form({ name: ' ' }) });
        await waitFor(() => expect(result.current.ready).toBe(true));
        await act(async () => { await result.current.editor.save(); });
        expect(saveSupplementDraft).not.toHaveBeenCalled();
        act(() => result.current.editor.changeForm('name', 'Creatina'));
        saveSupplementDraft.mockRejectedValueOnce(new Error('offline'));
        await act(async () => { await result.current.editor.save(); });
        expect(dialog.alert).toHaveBeenLastCalledWith("Errore durante il salvataggio dell'integratore.");
        expect(result.current.form?.values.name).toBe('Creatina');
        expect(draft.discardForm).not.toHaveBeenCalled();
    });

    it('does not save a form whose supplement changed on the server', async () => {
        const { result, saveSupplementDraft } = setup({ form: form() }, [{ ...creatine, portion: 10 }]);
        await waitFor(() => expect(result.current.ready).toBe(true));
        expect(result.current.staleForm).toBe(true);
        expect(result.current.formVisible).toBe(false);
        await act(async () => { await result.current.editor.save(); });
        expect(saveSupplementDraft).not.toHaveBeenCalled();
    });

    it('discards one draft at a time and only after confirmation', async () => {
        const entry = intake('3');
        const { result, draft } = setup({ form: form(), intakes: [entry] });
        await waitFor(() => expect(result.current.ready).toBe(true));
        dialog.confirm.mockResolvedValueOnce(false);
        await act(async () => { await result.current.discardIntake(entry.id); });
        expect(draft.discardIntake).not.toHaveBeenCalled();
        await act(async () => { await result.current.discardIntake(entry.id); });
        expect(draft.discardIntake).toHaveBeenCalledExactlyOnceWith(entry);
        expect(draft.discardForm).not.toHaveBeenCalled();
    });

    it('locks every writer while a previous save needs verification', async () => {
        const { result, draft, saveSupplementDraft, saveSupplementIntakeDraft } = setup({ form: form(), submitted: true });
        await waitFor(() => expect(result.current.ready).toBe(true));
        act(() => { result.current.editor.changeForm('name', 'X'); result.current.editor.changeQuickInput('s1', '3'); });
        await act(async () => { await result.current.editor.save(); await result.current.editor.recordIntake(creatine); });
        expect(draft.writeForm).not.toHaveBeenCalled();
        expect(draft.writeIntake).not.toHaveBeenCalled();
        expect(saveSupplementDraft).not.toHaveBeenCalled();
        expect(saveSupplementIntakeDraft).not.toHaveBeenCalled();
    });

    it('opens, hides and frees the form', async () => {
        const { result, draft } = setup();
        act(() => result.current.editor.openForm());
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Editor integratore non disponibile. Riprova dopo la verifica.');
        expect(result.current.editor.saving).toBe(true);
        expect(result.current.intakeInputDisabled).toBe(true);
        expect(result.current.intakeDisabled('s1')).toBe(true);
        await waitFor(() => expect(result.current.ready).toBe(true));
        expect(result.current.editor.saving).toBe(false);
        expect(result.current.intakeInputDisabled).toBe(false);
        expect(result.current.intakeDisabled('s1')).toBe(false);
        expect(result.current.editor.showForm).toBe(false);
        act(() => result.current.editor.openForm(creatine));
        expect(draft.startForm).toHaveBeenCalledExactlyOnceWith('s1');
        expect(result.current.editor).toMatchObject({ showForm: true, editing: true });
        act(() => result.current.editor.closeForm());
        expect(draft.closePristineForm).toHaveBeenCalledOnce();
        expect(result.current.editor.showForm).toBe(false);
    });

    it('lets the person look at a form being verified, without changing it', async () => {
        const { result, draft } = setup({ form: form(), submitted: true });
        await waitFor(() => expect(result.current.ready).toBe(true));
        act(() => result.current.editor.closeForm());
        expect(result.current.editor.showForm).toBe(false);
        act(() => result.current.editor.openForm({ ...creatine, id: 's2' }));
        expect(result.current.editor.showForm).toBe(false);
        expect(dialog.alert).toHaveBeenCalledOnce();
        act(() => result.current.editor.openForm(creatine));
        expect(result.current.editor.showForm).toBe(true);
        expect(result.current.editor.saving).toBe(true);
        expect(result.current.intakeDisabled('s1')).toBe(true);
        await act(async () => { await result.current.discardForm(); });
        for (const call of [draft.startForm, draft.closePristineForm, draft.discardForm]) expect(call).not.toHaveBeenCalled();
    });

    it('keeps the previous input when the device refuses a change', async () => {
        const { result, draft, saveSupplementIntakeDraft } = setup({ intakes: [intake('3')] });
        await waitFor(() => expect(result.current.ready).toBe(true));
        draft.writeIntake.mockImplementationOnce(() => { throw new Error('Spazio esaurito.'); });
        act(() => result.current.editor.changeQuickInput('s1', '4'));
        expect(result.current.editor.quickInputs.s1).toBe('3');
        expect(dialog.alert).toHaveBeenLastCalledWith('Spazio esaurito.');
        draft.ensureIntake.mockImplementationOnce(() => { throw new Error('Spazio esaurito.'); });
        await act(async () => { await result.current.editor.recordIntake(creatine); });
        expect(saveSupplementIntakeDraft).not.toHaveBeenCalled();
    });

    it('records the usual portion and reports a failed intake', async () => {
        const { result, draft, saveSupplementIntakeDraft } = setup({ intakes: [intake('abc', '2026-11-19')] });
        await waitFor(() => expect(result.current.ready).toBe(true));
        expect(result.current.editor.quickInputs).toEqual({});
        saveSupplementIntakeDraft.mockRejectedValueOnce(new Error('offline'));
        await act(async () => { await result.current.editor.recordIntake(creatine); });
        expect(draft.ensureIntake).toHaveBeenCalledExactlyOnceWith(DATE, 's1');
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith("Errore durante l'aggiunta dell'assunzione.");
        await act(async () => { await result.current.editor.recordIntake({ ...creatine, portion: undefined }); });
        expect(dialog.alert).toHaveBeenLastCalledWith('Inserisci una quantità valida da assumere.');
        expect(saveSupplementIntakeDraft).toHaveBeenCalledOnce();
    });

    it('discards the form it showed, unless the session ends during confirmation', async () => {
        const shown = form();
        const { result, draft, endSession } = setup({ form: shown });
        await waitFor(() => expect(result.current.ready).toBe(true));
        await act(async () => { await result.current.discardForm(); });
        expect(draft.discardForm).toHaveBeenCalledExactlyOnceWith(shown);
        expect(result.current.form).toBeNull();
        act(() => result.current.editor.openForm(creatine));
        dialog.confirm.mockImplementationOnce(async () => { endSession(); return true; });
        await act(async () => { await result.current.discardForm(); });
        expect(draft.discardForm).toHaveBeenCalledOnce();
    });

    it('does nothing after the session ended', async () => {
        const { result, draft, saveSupplementDraft, saveSupplementIntakeDraft, endSession } = setup({ form: form(), intakes: [intake('3')] });
        await waitFor(() => expect(result.current.ready).toBe(true));
        const { editor, discardForm } = result.current;
        endSession();
        act(() => { editor.changeForm('name', 'X'); editor.changeQuickInput('s1', '9'); editor.closeForm(); });
        await act(async () => { await editor.save(); await editor.recordIntake(creatine); await discardForm(); });
        for (const call of [draft.writeForm, draft.writeIntake, draft.closePristineForm, draft.ensureIntake, draft.discardForm,
            saveSupplementDraft, saveSupplementIntakeDraft, dialog.confirm]) expect(call).not.toHaveBeenCalled();
    });

    it('never confuses the amounts of two supplements or two days', async () => {
        const magnesium: Supplement = { id: 's2', name: 'Magnesio', unit: 'mg', portion: 300 };
        const changed = { ...intake('7'), id: 'i-changed', basis: { id: 's2', name: 'Magnesio', unit: 'g' } };
        const { result, draft, saveSupplementIntakeDraft } = setup(
            { intakes: [intake('9', '2026-11-19'), changed, intake('3')] }, [creatine, magnesium]);
        await waitFor(() => expect(result.current.ready).toBe(true));
        expect(result.current.editor.quickInputs).toEqual({ s1: '3' });
        expect([result.current.intakeDisabled('s1'), result.current.intakeDisabled('s2')]).toEqual([false, true]);
        await act(async () => { await result.current.discardIntake('i-changed'); });
        expect(draft.discardIntake).toHaveBeenCalledExactlyOnceWith(changed);
        await act(async () => { await result.current.discardIntake('i-missing'); });
        expect(draft.discardIntake).toHaveBeenCalledOnce();
        expect(saveSupplementIntakeDraft).not.toHaveBeenCalled();
    });

    it('stays silent when the session ends during a save', async () => {
        const saving = setup({ form: form() });
        await waitFor(() => expect(saving.result.current.ready).toBe(true));
        saving.saveSupplementDraft.mockImplementationOnce(async () => { saving.endSession(); throw new Error('closed'); });
        await act(async () => { await saving.result.current.editor.save(); });
        expect(saving.saveSupplementDraft).toHaveBeenCalledOnce();
        const recording = setup();
        await waitFor(() => expect(recording.result.current.ready).toBe(true));
        recording.saveSupplementIntakeDraft.mockImplementationOnce(async () => { recording.endSession(); throw new Error('closed'); });
        await act(async () => { await recording.result.current.editor.recordIntake(creatine); });
        expect(recording.saveSupplementIntakeDraft).toHaveBeenCalledOnce();
        expect(dialog.alert).not.toHaveBeenCalled();
    });
});
