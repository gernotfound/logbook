import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CycleEditor } from '../../../src/components/Training/planning/CycleEditor';
import { calculateCycleSchedule, calculateCycleTimeline } from '../../../src/lib/calc/planning';
import { useDialogStore } from '../../../src/store/useDialogStore';
import type { TrainingCycle, WorkoutRoutine } from '../../../src/types';

const routines: WorkoutRoutine[] = [
    { id: 'push', name: 'Spinta', exercises: [{ exId: 'bench', setsCount: 4 }] },
    { id: 'pull', name: 'Trazione', exercises: [{ exId: 'row', setsCount: 4 }] },
    { id: 'legs', name: 'Gambe', exercises: [{ exId: 'squat', setsCount: 4 }] },
];

function openEditor(fields: Partial<TrainingCycle> | null = {}, onSave = vi.fn<(saved: TrainingCycle) => void | Promise<void>>()) {
    const initialCycle: TrainingCycle | null = fields && {
        id: 'cycle', name: 'Ciclo', durationWeeks: 4, startDate: '2026-09-01',
        routines: [{ routineId: 'push', frequencyPerWeek: 1 }], ...fields,
    };
    const { container } = render(<CycleEditor initialCycle={initialCycle} routines={routines} onSave={onSave} onCancel={vi.fn()} />);
    const input = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
    const [startCalendar, endCalendar] = container.querySelectorAll<HTMLInputElement>('input[type="date"]');
    return {
        onSave, startCalendar, endCalendar,
        start: input('Data di inizio'), end: input('Data di fine'), weeks: input('Durata (settimane)'),
        // Submits even values that the browser's own number limits would stop.
        submit: () => act(async () => { fireEvent.submit(container.querySelector('#cycle-editor-form')!); }),
    };
}
const type = (field: HTMLInputElement, value: string) => fireEvent.change(field, { target: { value } });
const typeDate = (field: HTMLInputElement, value: string) => { type(field, value); fireEvent.blur(field); };

afterEach(() => vi.restoreAllMocks());

describe('cycle editor dates', () => {
    it('keeps length and end date aligned while either changes', () => {
        const { start, end, weeks } = openEditor();
        expect([start.value, end.value, weeks.value]).toEqual(['01/09/2026', '28/09/2026', '4']);
        type(weeks, '6');
        expect(end.value).toBe('12/10/2026');
        type(end, '26/10/2026');
        expect(weeks.value).toBe('8');
        type(weeks, '12');
        expect(end.value).toBe('23/11/2026');
        type(end, '07/09/2026');
        expect(weeks.value).toBe('1');
        expect(start.value).toBe('01/09/2026');
    });

    it('moves the end date with the start and keeps the length', () => {
        const { start, end, weeks } = openEditor({ durationWeeks: 6 });
        type(start, '01/10/2026');
        expect([end.value, weeks.value]).toEqual(['11/11/2026', '6']);
    });

    it('updates only the date picked from each calendar', () => {
        const { start, end, weeks, startCalendar, endCalendar } = openEditor();
        type(endCalendar, '2026-10-26');
        expect([start.value, end.value, weeks.value]).toEqual(['01/09/2026', '26/10/2026', '8']);
        type(startCalendar, '2026-10-01');
        expect([start.value, end.value, weeks.value]).toEqual(['01/10/2026', '25/11/2026', '8']);
        // Clearing the native calendar is not a date.
        type(startCalendar, '');
        type(endCalendar, '');
        expect([start.value, end.value]).toEqual(['01/10/2026', '25/11/2026']);
    });

    it('accepts single-digit days and saves canonical dates', async () => {
        const { start, end, weeks, submit, onSave } = openEditor();
        type(start, '1/10/2026');
        expect(start.value).toBe('1/10/2026');
        fireEvent.blur(start);
        expect(start.value).toBe('01/10/2026');
        typeDate(end, '9/12/2026');
        expect([end.value, weeks.value]).toEqual(['09/12/2026', '10']);
        await submit();
        expect(onSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            id: 'cycle', name: 'Ciclo', startDate: '2026-10-01', endDate: '2026-12-09', durationWeeks: 10,
        }));
    });

    it.each(['32/09/2026', '31/02/2026', 'testo', ''])('restores the last valid dates after typing %j', value => {
        const { start, end, weeks } = openEditor();
        typeDate(start, value);
        typeDate(end, value);
        expect([start.value, end.value, weeks.value]).toEqual(['01/09/2026', '28/09/2026', '4']);
    });

    it('leaves the end date alone while the length is being retyped', () => {
        const { end, weeks } = openEditor();
        for (const partial of ['', '0']) {
            type(weeks, partial);
            expect([weeks.value, end.value]).toEqual([partial, '28/09/2026']);
        }
    });

    it('refuses to save an end before the start', async () => {
        const alert = vi.spyOn(useDialogStore.getState(), 'showAlert').mockResolvedValue(undefined);
        const { end, weeks, submit, onSave } = openEditor();
        typeDate(end, '31/08/2026');
        expect(weeks.value).toBe('1');
        await submit();
        expect(onSave).not.toHaveBeenCalled();
        expect(alert).toHaveBeenCalledWith(expect.stringContaining('fine non precedente'));
    });

    it.each([
        ['0', 1, '2026-09-07'], ['-2', 1, '2026-09-07'], ['', 4, '2026-09-28'],
    ])('saves a length and end date that agree after entering %j weeks', async (entered, expectedWeeks, expectedEnd) => {
        const { weeks, submit, onSave } = openEditor({ durationWeeks: 6, endDate: '2026-10-12' });
        type(weeks, entered);
        await submit();
        const saved = onSave.mock.calls[0][0];
        expect(saved).toMatchObject({ durationWeeks: expectedWeeks, endDate: expectedEnd });
        expect(calculateCycleTimeline(saved, '2026-09-01')).toMatchObject({ totalWeeks: expectedWeeks, endDate: expectedEnd });
    });

    it('counts a partial final week in editor, timeline and schedule', async () => {
        const { end, weeks, submit, onSave } = openEditor({ sessionsPerWeek: 1 });
        typeDate(end, '10/09/2026');
        expect(weeks.value).toBe('2');
        await submit();
        const saved = onSave.mock.calls[0][0];
        expect(saved).toMatchObject({ endDate: '2026-09-10', durationWeeks: 2 });
        expect(calculateCycleTimeline(saved, '2026-09-01').totalWeeks).toBe(2);
        expect(calculateCycleSchedule(saved, routines).totalSessions).toBe(2);
    });
});

describe('cycle editor saving', () => {
    it('saves once while a save is pending and allows a retry afterwards', async () => {
        let settle!: () => void;
        const onSave = vi.fn<(saved: TrainingCycle) => Promise<void>>()
            .mockReturnValueOnce(new Promise<void>(resolve => { settle = resolve; })).mockResolvedValue(undefined);
        const { submit } = openEditor({}, onSave);
        await submit();
        await submit();
        expect(onSave).toHaveBeenCalledTimes(1);
        await act(async () => { settle(); });
        await submit();
        expect(onSave).toHaveBeenCalledTimes(2);
    });

    it('asks for a name and at least one routine', async () => {
        const alert = vi.spyOn(useDialogStore.getState(), 'showAlert').mockResolvedValue(undefined);
        const { submit, onSave } = openEditor(null);
        type(screen.getByLabelText<HTMLInputElement>(/^Nome/), '   ');
        await submit();
        expect(alert).toHaveBeenLastCalledWith(expect.stringContaining('nome'));
        type(screen.getByLabelText<HTMLInputElement>(/^Nome/), 'Ciclo');
        await submit();
        expect(alert).toHaveBeenLastCalledWith(expect.stringContaining('almeno una scheda'));
        expect(onSave).not.toHaveBeenCalled();
    });

    it('saves the routines in the order chosen on screen', async () => {
        const { submit, onSave } = openEditor({ routines: [] });
        const select = screen.getByRole('combobox', { name: 'Aggiungi scheda alla sequenza' });
        for (const id of ['push', 'pull', 'legs']) fireEvent.change(select, { target: { value: id } });
        fireEvent.click(screen.getAllByTitle('Sposta giù nella sequenza')[0]);
        await submit();
        expect(onSave.mock.calls[0][0].routines.map(item => item.routineId)).toEqual(['pull', 'push', 'legs']);
        await act(async () => { fireEvent.click(screen.getAllByTitle('Rimuovi scheda dalla sequenza')[1]); });
        await submit();
        expect(onSave.mock.calls[1][0].routines.map(item => item.routineId)).toEqual(['pull', 'legs']);
    });
});
