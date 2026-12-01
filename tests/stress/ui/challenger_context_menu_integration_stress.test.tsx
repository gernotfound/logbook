import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { FoodItemRow } from '../../../src/components/Nutrition/archive/FoodItemRow';
import TrainingExercises from '../../../src/components/Training/TrainingExercises';
import { useAppStore } from '../../../src/store/useAppStore';
import { captureSession } from '../../../src/lib/sync/session';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';

describe('Empirical Adversarial Stress Suite: ContextMenu & Integrations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('2. Event Bubbling Isolation Across Integrated Components', () => {
    describe('TrainingExercises Integration', () => {
      beforeEach(async () => {
        await prepareUnlockedTestArchive();
        const initialUserData: any = {
          library: [
            { id: 'lib-1', name: 'Croci ai cavi', muscles: ['chest'], trackingType: 'weight_reps', isDefault: false, setsCount: 3, sets: [] },
            { id: 'lib-2', name: 'Panca piana', muscles: ['chest'], trackingType: 'weight_reps', isDefault: true, setsCount: 3, sets: [] },
          ],
          routines: [],
        };
        useAppStore.setState({
          userData: initialUserData,
          dataOwner: captureSession().owner,
          localPersistenceBlocked: false,
          saveError: null,
        });
      });

      it('moves exercise actions to the dedicated detail surface and keeps catalog items non-deletable', () => {
        render(<TrainingExercises />);

        // The UI must be exercised with a working owner vault, not while its
        // draft-persistence boundary has already entered fail-closed mode.
        expect(useAppStore.getState().localPersistenceBlocked).toBe(false);
        expect(screen.queryByRole('button', { name: 'Opzioni' })).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Apri dettaglio di Croci ai cavi' }));
        expect(screen.getByRole('button', { name: 'Modifica' })).not.toBeNull();
        expect(screen.getByRole('button', { name: 'Duplica' })).not.toBeNull();
        expect(screen.getByRole('button', { name: 'Elimina' })).not.toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Torna all’elenco' }));
        fireEvent.click(screen.getByRole('button', { name: 'Apri dettaglio di Panca piana' }));

        expect(screen.getByRole('button', { name: 'Modifica' })).not.toBeNull();
        expect(screen.getByRole('button', { name: 'Duplica' })).not.toBeNull();
        expect(screen.queryByRole('button', { name: 'Elimina' })).toBeNull();
      });
    });

    describe('FoodItemRow Integration', () => {
      const mockFood = {
        id: 'food-1',
        name: 'Petto di pollo',
        kcal: 110,
        pro: 23,
        carbs: 0,
        fat: 1.2,
      };

      it('isolates ContextMenu in FoodItemRow for Edit and Delete without bubbling to quick add', () => {
        const onEdit = vi.fn();
        const onDelete = vi.fn();
        const onQuickAddToMeal = vi.fn();

        render(
          <FoodItemRow
            food={mockFood}
            isLast={false}
            mealTypes={['Colazione', 'Pranzo', 'Cena']}
            onEdit={onEdit}
            onDelete={onDelete}
            onDuplicate={vi.fn()}
            onQuickAddToMeal={onQuickAddToMeal}
          />
        );

        const trigger = screen.getByRole('button', { name: 'Opzioni' });

        // Edit
        fireEvent.click(trigger);
        const editItem = screen.getByRole('menuitem', { name: /Modifica/i });
        fireEvent.click(editItem);
        expect(onEdit).toHaveBeenCalledWith(mockFood);
        expect(onQuickAddToMeal).not.toHaveBeenCalled();

        // Delete
        fireEvent.click(trigger);
        const deleteItem = screen.getByRole('menuitem', { name: /Elimina/i });
        fireEvent.click(deleteItem);
        expect(onDelete).toHaveBeenCalledWith(mockFood);
        expect(onQuickAddToMeal).not.toHaveBeenCalled();
      });
    });
  });


});
