import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { principal } from './KindeAccountEntryTestFixture';
import { KindeAccountEntry } from './KindeAccountEntry';
import { inspectKindeCandidateReplicaRegistry } from '../../lib/sync/kindeCandidateReplicaRegistry';
import { inspectKindeCandidatePendingReplicaMutation, cancelKindeCandidatePendingReplicaMutation } from '../../lib/sync/kindeCandidateReplicaCancellationBridge';
import { prepareKindeCandidateOwner } from '../../lib/sync/kindeCandidateOwnerBootstrap';
import { inspectKindeCandidateOfflineReplicaJournal } from '../../lib/sync/kindeCandidateOfflineReplicaJournal';
import { inspectKindeCandidateRetiredReplicaWithExistingKey } from '../../lib/sync/kindeCandidateRetiredReplicaReadOnly';
import { preserveKindeCandidateRetiredReplicaTransferDraft } from '../../lib/sync/kindeCandidateRetiredReplicaTransferDraft';
import { recoverKindeCandidateStagedReceipt } from '../../lib/sync/kindeCandidateStagedReceiptRecovery';
import { authenticated } from './KindeCandidateReplicaRegistryPanelFixture';

vi.mock('../../lib/auth/accountFitnessProtocol', () => ({ ACCOUNT_FITNESS_PROTOCOL: 3 }));

vi.mock('../../lib/sync/kindeCandidateReplicaRegistry', () => ({
    inspectKindeCandidateReplicaRegistry: vi.fn(),
}));
vi.mock('../../lib/sync/kindeCandidateReplicaRetirementBridge', () => ({
    retireKindeCandidateReplica: vi.fn(), recoverKindeCandidateReplicaRetirement: vi.fn(),
}));
vi.mock('../../lib/sync/kindeCandidateReplicaCancellationBridge', () => ({
    inspectKindeCandidatePendingReplicaMutation: vi.fn(), cancelKindeCandidatePendingReplicaMutation: vi.fn(),
}));
vi.mock('../../lib/sync/kindeCandidateOfflineReplicaJournal', () => ({
    inspectKindeCandidateOfflineReplicaJournal: vi.fn(),
}));
vi.mock('../../lib/sync/kindeCandidateRetiredReplicaReadOnly', () => ({
    inspectKindeCandidateRetiredReplicaWithExistingKey: vi.fn(),
}));
vi.mock('../../lib/sync/kindeCandidateRetiredReplicaConflictRecovery', () => ({
    preserveKindeCandidateRetiredReplicaConflicts: vi.fn(),
}));
vi.mock('../../lib/sync/kindeCandidateRetiredReplicaTransferDraft', () => ({
    preserveKindeCandidateRetiredReplicaTransferDraft: vi.fn(),
}));
vi.mock('../../lib/sync/kindeCandidateRetiredConflictDecisionBridge', () => ({
    inspectOrChooseKindeCandidateRetiredConflicts: vi.fn(),
}));
vi.mock('../../lib/sync/kindeCandidateStagedReceiptRecovery', () => ({
    recoverKindeCandidateStagedReceipt: vi.fn(),
}));

describe('candidate-only replica registry presentation', () => {
    it('dismisses a cancellation confirmation without sending a replica mutation', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidatePendingReplicaMutation).mockResolvedValue({
            kind: 'claim', mutationId: 'claim-123', slot: null, generation: null, cancellationRequested: false,
        });
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Esamina una richiesta da annullare' }));
        await screen.findByText('claim-123');
        fireEvent.click(screen.getByRole('checkbox', { name: /Confermo di voler annullare/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Torna senza modifiche' }));
        expect(screen.queryByText('claim-123')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Conferma annullamento richiesta' })).toBeNull();
        expect(cancelKindeCandidatePendingReplicaMutation).not.toHaveBeenCalled();
    });

    it('clears an unreadable offline observation before showing a new registry snapshot', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockRejectedValueOnce(new Error('unreadable'));
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', {
            name: 'Controlla modifiche offline su questo dispositivo',
        }));
        await screen.findByText(/Non è possibile verificare il journal locale/);
        fireEvent.click(screen.getByRole('button', { name: 'Consulta il registro' }));
        await screen.findByText(/replica contrassegnata attiva/);
        expect(screen.queryByText(/Non è possibile verificare il journal locale/)).toBeNull();
        expect(inspectKindeCandidateReplicaRegistry).toHaveBeenCalledTimes(1);
    });

    it('offers explicit local escrow after preflight and does not claim a synchronized journal', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockResolvedValue({
            kind: 'retired-pending', pendingOperations: 3, slot: 's03', generation: 2, reason: 'retired',
        });
        render(<KindeAccountEntry candidateMode="preparation" />);
        const offline = await screen.findByRole('button', { name: 'Controlla modifiche offline su questo dispositivo' });
        fireEvent.click(offline);
        fireEvent.click(await screen.findByRole('button', { name: 'Analizza la copia cloud e i possibili conflitti' }));
        const save = await screen.findByRole('button', { name: 'Salva una proposta cifrata di recupero offline' });
        fireEvent.click(save);
        await screen.findByText(/Proposta cifrata salvata su questo dispositivo/);
        expect(screen.getByText(/Il journal originale resta intatto/)).toBeTruthy();
        expect((save as HTMLButtonElement).disabled).toBe(true);
        expect(preserveKindeCandidateRetiredReplicaTransferDraft).toHaveBeenCalledWith({
            expected: { uid: principal.uid, fenceEpoch: 1, healthConsentRevision: 1 },
            stillCurrent: expect.any(Function),
        });
    });

    it('clears a failed draft status before re-observing the cloud', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockResolvedValue({
            kind: 'retired-pending', pendingOperations: 3, slot: 's03', generation: 2, reason: 'retired',
        });
        vi.mocked(preserveKindeCandidateRetiredReplicaTransferDraft).mockRejectedValueOnce(
            new Error('concurrent archive change'),
        );
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', {
            name: 'Controlla modifiche offline su questo dispositivo',
        }));
        const diagnose = await screen.findByRole('button', {
            name: 'Analizza la copia cloud e i possibili conflitti',
        });
        fireEvent.click(diagnose);
        fireEvent.click(await screen.findByRole('button', {
            name: 'Salva una proposta cifrata di recupero offline',
        }));
        await screen.findByText(/Proposta non confermata/);
        fireEvent.click(diagnose);
        await screen.findByText(/la copia remota corrispondeva alla base/);
        expect(screen.queryByText(/Proposta non confermata/)).toBeNull();
        expect(preserveKindeCandidateRetiredReplicaTransferDraft).toHaveBeenCalledTimes(1);
    });

    it('keeps a previously saved encrypted draft as historical evidence when a reinspection fails', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockResolvedValue({
            kind: 'retired-pending', pendingOperations: 3, slot: 's03', generation: 2, reason: 'retired',
        });
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', {
            name: 'Controlla modifiche offline su questo dispositivo',
        }));
        const diagnose = await screen.findByRole('button', {
            name: 'Analizza la copia cloud e i possibili conflitti',
        });
        fireEvent.click(diagnose);
        fireEvent.click(await screen.findByRole('button', {
            name: 'Salva una proposta cifrata di recupero offline',
        }));
        await screen.findByText(/Proposta cifrata salvata su questo dispositivo/);
        vi.mocked(inspectKindeCandidateRetiredReplicaWithExistingKey).mockRejectedValueOnce(
            new Error('cloud changed'),
        );
        fireEvent.click(diagnose);
        await screen.findByText(/Non è stato possibile verificare la copia cloud/);
        expect(screen.getByText(/Proposta cifrata salvata su questo dispositivo/)).toBeTruthy();
        expect(preserveKindeCandidateRetiredReplicaTransferDraft).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('button', {
            name: 'Salva una proposta cifrata di recupero offline',
        })).toBeNull();
    });

    it('does not expose registry inspection in public identity-only or guest mode', async () => {
        authenticated();
        const publicEntry = render(<KindeAccountEntry identityOnly />);
        await screen.findByText(/Sessione Kinde verificata/);
        expect(screen.queryByRole('button', { name: 'Consulta il registro' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Controlla modifiche offline su questo dispositivo' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Analizza la copia cloud e i possibili conflitti' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Verifica la ricevuta di un invio sigillato' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Conserva le versioni concorrenti nell’archivio cifrato' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Salva una proposta cifrata di recupero offline' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Esamina le alternative cifrate già conservate' })).toBeNull();
        publicEntry.unmount();

        render(<KindeAccountEntry guestArchivePresent candidateMode="preparation" />);
        await screen.findByText(/archivio ospite/);
        expect(screen.queryByRole('button', { name: 'Consulta il registro' })).toBeNull();
        expect(inspectKindeCandidateReplicaRegistry).not.toHaveBeenCalled();
        expect(inspectKindeCandidateOfflineReplicaJournal).not.toHaveBeenCalled();
        expect(inspectKindeCandidateRetiredReplicaWithExistingKey).not.toHaveBeenCalled();
        expect(recoverKindeCandidateStagedReceipt).not.toHaveBeenCalled();
    });

    it('checks only a sealed delivery after observing a pending transition, preserving uncertainty', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockResolvedValue({
            kind: 'transition-pending', pendingOperations: 2, transition: 'sealed-delivery',
        });
        render(<KindeAccountEntry candidateMode="preparation" />);
        const check = 'Verifica la ricevuta di un invio sigillato';
        expect(screen.queryByRole('button', { name: check })).toBeNull();
        fireEvent.click(await screen.findByRole('button', { name: 'Controlla modifiche offline su questo dispositivo' }));
        fireEvent.click(await screen.findByRole('button', { name: check }));
        await screen.findByText(/Nessuna ricevuta storica verificabile/);
        expect(recoverKindeCandidateStagedReceipt).toHaveBeenCalledWith({
            expected: { uid: principal.uid, fenceEpoch: 1, healthConsentRevision: 1 },
            stillCurrent: expect.any(Function),
        });
        expect(screen.queryByText(/il suo ACK è stato salvato/)).toBeNull();
        expect(prepareKindeCandidateOwner).not.toHaveBeenCalled();
    });

    it('does not offer receipt recovery for a pending claim, retirement or cancellation', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockResolvedValue({
            kind: 'transition-pending', pendingOperations: 2, transition: 'replica-management',
        });
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', {
            name: 'Controlla modifiche offline su questo dispositivo',
        }));
        await screen.findByText(/Questa transizione non è un invio sigillato/);
        expect(screen.queryByRole('button', {
            name: 'Verifica la ricevuta di un invio sigillato',
        })).toBeNull();
        expect(recoverKindeCandidateStagedReceipt).not.toHaveBeenCalled();
    });

    it('distinguishes a verified historical ACK from an unknown error after the operation', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockResolvedValue({
            kind: 'transition-pending', pendingOperations: 1, transition: 'sealed-delivery',
        });
        vi.mocked(recoverKindeCandidateStagedReceipt).mockResolvedValueOnce('acknowledged')
            .mockRejectedValueOnce(new Error('session changed'));
        render(<KindeAccountEntry candidateMode="preparation" />);
        const inspect = await screen.findByRole('button', { name: 'Controlla modifiche offline su questo dispositivo' });
        fireEvent.click(inspect);
        fireEvent.click(await screen.findByRole('button', { name: 'Verifica la ricevuta di un invio sigillato' }));
        await screen.findByText(/il suo ACK è stato salvato/);
        fireEvent.click(inspect);
        fireEvent.click(await screen.findByRole('button', { name: 'Verifica la ricevuta di un invio sigillato' }));
        await screen.findByText(/Un ACK potrebbe essere stato salvato prima dell’errore/);
        expect(screen.queryByText(/il suo ACK è stato salvato/)).toBeNull();
    });

});
