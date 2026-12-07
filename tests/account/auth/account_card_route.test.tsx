import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const state = vi.hoisted(() => ({
    user: null as { uid: string } | null,
    guest: true,
    logout: vi.fn(),
}));

vi.mock('../../../src/hooks/useAuth', () => ({
    useAuth: () => ({ currentUser: state.user, isGuest: state.guest }),
}));
vi.mock('../../../src/hooks/useGuestSettings', () => ({
    useGuestAccountActions: () => ({ handleLogout: state.logout }),
}));

import { AccountCard } from '../../../src/components/UI/AccountCard';

describe('Public account card provider isolation', () => {
    it('has no account legacy or Firebase imports in its public module', () => {
        expect(readFileSync('src/components/UI/AccountCard.tsx', 'utf8'))
            .not.toMatch(/AccountCardLegacy|firebase\//);
    });

    it('shows local-only controls and hides them for any account-shaped identity', async () => {
        vi.clearAllMocks();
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

        await act(async () => {
            state.guest = true;
            view.rerender(<AccountCard />);
        });
        expect(screen.queryByRole('heading', { name: 'Modalità locale' })).toBeNull();

        await act(async () => {
            state.user = null;
            view.rerender(<AccountCard />);
        });
        expect(screen.getByRole('heading', { name: 'Modalità locale' })).toBeTruthy();
        view.unmount();
    });
});
