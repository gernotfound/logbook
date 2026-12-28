import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useNutritionFoodArchive } from '../../src/hooks/useNutritionFoodArchive';
import { useNutritionSupplementEditor } from '../../src/hooks/useNutritionSupplementEditor';
import { createSupplementActions } from '../../src/lib/nutrition/supplementActions';
import type { DomainOperation } from '../../src/lib/sync/domainOperations';
import { useDialogStore } from '../../src/store/useDialogStore';
import type { Food, Supplement, SupplementIntake } from '../../src/types';

const { showAlert, showConfirm } = vi.mocked(useDialogStore.getState());
const dispatch = vi.fn<(operation: DomainOperation) => Promise<void>>();
let current: boolean;
const capture = () => ({ owner: 'guest', isCurrent: () => current });
const refused = async () => { throw new Error('Memoria piena'); };
const ended = async () => { current = false; throw new Error('Sessione cambiata'); };

beforeEach(() => {
    current = true;
    dispatch.mockReset().mockResolvedValue();
    showAlert.mockReset().mockResolvedValue(undefined as never);
    showConfirm.mockReset().mockResolvedValue(true);
});

describe('food archive', () => {
    const rice: Food = { id: 'rice', name: 'Riso', kcal: 350, carbs: 78, pro: 7, fat: 1, baseQty: 100, unit: 'g', isCustom: true };
    const mount = (foods: Food[] | undefined = [rice]) => renderHook(() => useNutritionFoodArchive({ foods, capture, dispatch })).result;

    it('asks before editing another food replaces the one being written, not after the form is closed', async () => {
        const onEditFood = vi.fn();
        const archive = renderHook(() => useNutritionFoodArchive({ foods: [rice], capture, dispatch, onEditFood })).result;
        act(() => archive.current.openCreateModal());
        act(() => archive.current.setCfData(data => ({ ...data, name: 'Pane' })));
        showConfirm.mockResolvedValueOnce(false);
        await act(() => archive.current.openEditModal(rice));
        showConfirm.mockImplementationOnce(async () => { current = false; return true; });
        await act(() => archive.current.openEditModal(rice));
        expect(onEditFood).not.toHaveBeenCalled();
        expect(archive.current).toMatchObject({ showModal: true, cfData: { name: 'Pane' } });
        current = true;
        await act(async () => { await archive.current.cancelModal(); });
        await act(() => archive.current.openEditModal(rice));
        expect(onEditFood).toHaveBeenCalledExactlyOnceWith(rice);
        expect(showConfirm).toHaveBeenCalledTimes(3);
    });

    it('creates a food, then an edit keeps its id', async () => {
        const archive = mount();
        act(() => archive.current.openCreateModal());
        expect(archive.current).toMatchObject({ showModal: true, editingFoodId: null });
        await act(() => archive.current.handleSaveFood());
        expect(showAlert).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^Attenzione: errori nei dati dell'alimento:\n./));
        expect(dispatch).not.toHaveBeenCalled();

        act(() => archive.current.setCfData({ name: 'Pane', unit: 'g', kcal: '265', carbs: '49', pro: '9', fat: '3' }));
        await act(() => archive.current.handleSaveFood());
        expect(dispatch.mock.lastCall![0]).toMatchObject({ type: 'food.upsert', food: { id: expect.any(String), name: 'Pane', kcal: 265 } });
        expect(archive.current.showModal).toBe(false);

        await act(() => archive.current.openEditModal(rice));
        expect(archive.current.cfData).toMatchObject({ name: 'Riso', kcal: '350' });
        act(() => archive.current.setCfData(data => ({ ...data, name: 'Riso basmati' })));
        await act(() => archive.current.handleSaveFood());
        expect(dispatch.mock.lastCall![0]).toMatchObject({ type: 'food.edit', food: { id: 'rice', name: 'Riso basmati', kcal: 350 } });
    });

    it('duplicates under a free name and adds to a meal of today', async () => {
        const archive = mount([rice, { ...rice, id: 'copy', name: 'Riso - 1' }]);
        await act(() => archive.current.handleDuplicateFood(rice));
        const [duplicate] = dispatch.mock.lastCall!;
        expect(duplicate).toMatchObject({ type: 'food.upsert', food: { name: 'Riso - 2', kcal: 350 } });
        expect(['rice', 'copy']).not.toContain((duplicate as { food: Food }).food.id);
        await act(() => archive.current.handleQuickAddToMeal(rice, 'Pranzo'));
        expect(dispatch.mock.lastCall![0]).toMatchObject({ type: 'nutrition-meal.upsert', meal: { foodId: 'rice', meal: 'Pranzo', quantity: 100, kcal: 350 } });
    });

    it('deletes only after a yes', async () => {
        const archive = mount();
        showConfirm.mockResolvedValueOnce(false);
        await act(() => archive.current.handleDeleteFood(rice));
        expect(dispatch).not.toHaveBeenCalled();
        await act(() => archive.current.handleDeleteFood(rice));
        expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: 'food.delete', id: 'rice' });
        showConfirm.mockImplementationOnce(async () => { current = false; return true; });
        await act(() => archive.current.handleDeleteFood(rice));
        expect(dispatch).toHaveBeenCalledOnce();
    });

    it.each([NaN, '  ', null])('a food whose id is %j is neither opened nor deleted', async id => {
        const damaged = { ...rice, id } as unknown as Food;
        const archive = mount(undefined);
        await act(() => archive.current.openEditModal(damaged));
        await act(() => archive.current.handleDeleteFood(damaged));
        expect(archive.current.showModal).toBe(false);
        expect(showAlert).toHaveBeenCalledTimes(2);
        expect(dispatch).not.toHaveBeenCalled();
    });

    const actions = [
        ["Il salvataggio dell’alimento non è confermato. Controlla il dato prima di riprovare.", 'handleSaveFood'], ['Non è certo che l’alimento sia stato duplicato. Controlla prima di riprovare.', 'handleDuplicateFood'],
        ["L’eliminazione dell’alimento non è confermata. Controlla prima di riprovare.", 'handleDeleteFood'], ["Il salvataggio dell’alimento non è confermato. Controlla il dato prima di riprovare.", 'handleQuickAddToMeal'],
    ] as const;
    it.each(actions)('"%s" is shown to the person who acted, not to the next one', async (message, action) => {
        const archive = mount();
        await act(() => archive.current.openEditModal(rice));
        const perform = () => act(() => archive.current[action](rice, 'Cena'));
        dispatch.mockImplementationOnce(refused);
        await perform();
        expect(showAlert).toHaveBeenCalledExactlyOnceWith(message);
        expect(archive.current.showModal).toBe(true);
        dispatch.mockImplementationOnce(ended);
        await perform();
        expect(dispatch).toHaveBeenCalledTimes(2);
        await perform();
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(showAlert).toHaveBeenCalledOnce();
    });
});

describe('supplements', () => {
    const creatine: Supplement = { id: 'cr', name: 'Creatina', unit: 'g', portion: 5 };
    const zinc: Supplement = { id: 'zn', name: 'Zinco', unit: 'mg' };
    const mount = (intakes: SupplementIntake[] = []) => renderHook(() => useNutritionSupplementEditor({
        library: [zinc, creatine], intakes, capture, actions: createSupplementActions('2026-08-20', { capture, dispatch, showAlert, showConfirm }),
    })).result;

    it('lists them by name with their intakes of the day', () => {
        const intake = (id: string, supplementId: string): SupplementIntake => ({ id, supplementId, amount: 1, time: 1 });
        const editor = mount([intake('1', 'cr'), intake('2', 'zn'), intake('3', 'cr')]);
        expect(editor.current.sortedSupplements.map(item => item.id)).toEqual(['cr', 'zn']);
        expect(editor.current.intakesBySupplement.get('cr')?.map(item => item.id)).toEqual(['1', '3']);
    });

    it('creates, edits, duplicates and deletes', async () => {
        const editor = mount();
        await act(() => editor.current.openForm());
        await act(() => editor.current.save());
        expect(showAlert).toHaveBeenLastCalledWith("Inserisci il nome e l'unità dell'integratore.");
        act(() => { editor.current.changeForm('name', ' Omega 3 '); editor.current.changeForm('target', '-1'); });
        await act(() => editor.current.save());
        expect(showAlert).toHaveBeenLastCalledWith('Le dosi devono essere numeri positivi validi.');
        act(() => editor.current.changeForm('target', '2,5'));
        await act(async () => { await Promise.all([editor.current.save(), editor.current.save()]); });
        expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: 'supplement.upsert', supplement: { id: expect.any(String), name: 'Omega 3', unit: 'g', target: 2.5 } });
        expect(editor.current).toMatchObject({ showForm: false, saving: false, form: { name: '', unit: 'g' } });

        await act(() => editor.current.openForm(creatine));
        expect(editor.current).toMatchObject({ editing: true, form: { name: 'Creatina', portion: '5' } });
        await act(() => editor.current.save());
        expect(dispatch).toHaveBeenLastCalledWith({ type: 'supplement.edit', supplement: creatine });
        await act(() => editor.current.duplicate(creatine));
        expect(dispatch.mock.lastCall![0]).toMatchObject({ type: 'supplement.upsert', supplement: { name: 'Creatina - 1', portion: 5 } });
        expect((dispatch.mock.lastCall![0] as { supplement: Supplement }).supplement.id).not.toBe('cr');

        const calls = dispatch.mock.calls.length;
        showConfirm.mockResolvedValueOnce(false);
        await act(() => editor.current.removeSupplement('cr'));
        expect(dispatch).toHaveBeenCalledTimes(calls);
        await act(() => editor.current.removeSupplement('cr'));
        expect(dispatch).toHaveBeenLastCalledWith({ type: 'supplement.delete', id: 'cr' });
    });

    it('records one intake at a time, with the usual portion or the typed amount', async () => {
        const editor = mount();
        await act(async () => { await Promise.all([editor.current.recordIntake(creatine), editor.current.recordIntake(creatine)]); });
        expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: 'supplement-intake.add', date: '2026-08-20', intake: { id: expect.any(String), supplementId: 'cr', amount: 5, time: expect.any(Number) } });
        await act(() => editor.current.recordIntake(zinc));
        expect(showAlert).toHaveBeenCalledExactlyOnceWith('Inserisci una quantità valida da assumere.');
        act(() => editor.current.changeQuickInput('zn', '7,5'));
        await act(() => editor.current.recordIntake(zinc));
        expect(dispatch.mock.lastCall![0]).toMatchObject({ intake: { supplementId: 'zn', amount: 7.5 } });
        expect(editor.current.quickInputs).toEqual({});
    });

    it('removes an intake only after confirmation, and only for the person who asked', async () => {
        const editor = mount();
        showConfirm.mockClear();
        showConfirm.mockResolvedValueOnce(false);
        await act(() => editor.current.removeIntake('i', '5 g'));
        expect(showConfirm).toHaveBeenCalledExactlyOnceWith('Rimuovere l’assunzione di 5 g?');
        expect(dispatch).not.toHaveBeenCalled();
        showConfirm.mockImplementationOnce(async () => { current = false; return true; });
        await act(() => editor.current.removeIntake('i', '5 g'));
        expect(dispatch).not.toHaveBeenCalled();
        current = true;
        await act(() => editor.current.removeIntake('i', '5 g'));
        expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: 'supplement-intake.delete', date: '2026-08-20', intakeId: 'i' });
    });

    it('leaves the form without asking only when nothing was typed', async () => {
        const editor = mount();
        showConfirm.mockClear();
        await act(() => editor.current.openForm(creatine));
        await act(() => editor.current.cancelForm());
        expect(showConfirm).not.toHaveBeenCalled();
        await act(() => editor.current.openForm(creatine));
        act(() => editor.current.changeForm('portion', '6'));
        showConfirm.mockResolvedValueOnce(false);
        await act(() => editor.current.cancelForm());
        expect(editor.current).toMatchObject({ showForm: true, form: { portion: '6' } });
        showConfirm.mockResolvedValueOnce(false);
        await act(() => editor.current.openForm(zinc));
        expect(editor.current.form).toMatchObject({ name: 'Creatina', portion: '6' });
        await act(() => editor.current.openForm(zinc));
        expect(editor.current.form).toMatchObject({ name: 'Zinco' });
        expect(showConfirm).toHaveBeenCalledTimes(3);
        await act(() => editor.current.cancelForm());
        expect(editor.current.showForm).toBe(false);
        expect(showConfirm).toHaveBeenCalledTimes(3);
    });

    it('an amount typed while the previous one is being saved stays', async () => {
        const editor = mount();
        act(() => editor.current.changeQuickInput('zn', '10'));
        dispatch.mockImplementationOnce(async () => { act(() => editor.current.changeQuickInput('zn', '20')); });
        await act(() => editor.current.recordIntake(zinc));
        expect(editor.current.quickInputs).toEqual({ zn: '20' });
    });

    const actions = [
        ["Il salvataggio dell’integratore non è confermato. Controlla il dato prima di riprovare.", (editor: ReturnType<typeof mount>) => editor.current.save()],
        ['Non è certo che l’integratore sia stato duplicato. Controlla prima di riprovare.', (editor: ReturnType<typeof mount>) => editor.current.duplicate(creatine)],
        ["L’eliminazione dell’integratore non è confermata. Controlla prima di riprovare.", (editor: ReturnType<typeof mount>) => editor.current.removeSupplement('cr')],
        ["Il salvataggio dell’assunzione non è confermato. Controlla il dato prima di riprovare.", (editor: ReturnType<typeof mount>) => editor.current.recordIntake(creatine)],
        ["L’eliminazione dell’assunzione non è confermata. Controlla prima di riprovare.", (editor: ReturnType<typeof mount>) => editor.current.removeIntake('i', '5 g')],
    ] as const;
    it.each(actions)('"%s" is shown to the person who acted, not to the next one', async (message, action) => {
        const editor = mount();
        await act(() => editor.current.openForm(creatine));
        dispatch.mockImplementationOnce(refused);
        await act(() => action(editor));
        expect(showAlert).toHaveBeenCalledExactlyOnceWith(message);
        expect(editor.current).toMatchObject({ showForm: true, saving: false });
        dispatch.mockImplementationOnce(ended);
        await act(() => action(editor));
        await act(() => action(editor));
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(showAlert).toHaveBeenCalledOnce();
    });
});
