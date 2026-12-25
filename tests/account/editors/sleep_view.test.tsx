import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KindeCandidateSleep } from '../../../src/components/Data/KindeCandidateSleep';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';
import { accountRealm, dayOf } from './accountEditorFixture';

const date = '2026-01-10';
const show = () => {
    const { realm } = accountRealm({ nutrition: { [date]: dayOf(date, { sleepHours: '07:20', sleepDeep: '01:30' }) } });
    render(<KindeCandidateSleep realm={realm} chosenDate={date} onChooseDate={vi.fn()} />);
};
afterEach(() => { cleanup(); localStorage.clear(); });

describe('account sleep of the chosen night', () => {
    it('shows the recorded values and offers to edit them', () => {
        show();
        expect(screen.getByText('07:20').parentElement?.textContent).toBe('07:20Sonno totale');
        expect(screen.getByText('01:30').parentElement?.textContent).toBe('01:30Sonno profondo');
        expect(screen.queryByText('Sonno REM')).toBeNull();
        expect(screen.getByRole('button', { name: 'Modifica' })).toBeDefined();
        expect(screen.queryByText(/bozza|riprendi/i)).toBeNull();
    });

    it('mentions a draft only when one is on the device', () => {
        localStorage.setItem(protectedDeviceKey('draft_sleep', 'user:k_' + 'X'.repeat(43)), 'cifrata');
        show();
        expect(screen.getByRole('button', { name: 'Riprendi bozza' })).toBeDefined();
        expect(screen.getByText('07:20')).toBeDefined();
    });
});
