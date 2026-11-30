import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { KindeCandidateFitnessSnapshot } from '../../lib/auth/kindeCandidateFitnessRealm';
import { getLocalDateString } from '../../lib/utils/date';
import { KindeCandidateHome } from './KindeCandidateHome';

vi.mock('../../store/useAppStore', () => ({
    useAppStore: () => { throw new Error('Account Home cannot read the guest archive'); },
}));

describe('read-only Kinde Home projection', () => {
    it('shows only the current verified owner snapshot and routes into account sections', () => {
        const today = getLocalDateString();
        const snapshot = {
            owner: 'k_only', principal: {},
            data: { nutrition: { [today]: { kcal: 1234, carbs: 135, pro: 90, fat: 34, weight: 78 } } },
        } as unknown as KindeCandidateFitnessSnapshot;
        const onNavigate = vi.fn();
        const onOpenSettings = vi.fn();
        render(<KindeCandidateHome snapshot={snapshot} onNavigate={onNavigate}
            onOpenSettings={onOpenSettings} />);
        expect(screen.getByText('1234')).toBeDefined();
        expect(screen.getByText('78')).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: 'Nutrizione: apri il diario alimentare' }));
        expect(onNavigate).toHaveBeenCalledWith('nutrition');
        fireEvent.click(screen.getByRole('button', { name: 'Apri impostazioni' }));
        expect(onOpenSettings).toHaveBeenCalledOnce();
    });
});
