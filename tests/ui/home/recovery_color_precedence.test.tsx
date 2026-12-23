import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import RecoveryBentoCard from '../../../src/components/Home/widgets/RecoveryBentoCard';
import { getPainMuscleColors } from '../../../src/lib/calc/muscleMapPresentation';

describe('home recovery colors', () => {
    it('shows pain over recent exposure and restores exposure when pain is removed', () => {
        const recent = { chest_upper: 'var(--muscle-recent)' };
        const props = { activePains: [], painColors: {}, muscleColors: recent, onTogglePain: vi.fn() };
        const { container, rerender } = render(<RecoveryBentoCard {...props} />);
        const fill = () => container.querySelector<SVGElement>('[data-muscle-path="chest-upper-left"]')?.style.fill;
        expect(fill()).toBe('var(--muscle-recent)');
        rerender(<RecoveryBentoCard {...props} activePains={['chest_upper']} painColors={getPainMuscleColors(['chest_upper'])} />);
        expect(fill()).toBe('var(--muscle-pain)');
        rerender(<RecoveryBentoCard {...props} />);
        expect(fill()).toBe('var(--muscle-recent)');
    });
});
