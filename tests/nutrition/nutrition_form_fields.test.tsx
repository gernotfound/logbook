import { fireEvent, render, screen, within } from '@testing-library/react';
import { type ComponentProps, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import CustomFoodForm from '../../src/components/Nutrition/CustomFoodForm';
import { NutritionPlanningFields } from '../../src/components/Nutrition/NutritionPlanningFields';
import { SupplementCard } from '../../src/components/Nutrition/SupplementCard';
import { emptyCustomFoodDraft } from '../../src/lib/nutrition/customFoodDraft';

const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('custom food form', () => {
    function show(onCancel?: () => void) {
        let current = emptyCustomFoodDraft();
        const setShowCustomModal = vi.fn();
        function Form() {
            const [draft, setDraft] = useState(current);
            current = draft;
            return <CustomFoodForm cfData={draft} setCfData={setDraft} saveCustomFood={vi.fn()} showCustomModal
                setShowCustomModal={setShowCustomModal} onCancel={onCancel} />;
        }
        render(<Form />);
        return { draft: () => current, setShowCustomModal };
    }

    it('stores each value under its own field, asking for the weight of a piece only when needed', () => {
        const { draft } = show();
        fill('Nome alimento *', 'Uovo');
        fill('Marca (opzionale)', 'Coop');
        expect(screen.queryByLabelText(/^Peso 1 pezzo/)).toBeNull();
        fill('Unità di misura', 'pezzo');
        fill('Peso 1 pezzo (g) (obbligatorio)', '60');
        expect(draft()).toEqual({ ...emptyCustomFoodDraft(), name: 'Uovo', brand: 'Coop', unit: 'pezzo', pieceWeight: '60' });
    });

    it('keeps long names and empty, zero and decimal values distinct in the draft', () => {
        const { draft } = show();
        const name = 'Alimento sintetico con un nome molto lungo '.repeat(5);
        fill('Nome alimento *', name);
        fill('Kcal', '0');
        expect(draft().kcal).toBe('0');
        fill('Pro (g)', '1.5');
        expect(draft().name).toBe(name);
        expect(draft().kcal).toBe(6);
        expect(draft().pro).toBe('1.5');
        expect(draft().carbs).toBe('');
        fill('Pro (g)', '');
        expect(draft().pro).toBe('');
    });

    it('closes when cancelled, through the owner of the draft if there is one', () => {
        const plain = show();
        fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
        expect(plain.setShowCustomModal).toHaveBeenCalledExactlyOnceWith(false);
        const onCancel = vi.fn();
        const owned = show(onCancel);
        fireEvent.click(screen.getAllByRole('button', { name: 'Annulla' })[1]);
        expect(onCancel).toHaveBeenCalledOnce();
        expect(owned.setShowCustomModal).not.toHaveBeenCalled();
    });
});

it('planning stores each target and each training-day change under its own field', () => {
    const average = vi.fn();
    const boost = vi.fn();
    render(<NutritionPlanningFields {...{
        planning: {}, avgMacrosCalc: { proGrams: 160, carbsGrams: 300, fatGrams: 80, totalKcal: 2560 },
        handleUpdateAvgMacros: average, handleUpdateOnBoost: boost,
    } as unknown as ComponentProps<typeof NutritionPlanningFields>} />);
    fill('Pro (g/kg)', '2');
    fill('Carbo (g/kg)', '4');
    fill('Grassi (g/kg)', '1');
    fill('Variazione pro (%)', '0');
    fill('Variazione carbo (%)', '20');
    fill('Variazione grassi (%)', '-10');
    expect(average.mock.calls).toEqual([['proPerKg', '2'], ['carbsPerKg', '4'], ['fatPerKg', '1']]);
    expect(boost.mock.calls).toEqual([['proPercent', '0'], ['carbsPercent', '20'], ['fatPercent', '-10']]);
    expect(screen.getByText('rapporto car/gra:').textContent).toBe('rapporto car/gra: 3.75');
});

describe('supplement of the day', () => {
    const at = (time: string) => new Date('2026-11-20T' + time).getTime();
    function show(props: Partial<ComponentProps<typeof SupplementCard>> = {}) {
        const actions = { onQuickInputChange: vi.fn(), onAddIntake: vi.fn(), onRemoveIntake: vi.fn(), onEdit: vi.fn(), onDuplicate: vi.fn(), onDelete: vi.fn() };
        render(<SupplementCard supplement={{ id: 's', name: 'Creatina', unit: 'g', target: 5, portion: 3 }} quickInput={undefined}
            intakes={[{ id: 'a', suppId: 's', amount: 3, time: at('08:05') }, { id: 'b', suppId: 's', amount: 1.5, time: at('20:30') }] as never}
            {...actions} {...props} />);
        return { ...actions, card: within(screen.getByRole('article', { name: 'Creatina' })) };
    }

    it('adds up the intakes against the target, and removes the chosen one', () => {
        const { card, onRemoveIntake } = show();
        expect(card.getByText(/^Assunto:/).textContent).toBe('Assunto: 4.5 g / 5 g');
        fireEvent.click(card.getByRole('button', { name: 'Rimuovi assunzione di 1.5 g delle 20:30' }));
        expect(onRemoveIntake).toHaveBeenCalledExactlyOnceWith('b');
    });

    it('proposes the usual portion and records the typed one', () => {
        const { card, onQuickInputChange, onAddIntake } = show({ intakes: [] });
        const amount = card.getByLabelText<HTMLInputElement>('Quantità assunzione Creatina');
        expect(amount.value).toBe('3');
        expect(card.queryByText('Storico odierno:')).toBeNull();
        fireEvent.change(amount, { target: { value: '4' } });
        expect(onQuickInputChange).toHaveBeenCalledExactlyOnceWith('4');
        fireEvent.click(card.getByRole('button', { name: '+ Aggiungi' }));
        expect(onAddIntake).toHaveBeenCalledOnce();
    });

    it('shows no target when none is set, and an emptied amount stays empty', () => {
        const { card } = show({ supplement: { id: 's', name: 'Creatina', unit: 'g', portion: 3 } as never, quickInput: '' });
        expect(card.getByText(/^Assunto:/).textContent).toBe('Assunto: 4.5 g');
        expect(card.getByLabelText<HTMLInputElement>('Quantità assunzione Creatina').value).toBe('');
    });
});
