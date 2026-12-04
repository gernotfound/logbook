import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    user: null as { uid: string } | null,
    guest: true,
    logout: vi.fn(),
    legacyLoads: 0,
}));

vi.mock('../../../src/hooks/useAuth', () => ({
    useAuth: () => ({ currentUser: state.user, isGuest: state.guest }),
}));
vi.mock('../../../src/hooks/useSettings', () => ({
    useSettings: () => ({ handleLogout: state.logout }),
}));
vi.mock('../../../src/components/UI/AccountCardLegacy', () => {
    state.legacyLoads += 1;
    return { LegacyAccountCard: () => <h2>Controlli account legacy</h2> };
});

import { AccountCard } from '../../../src/components/UI/AccountCard';

describe('Public account card provider isolation', () => {
    it('shows local-only controls and never loads Firebase account controls for a legacy-shaped identity', async () => {
        vi.clearAllMocks();
        state.legacyLoads = 0;
        state.guest = true;
        state.user = null;
        const view = render(<AccountCard />);
        expect(screen.getByRole('heading', { name: 'Modalità locale' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Esci dalla modalità locale' }));
        expect(state.logout).toHaveBeenCalledOnce();

        await act(async () => {
            state.guest = false;
            state.user = { uid: 'old-firebase-user' };
            view.rerender(<AccountCard />);
        });
        expect(screen.queryByRole('heading', { name: 'Modalità locale' })).toBeNull();
        expect(screen.queryByText('Controlli account legacy')).toBeNull();
        expect(state.legacyLoads).toBe(0);

        await act(async () => {
            state.guest = true;
            view.rerender(<AccountCard />);
        });
        expect(screen.queryByRole('heading', { name: 'Modalità locale' })).toBeNull();
        expect(state.legacyLoads).toBe(0);

        await act(async () => {
            state.user = null;
            view.rerender(<AccountCard />);
        });
        expect(screen.getByRole('heading', { name: 'Modalità locale' })).toBeTruthy();
        expect(state.legacyLoads).toBe(0);
        view.unmount();
    });
});
