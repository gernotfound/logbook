import type { ComponentProps } from 'react';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import SessionExerciseCard from '../../../src/components/Training/session/SessionExerciseCard';
import SessionSetRow from '../../../src/components/Training/session/SessionSetRow';

it('typing in one exercise does not redraw the others', () => {
    const handlers = {
        onToggleHistory: vi.fn(), onToggleSetup: vi.fn(), onRemoveExercise: vi.fn(),
        onUpdateTechnicalStandard: vi.fn(), onUpdateSetTarget: vi.fn(),
        onUpdateSetupNote: vi.fn(), onUpdateSessionNote: vi.fn(), onAddSet: vi.fn(),
        onRemoveSet: vi.fn(), onUpdateSet: vi.fn(), onAddSpecialSet: vi.fn(),
        onUpdateSpecialSet: vi.fn(), onRemoveSpecialSet: vi.fn(),
        onToggleSpecialMenu: vi.fn()
    };
    const bench = { id: 'card-bench', exId: 'ex_bench', sessionNote: '', sets: [{ id: 'bench-set', kg: '80', reps: '8' }] };
    const squat = { id: 'card-squat', exId: 'ex_squat', sessionNote: '', sets: [{ id: 'squat-set', kg: '120', reps: '5' }] };
    const benchDef = { id: 'ex_bench', name: 'Panca Piana', setsCount: 1, sets: [] };
    const readSquatName = vi.fn(() => 'Squat');
    const squatDef = { id: 'ex_squat', get name() { return readSquatName(); }, setsCount: 1, sets: [] };
    const history: ComponentProps<typeof SessionExerciseCard>['pastWorkouts'] = [];
    const Host = ({ first }: { first: typeof bench }) => (
        <div>
            <SessionExerciseCard {...handlers} exItem={first} exIndex={0} libDef={benchDef}
                pastWorkouts={history} isHistoryOpen={false} isSetupOpen={false} openSpecialMenuId={null} />
            <SessionExerciseCard {...handlers} exItem={squat} exIndex={1} libDef={squatDef}
                pastWorkouts={history} isHistoryOpen={false} isSetupOpen={false} openSpecialMenuId={null} />
        </div>
    );
    const { rerender } = render(<Host first={bench} />);
    expect(screen.getByDisplayValue('80')).toBeDefined();
    expect(screen.getByDisplayValue('120')).toBeDefined();
    const stableSiblingReads = readSquatName.mock.calls.length;
    expect(stableSiblingReads).toBeGreaterThan(0);
    rerender(<Host first={{ ...bench, sets: [{ ...bench.sets[0], kg: '85' }] }} />);
    expect(screen.getByDisplayValue('85')).toBeDefined();
    expect(screen.getByDisplayValue('120')).toBeDefined();
    expect(readSquatName).toHaveBeenCalledTimes(stableSiblingReads);
});

it('typing in one set does not redraw the others', () => {
    const handlers = {
        onToggleMenu: vi.fn(), onRemoveSet: vi.fn(), onUpdateSet: vi.fn(),
        onUpdateSetTarget: vi.fn(),
        onAddSpecialSet: vi.fn(), onUpdateSpecialSet: vi.fn(),
        onRemoveSpecialSet: vi.fn()
    };
    const first = { id: 'set-0', kg: '80', reps: '8' };
    const readSecondWeight = vi.fn(() => '120');
    const second = { id: 'set-1', get kg() { return readSecondWeight(); }, reps: '5' };
    const Host = ({ current }: { current: typeof first }) => (
        <div>
            <SessionSetRow {...handlers} set={current} exIndex={0} sIndex={0}
                trackingType="weight_reps" isOpenMenu={false} />
            <SessionSetRow {...handlers} set={second} exIndex={0} sIndex={1}
                trackingType="weight_reps" isOpenMenu={false} />
        </div>
    );
    const { rerender } = render(<Host current={first} />);
    expect(screen.getByDisplayValue('80')).toBeDefined();
    expect(screen.getByDisplayValue('120')).toBeDefined();
    const stableSecondReads = readSecondWeight.mock.calls.length;
    expect(stableSecondReads).toBeGreaterThan(0);
    rerender(<Host current={{ ...first, kg: '90' }} />);
    expect(screen.getByDisplayValue('90')).toBeDefined();
    expect(screen.getByDisplayValue('120')).toBeDefined();
    expect(readSecondWeight).toHaveBeenCalledTimes(stableSecondReads);
});
