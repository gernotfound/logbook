import React, { useState } from 'react';
import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import DataView from '../../../src/components/Data/DataView';
import NutritionView from '../../../src/components/Nutrition/NutritionView';
import { emptyUserData, renderWithAuthenticatedTestOwner } from '../../setup';
import type { DataSubTab, NutritionSubTab } from '../../../src/types';

describe('secondary tab loading', () => {
    it('loads activity and history through tab navigation without manually importing the view', async () => {
        function Harness() {
            const [tab, setTab] = useState<DataSubTab>('measurements');
            return <DataView subTab={tab} setSubTab={setTab} />;
        }
        renderWithAuthenticatedTestOwner(<Harness />, { userData: emptyUserData });

        screen.getByRole('tabpanel', { name: 'Misurazioni' });
        expect(document.getElementById('data-panel-activity')).toBeNull();
        expect(document.getElementById('data-panel-history')).toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: 'Attività' }));
        await screen.findByRole('heading', { name: 'Attività — questa settimana' }, { timeout: 5000 });
        expect(document.getElementById('data-panel-measurements')).toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: 'Storico' }));
        await screen.findByRole('heading', { name: 'Storico Dati' });
        expect(document.getElementById('data-panel-activity')).toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: 'Misurazioni' }));
        screen.getByRole('tabpanel', { name: 'Misurazioni' });
    });

    it('loads nutrition planning, supplements and archive only when selected', async () => {
        function Harness() {
            const [tab, setTab] = useState<NutritionSubTab>('meals');
            return <NutritionView subTab={tab} setSubTab={setTab} />;
        }
        renderWithAuthenticatedTestOwner(<Harness />, { userData: emptyUserData });

        screen.getByRole('tabpanel', { name: 'Pasti' });
        expect(document.getElementById('nutrition-panel-planning')).toBeNull();
        expect(document.getElementById('nutrition-panel-supplements')).toBeNull();
        expect(document.getElementById('nutrition-panel-archive')).toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: 'Pianificazione' }));
        await screen.findByRole('heading', { name: /Pianificazione macro/i });
        expect(document.getElementById('nutrition-panel-meals')).toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: 'Integratori' }));
        await screen.findByRole('button', { name: /Nuovo integratore/i });
        expect(document.getElementById('nutrition-panel-planning')).toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: 'Alimenti' }));
        await screen.findByRole('heading', { name: /Alimenti/i });
        expect(document.getElementById('nutrition-panel-supplements')).toBeNull();
        fireEvent.click(screen.getByRole('tab', { name: 'Pasti' }));
        screen.getByRole('tabpanel', { name: 'Pasti' });
    });
});
