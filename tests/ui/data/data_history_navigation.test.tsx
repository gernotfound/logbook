import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';
import DataHistory from '../../../src/components/Data/DataHistory';
import { getLocalDateString } from '../../../src/lib/utils/date';
import { monthLabel } from '../../../src/lib/utils/historyCalendar';

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const month = () => screen.getByRole('region', { name: /^Calendario/ }).getAttribute('aria-label');
const detail = () => screen.queryByRole('button', { name: /Apri dettaglio/i })?.textContent ?? null;

beforeEach(() => {
    render(<DataHistory editingDate={null} measurementsHistory={[
        { date: '2026-01-08', weight: 80 }, { date: '2025-12-20', weight: 82 }, { date: '2025-12-03', weight: 83 },
    ]} />);
});

it('moves by month across the year, choosing the latest recorded day', () => {
    expect(month()).toBe('Calendario Gennaio 2026');
    expect(detail()).toContain('80');
    press('Mese precedente');
    expect(month()).toBe('Calendario Dicembre 2025');
    expect(detail()).toContain('82');
    press('Mese precedente');
    expect(month()).toBe('Calendario Novembre 2025');
    expect(detail()).toBeNull();
    press('Mese successivo');
    press('Mese successivo');
    expect(month()).toBe('Calendario Gennaio 2026');
});

it('jumps to a month chosen by year', () => {
    press('Mese e anno');
    press('Anno precedente');
    press('Dic 2025, contiene dati');
    expect(month()).toBe('Calendario Dicembre 2025');
    expect(detail()).toContain('82');
    expect(screen.queryByRole('region', { name: 'Scegli mese e anno' })).toBeNull();
});

it('goes back to the current day', () => {
    press('Oggi');
    expect(month()).toBe('Calendario ' + monthLabel(getLocalDateString().slice(0, 7)));
    expect(detail()).toBeNull();
});

it('shows the chosen day, moving to its month when it is outside the current one', () => {
    press(/^Giovedì 1 gennaio 2026/);
    expect(month()).toBe('Calendario Gennaio 2026');
    expect(detail()).toBeNull();
    press('Mese precedente');
    press(/^Mercoledì 3 dicembre 2025/);
    expect(detail()).toContain('83');
    press(/^Giovedì 1 gennaio 2026/);
    expect(month()).toBe('Calendario Gennaio 2026');
});
