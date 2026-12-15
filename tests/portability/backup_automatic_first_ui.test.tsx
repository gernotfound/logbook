import React from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExportSettingsTab } from '../../src/components/Settings/ExportSettingsTab';

afterEach(cleanup);

function renderBackupTab(isGuest: boolean) {
    return render(<ExportSettingsTab
        isGuest={isGuest}
        exportLibrary="none" exportRoutines="none" exportTrainingCycles="none"
        onLibrarySelectionChange={vi.fn()} onRoutinesSelectionChange={vi.fn()}
        onTrainingCyclesSelectionChange={vi.fn()} onExportShare={vi.fn()}
        onExportBackup={vi.fn()} onExportCSV={vi.fn()} onImportFile={vi.fn()}
        importingData={false} exportingData={false}
    />);
}

describe('automatic-first backup experience', () => {
    it('does not tell account users that periodic manual exports are required', () => {
        const { container } = renderBackupTab(false);
        screen.getByText(/le funzioni del diario richiedono una connessione a Internet/i);
        screen.getByText(/Non sono necessarie esportazioni periodiche/i);
        screen.getByText(/Le modifiche non ancora confermate/i);
        screen.getByRole('button', { name: 'Backup JSON' });
        expect(container.textContent).not.toMatch(/salva periodicamente/i);
    });

    it('does not promise a cloud copy for unauthenticated guest data', () => {
        const { container } = renderBackupTab(true);
        screen.getByText(/Non esiste una copia cloud associata a un account/i);
        screen.getByText(/Il Backup JSON è facoltativo/i);
        expect(container.textContent).not.toMatch(/storico cloud accessibile|Backup JSON completo del cloud|copia può essere parziale/i);
    });
});
