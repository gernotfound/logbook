import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WorkoutReportView } from '../../../src/components/Training/report/WorkoutReportView';
import { WorkoutReportContent } from '../../../src/components/Training/report/WorkoutReportContent';
import { computeWorkoutReport } from '../../../src/lib/calc/workoutReport';
import type { WorkoutReport } from '../../../src/lib/calc/workoutReport';
import type { WorkoutSession } from '../../../src/types';

const workout: WorkoutSession = {
    id: 'report-content',
    exercises: [],
    readiness: { capturedAt: 1000, energy: 4 },
    moodRating: 3,
    waterLiters: 1.5,
};

const baseReport: WorkoutReport = {
    workoutName: 'Sessione',
    date: '2026-11-20',
    durationSeconds: 120,
    isFirstSession: false,
    totalVolume: 12,
    totalVolumeIsComplete: true,
    exerciseComparisons: [],
    newPRs: [],
};

describe('workout report presentation', () => {
    it('keeps before, progression and after sections accessible with canonical weight formatting', () => {
        const { rerender } = render(<WorkoutReportContent workout={workout} report={baseReport} titleId="report" />);

        const before = screen.getByRole('region', { name: 'Prima della sessione' });
        expect(within(before).getByText('4/5')).toBeTruthy();
        expect(screen.getByRole('region', { name: 'I tuoi progressi' })).toBeTruthy();
        expect(screen.getByText('12 kg')).toBeTruthy();
        const after = screen.getByRole('region', { name: 'Dopo la sessione' });
        expect(within(after).getByText('3/5')).toBeTruthy();
        expect(within(after).getByText('1.5 L')).toBeTruthy();

        rerender(<WorkoutReportContent workout={workout} report={{ ...baseReport, totalVolume: 1000 }} titleId="report" />);
        expect(screen.getByText('1,00 t')).toBeTruthy();
    });

    it('does not present incomplete tonnage as confirmed and preserves the baseline explanation', () => {
        render(<WorkoutReportContent
            workout={{ ...workout, readiness: undefined, moodRating: undefined, waterLiters: undefined }}
            report={{ ...baseReport, totalVolume: 20, totalVolumeIsComplete: false, isFirstSession: true }}
            titleId="report"
        />);

        expect(screen.getByText('Dati incompleti')).toBeTruthy();
        expect(screen.queryByText('20 kg')).toBeNull();
        expect(screen.getByText('Nuovo punto di partenza')).toBeTruthy();
        expect(screen.queryByRole('region', { name: 'Prima della sessione' })).toBeNull();
        expect(screen.queryByRole('region', { name: 'Dopo la sessione' })).toBeNull();
    });
    it('hides an empty after-session section for null ratings and shows recorded muscle pain names', () => {
        const ratingsOnlyNull: WorkoutSession = {
            ...workout,
            readiness: undefined,
            moodRating: null,
            pumpRating: null,
            fatigueRating: null,
            waterLiters: undefined,
            pains: [],
        };
        const { rerender } = render(<WorkoutReportContent workout={ratingsOnlyNull} report={baseReport} titleId="report" />);
        expect(screen.queryByRole('region', { name: 'Dopo la sessione' })).toBeNull();

        rerender(<WorkoutReportContent
            workout={{ ...ratingsOnlyNull, pains: ['chest', 'quads_right'] }}
            report={baseReport}
            titleId="report"
        />);
        const after = screen.getByRole('region', { name: 'Dopo la sessione' });
        expect(within(after).getByText('Petto, Quadricipite destro')).toBeTruthy();
    });
    it('explains a first workout and a later record in plain words with Italian dates', () => {
        const session = (id: string, date: string, reps: string): WorkoutSession => ({
            id, date, routineId: 'a', exercises: [{ exId: 'bench', sessionNote: '', sets: [{ id: `${id}-1`, kg: '100', reps, rir: 2 }] }],
        });
        const library = new Map([['bench', { id: 'bench', name: 'Panca piana', trackingType: 'weight_reps' as const }]]);
        const first = session('w1', '2026-12-21', '8');
        const second = session('w2', '2026-12-28', '9');
        const { container, rerender } = render(
            <WorkoutReportContent workout={first} report={computeWorkoutReport(first, [], library)} titleId="report" />,
        );
        expect(container.textContent).toContain('Obiettivo del ciclo Non specificato');
        expect(container.textContent).toContain('Andamento non ancora disponibile · Confronto non disponibile');
        expect(screen.getByText('Primo allenamento registrato con questo esercizio: 100 kg × 8 · RIR 2.')).toBeTruthy();

        rerender(<WorkoutReportContent workout={second} report={computeWorkoutReport(second, [first], library)} titleId="report" />);
        expect(screen.getByText('Nuovi record')).toBeTruthy();
        expect(screen.getByText('Record')).toBeTruthy();
        expect(container.textContent).toContain('Ultimo allenamento confrontabile · 21/12/2026 · 100 kg × 8 · RIR 2');
    });

    it('shows the latest same-routine volume and lets the user inspect an earlier workout and its recorded sets', () => {
        const loads = [[16, 30, 35, 20, 25, 15], [18, 30, 37.5, 20, 27.5, 15],
            [18, 32.5, 37.5, 22.5, 27.5, 17.5], [20, 32.5, 40, 22.5, 30, 17.5]];
        const sessions: WorkoutSession[] = loads.map((weights, week) => ({
            id: `workout-${week}`, date: `2026-12-${String(8 + 7 * week).padStart(2, '0')}`, routineId: 'full', routineName: 'Full body',
            exercises: weights.map((weight, index) => ({
                exId: `exercise-${index}`, sessionNote: '',
                sets: Array.from({ length: 3 }, (_, set) => ({ id: `set-${set}`, kg: String(weight), reps: '10' })),
            })),
        }));
        render(<WorkoutReportView workout={sessions[3]} history={sessions} library={[]} fromEndWorkout onClose={() => undefined} />);
        const dates = screen.getByRole('group', { name: 'Sedute della scheda' });
        expect(within(dates).getAllByRole('button')).toHaveLength(4);
        expect(within(dates).getByRole('button', { name: /29\/12\/2026/, pressed: true })).toBeTruthy();
        expect(screen.getByText('+4,5%')).toBeTruthy();
        expect(screen.getByText('3 esercizi con più volume · 3 invariati')).toBeTruthy();
        expect(screen.getByText(/4.665 → 4.875 kg/)).toBeTruthy();

        fireEvent.click(within(dates).getByRole('button', { name: /08\/12\/2026/ }));
        expect(screen.getByText('Prima seduta della scheda')).toBeTruthy();
        expect(screen.queryByText('+4,5%')).toBeNull();
        expect(screen.getByText('Report allenamento')).toBeTruthy();

        fireEvent.click(within(dates).getByRole('button', { name: /29\/12\/2026/ }));
        const summary = screen.getByText('18 → 20 kg · 10 rip.').closest('summary')!;
        const disclosure = summary.parentElement! as HTMLDetailsElement;
        disclosure.open = true;
        const table = within(disclosure).getByRole('table', { name: 'Serie registrate' });
        expect(within(table).getAllByRole('cell', { name: '20 kg × 10' })).toHaveLength(3);
    });

});
