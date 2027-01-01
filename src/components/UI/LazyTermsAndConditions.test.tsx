import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

vi.mock('../../pages/TermsAndConditions', () => new Promise(() => {}));

import { LazyTermsAndConditions } from './LazyTermsAndConditions';

test('keeps a reachable close control while the terms chunk is still loading', () => {
    const onClose = vi.fn();
    render(<LazyTermsAndConditions onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: 'Caricamento termini in corso' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const close = screen.getByRole('button', { name: 'Chiudi termini' });
    expect(document.activeElement).toBe(close);
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
});
