import { render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

vi.mock('./components/UI/KindeAccountEntry', () => ({
    KindeAccountEntry: ({ candidateMode, identityOnly }: { candidateMode?: string; identityOnly?: boolean }) =>
        <div data-testid="kinde-identity-entry" data-mode={candidateMode}
            data-identity-only={String(Boolean(identityOnly))} />,
}));

import App from './App';

test('shows the unauthenticated entry screen with the application heading', async () => {
    const { container } = render(<App />);
    expect(container.querySelector('#auth-overlay')).not.toBeNull();
    expect(screen.getByRole('heading', { name: 'TheLogBook' })).toBeDefined();
    expect(await screen.findByTestId('kinde-identity-entry')).toBeDefined();
    expect(screen.getByTestId('kinde-identity-entry').getAttribute('data-mode')).toBeNull();
    expect(screen.getByTestId('kinde-identity-entry').getAttribute('data-identity-only')).toBe('true');
});
