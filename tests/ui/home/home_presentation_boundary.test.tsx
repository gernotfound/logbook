import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import HeaderDashboard from '../../../src/components/Home/widgets/HeaderDashboard';
import { RecoveryPainSearch } from '../../../src/components/Home/widgets/RecoveryPainSearch';
import { RecoveryPainBadges } from '../../../src/components/Home/widgets/RecoveryPainBadges';

afterEach(cleanup);

describe('home presentation module boundaries', () => {
    it('imports domain-specific date and muscle helpers rather than the cross-domain facade', () => {
        for (const path of [
            'src/components/Home/widgets/HeaderDashboard.tsx',
            'src/components/Home/widgets/RecoveryPainSearch.tsx',
            'src/components/Home/widgets/RecoveryPainBadges.tsx',
        ]) {
            const source = readFileSync(fileURLToPath(new URL('../../../' + path, import.meta.url)), 'utf8');
            expect(source, path).not.toMatch(/from\s*['"][^'"]*\/lib\/logic(?:\.[jt]s)?['"]/);
        }
    });

    it('renders the localized date and preserves navigation to settings', () => {
        const onOpenSettings = vi.fn();
        render(<HeaderDashboard streak={3} totalWorkouts={12} onOpenSettings={onOpenSettings} />);
        expect(screen.getByRole('heading', { name: 'TheLogBook' })).toBeDefined();
        expect(screen.getByText(/\d{2}\/\d{2}\/\d{4}/)).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: 'Apri impostazioni' }));
        expect(onOpenSettings).toHaveBeenCalledTimes(1);
    });

    it('retains the muscle identity through search and removal callbacks', () => {
        const onTogglePain = vi.fn();
        const { unmount } = render(<RecoveryPainSearch activePains={[]} onTogglePain={onTogglePain} />);
        fireEvent.change(screen.getByRole('textbox', { name: 'Cerca muscolo dolorante' }), {
            target: { value: 'petto' },
        });
        fireEvent.click(screen.getByText('Petto'));
        expect(onTogglePain).toHaveBeenCalledExactlyOnceWith('chest');
        unmount();

        const onRemovePain = vi.fn();
        render(<RecoveryPainBadges
            activePains={['chest']}
            expanded={true}
            id="current-pain-badges"
            onTogglePain={onRemovePain}
        />);
        expect(screen.getByText('Petto')).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: 'Rimuovi dolore Petto' }));
        expect(onRemovePain).toHaveBeenCalledExactlyOnceWith('chest');
    });
});
