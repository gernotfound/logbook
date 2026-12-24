import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    guest: true,
    logout: vi.fn(),
}));

vi.mock('../../../src/hooks/useAuth', () => ({
    useAuth: () => ({ isGuest: state.guest }),
}));
vi.mock('../../../src/hooks/useGuestSettings', () => ({
    useGuestAccountActions: () => ({ handleLogout: state.logout }),
}));

import { AccountCard } from '../../../src/components/UI/AccountCard';

describe('Public account card provider isolation', () => {
    it('shows the local-mode controls only to a guest', () => {
        const view = render(<AccountCard />);
        expect(screen.getByRole('heading', { name: 'Modalità locale' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Esci dalla modalità locale' }));
        expect(state.logout).toHaveBeenCalledOnce();
        state.guest = false;
        view.rerender(<AccountCard />);
        expect(screen.queryByRole('heading', { name: 'Modalità locale' })).toBeNull();
    });
});
