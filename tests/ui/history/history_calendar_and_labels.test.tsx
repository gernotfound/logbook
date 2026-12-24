import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { HistoryMonthCalendar } from '../../../src/components/UI/HistoryCalendar';
import NutritionHistory from '../../../src/components/Nutrition/NutritionHistory';
import { workoutDateKey } from '../../../src/components/Training/history/historyWorkoutPresentation';

afterEach(cleanup);

describe('history presentation domain boundary', () => {
    it('renders the year boundary using the local calendar and preserves selected-day identity', () => {
        const onSelectDate = vi.fn();
        const onChangeMonth = vi.fn();
        const onSelectToday = vi.fn();
        render(<HistoryMonthCalendar
            month="2026-12"
            selectedDate="2026-12-31"
            today="2026-12-31"
            entriesByDate={new Map<string, readonly unknown[]>([
                ['2026-12-31', [{ id: 'a' }, { id: 'b' }]],
                ['2027-01-01', [{ id: 'c' }]],
            ])}
            populatedClass="has-data"
            itemSingular="rilevazione"
            itemPlural="rilevazioni"
            onChangeMonth={onChangeMonth}
            onSelectToday={onSelectToday}
            onSelectDate={onSelectDate}
        />);
        const december = screen.getByRole('button', { name: /31 dicembre 2026, 2 rilevazioni/i });
        expect(december.getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(december);
        expect(onSelectDate).toHaveBeenLastCalledWith('2026-12-31', true);

        fireEvent.click(screen.getByRole('button', { name: /1 gennaio 2027, 1 rilevazione/i }));
        expect(onSelectDate).toHaveBeenLastCalledWith('2027-01-01', false);
        fireEvent.click(screen.getByRole('button', { name: 'Mese successivo' }));
        expect(onChangeMonth).toHaveBeenCalledExactlyOnceWith(1);
        fireEvent.click(screen.getByRole('button', { name: 'Oggi' }));
        expect(onSelectToday).toHaveBeenCalledTimes(1);
    });

    it.each(['has-data', 'has-workout'])('marks single and multiple entries with %s', populatedClass => {
        render(<HistoryMonthCalendar
            month="2026-12" selectedDate="2026-12-20" today="2026-12-20"
            entriesByDate={new Map<string, readonly unknown[]>([
                ['2026-12-18', [{ id: 'one' }]],
                ['2026-12-19', [{ id: 'one' }, { id: 'two' }]],
            ])}
            populatedClass={populatedClass} itemSingular="voce" itemPlural="voci"
            onChangeMonth={vi.fn()} onSelectToday={vi.fn()} onSelectDate={vi.fn()}
        />);
        const single = screen.getByRole('button', { name: /18 dicembre 2026, 1 voce/i });
        const multiple = screen.getByRole('button', { name: /19 dicembre 2026, 2 voci/i });
        expect(single.classList.contains(populatedClass)).toBe(true);
        expect(single.classList.contains('has-multiple')).toBe(false);
        expect(multiple.classList.contains(populatedClass)).toBe(true);
        expect(multiple.classList.contains('has-multiple')).toBe(true);
        expect(multiple.querySelector('.history-day-count')?.textContent).toBe('2');
    });

    it('keeps Italian date labels and keyboard selection in the meal history', () => {
        const onDayClick = vi.fn();
        render(<NutritionHistory
            nutritionHistory={[{ date: '2026-12-31', kcal: 200, pro: 15, carbs: 20, fat: 5 }]}
            onDayClick={onDayClick}
        />);
        const card = screen.getByRole('button', { name: 'Apri il diario del 31/12/2026' });
        expect(card.textContent).toContain('31/12/2026');
        fireEvent.keyDown(card, { key: 'Enter' });
        expect(onDayClick).toHaveBeenCalledExactlyOnceWith('2026-12-31');
    });

    it('uses the explicit calendar day before timestamps and refuses invalid or retired dates', () => {
        const startedAt = new Date(2027, 0, 1, 0, 15, 0).getTime();
        const workout = { id: 'w1', exercises: [], globalStartTime: startedAt };
        expect(workoutDateKey({ ...workout, date: '2026-12-31' })).toBe('2026-12-31');
        expect(workoutDateKey({ ...workout, date: '31/12/2026' })).toBe('2027-01-01');
        expect(workoutDateKey({ ...workout, date: 'invalid' })).toBe('2027-01-01');
        expect(workoutDateKey({ id: 'w2', exercises: [], date: 'invalid', globalStartTime: Number.NaN })).toBeNull();
    });
});
