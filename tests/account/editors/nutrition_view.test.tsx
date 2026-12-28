import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KindeCandidateNutritionMeals } from '../../../src/components/Nutrition/KindeCandidateNutritionMeals';
import { emptyCustomFoodDraft } from '../../../src/lib/nutrition/customFoodDraft';
import { getLocalDateString } from '../../../src/lib/utils/date';
import type { LoggedMealItem, UserData } from '../../../src/types';
import { accountRealm, afterSave, dayOf, deviceDraft, dialogs } from './accountEditorFixture';

const TODAY = getLocalDateString();
const rice: LoggedMealItem = { id: 'm1', name: 'Riso', meal: 'Pranzo', quantity: 100, kcal: 350, carbs: 78, pro: 7, fat: 1 };
const creatine = { id: 's1', name: 'Creatina', unit: 'g' };
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
let dialog: ReturnType<typeof dialogs>;
beforeEach(() => { dialog = dialogs(); });
afterEach(cleanup);

type Tab = Parameters<typeof KindeCandidateNutritionMeals>[0]['tab'];
function setup(tab: Tab, { food = null, portion = null, supplements = {}, submitted = false, foodFailures = 0, data = {} }: {
    food?: unknown; portion?: unknown; supplements?: Record<string, unknown>; submitted?: boolean; foodFailures?: number; data?: Partial<UserData>;
} = {}) {
    const foodDraft = { ...deviceDraft({ active: food, submitted }), start: vi.fn(() => food), discardPristine: () => false };
    const portionDraft = { ...deviceDraft({ active: portion, submitted }), start: vi.fn(), discardPristine: () => false };
    const record = { form: null, intakes: [], submitted, ...supplements };
    const supplementDraft = {
        ...deviceDraft(record),
        discardIntake: vi.fn(() => ({ ...record, intakes: [] })), discardForm: vi.fn(() => ({ ...record, form: null })),
        startForm: vi.fn(() => record), closePristineForm: vi.fn(() => record),
    };
    const open = {
        openCustomFoodDraft: vi.fn(async () => {
            if (foodFailures-- > 0) throw new Error('locked by another tab');
            return foodDraft;
        }),
        openMealPortionDraft: vi.fn(async () => portionDraft),
        openSupplementDraft: vi.fn(async () => supplementDraft),
    };
    const account = accountRealm({ nutrition: {}, customFoods: [], supplements: [creatine], ...data }, open);
    const navigate = { onSelectMeals: vi.fn(), onSelectArchive: vi.fn() };
    const element = (current: Tab, realm = account.realm) => <KindeCandidateNutritionMeals realm={realm} tab={current} diaryId="diary" {...navigate} />;
    const view = render(element(tab));
    return { ...account, ...open, ...navigate, foodDraft, portionDraft, supplementDraft, go: (next: Tab) => view.rerender(element(next)),
        saved: () => view.rerender(element(tab, afterSave(account.realm))) };
}

describe('account nutrition view', () => {
    it('shows no editor until the device drafts were checked', async () => {
        setup('meals');
        expect(screen.getByRole('status').textContent).toBe('Apertura in corso…');
        expect(await screen.findByRole('region', { name: 'Riepilogo alimentazione' })).toBeDefined();
        expect(screen.queryByText('Apertura in corso…')).toBeNull();
    });

    it.each(['meals', 'supplements'] as const)('keeps %s in place after a save, not editable until its drafts are open again', async tab => {
        const { saved } = setup(tab);
        const search = await screen.findByText(tab === 'meals' ? 'Colazione' : 'Creatina');
        saved();
        expect(screen.queryByText('Apertura in corso…')).toBeNull();
        expect(search.isConnected).toBe(true);
        expect(search.closest('[inert]')).not.toBeNull();
        await act(async () => {});
        expect(search.isConnected).toBe(true);
        expect(search.closest('[inert]')).toBeNull();
    });

    it('keeps the diary visible when a draft cannot be opened, and lets the person retry', async () => {
        const { openCustomFoodDraft } = setup('meals', { foodFailures: 1 });
        expect((await screen.findByRole('alert')).textContent).toContain('Non è stato possibile aprire la bozza dell’alimento. È ancora su questo dispositivo.');
        expect(await screen.findByRole('region', { name: 'Riepilogo alimentazione' })).toBeDefined();
        await act(async () => { fireEvent.click(button('Riprova')); });
        expect(screen.queryByRole('alert')).toBeNull();
        expect(openCustomFoodDraft).toHaveBeenCalledTimes(2);
    });

    it('resumes a portion on the day it belongs to', async () => {
        const { portionDraft } = setup('meals', {
            portion: { date: '2026-01-10', basis: rice, values: { quantity: '150', meal: 'Pranzo' } },
            data: { nutrition: { '2026-01-10': dayOf('2026-01-10', { meals: [rice] }) } },
        });
        expect(await screen.findByText('Non ancora salvato online. La bozza è solo su questo dispositivo.')).toBeDefined();
        await act(async () => { fireEvent.click(button('Riprendi bozza porzione')); });
        expect(screen.queryByRole('button', { name: 'Riprendi bozza porzione' })).toBeNull();
        dialog.confirm.mockResolvedValueOnce(false);
        await act(async () => { fireEvent.click(button('Elimina bozza porzione')); });
        expect(portionDraft.discard).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(button('Elimina bozza porzione')); });
        expect(portionDraft.discard).toHaveBeenCalledOnce();
    });

    it('finds a food draft again from the other tab', async () => {
        const { foodDraft } = setup('archive', {
            food: { location: 'meals', basis: null, id: 'f1', values: { ...emptyCustomFoodDraft(), name: 'Pane' } },
        });
        expect(await screen.findByText('Non ancora salvato online. La bozza è solo su questo dispositivo.')).toBeDefined();
        await act(async () => { fireEvent.click(button('Riprendi bozza alimento')); });
        expect(foodDraft.start).toHaveBeenCalledOnce();
        await act(async () => { fireEvent.click(button('Elimina bozza locale')); });
        expect(foodDraft.discard).toHaveBeenCalledOnce();
    });

    it('names each unrecorded amount with its own day and opens that day', async () => {
        const entry = (id: string, date: string, amount: string) => ({ id, date, basis: creatine, amount });
        const { supplementDraft } = setup('supplements', { supplements: { intakes: [entry('a', TODAY, '5'), entry('b', '2026-01-10', '')] } });
        expect(await screen.findByText(`Creatina · ${TODAY}: 5 g — quantità non registrata`)).toBeDefined();
        expect(screen.getByText('Creatina · 2026-01-10: quantità incompleta g — quantità non registrata')).toBeDefined();
        await act(async () => { fireEvent.click(button('Apri giornata')); });
        const discard = screen.getAllByRole('button', { name: 'Elimina bozza quantità' });
        await act(async () => { fireEvent.click(discard[1]!); });
        expect(supplementDraft.discardIntake).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'b' }));
    });

    it('opens the chosen day of the history in the diary', async () => {
        const { onSelectMeals, go } = setup('history', { data: { nutrition: { '2026-01-10': dayOf('2026-01-10', { kcal: 350, meals: [rice] }) } } });
        fireEvent.click(button(/Apri il diario del/));
        expect(onSelectMeals).toHaveBeenCalledOnce();
        go('meals');
        expect((await screen.findAllByText('Riso')).length).toBeGreaterThan(0);
    });

    it('keeps a supplement form that was closed, and offers it again', async () => {
        const form = { basis: null, values: { name: 'Magnesio', unit: 'mg', targetDosage: '', defaultPortion: '' } };
        const { supplementDraft } = setup('supplements', { supplements: { form } });
        expect(await screen.findByText('Non ancora salvato online. La bozza è solo su questo dispositivo.')).toBeDefined();
        expect(screen.queryByRole('button', { name: 'Riprendi bozza integratore' })).toBeNull();
        await act(async () => { fireEvent.click(button('Annulla')); });
        expect(screen.queryByLabelText('Nome integratore')).toBeNull();
        await act(async () => { fireEvent.click(button('Riprendi bozza integratore')); });
        expect(screen.getByLabelText<HTMLInputElement>('Nome integratore').value).toBe('Magnesio');
        await act(async () => { fireEvent.click(button('Elimina bozza integratore')); });
        expect(supplementDraft.discardForm).toHaveBeenCalledOnce();
    });

    it('starts a new food from the archive, and sends an archived food to the diary form', async () => {
        const pasta = { id: 'c1', name: 'Pasta di casa', kcal: 350, carbs: 70, pro: 12, fat: 2, isCustom: true };
        const { foodDraft } = setup('archive', { data: { customFoods: [pasta] } });
        const create = await screen.findByRole('button', { name: 'Crea alimento' });
        await act(async () => { fireEvent.click(create); });
        expect(foodDraft.start).toHaveBeenLastCalledWith('archive', undefined);
        fireEvent.click(button('Opzioni'));
        await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /Modifica/ })); });
        expect(foodDraft.start).toHaveBeenLastCalledWith('meals', 'c1');
    });
});
