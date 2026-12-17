import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { browserWitness, principal, REPLACEMENT_CSRF } from './KindeAccountEntryTestFixture';
import { KindeAccountEntry } from './KindeAccountEntry';
import { retireKindeCandidateReplica } from '../../lib/sync/kindeCandidateReplicaRetirementBridge';
import { prepareKindeCandidateOwner } from '../../lib/sync/kindeCandidateOwnerBootstrap';
import { inspectKindeCandidateOfflineReplicaJournal } from '../../lib/sync/kindeCandidateOfflineReplicaJournal';
import { inspectKindeCandidateRetiredReplicaWithExistingKey } from '../../lib/sync/kindeCandidateRetiredReplicaReadOnly';
import { preserveKindeCandidateRetiredReplicaConflicts } from '../../lib/sync/kindeCandidateRetiredReplicaConflictRecovery';
import { inspectOrChooseKindeCandidateRetiredConflicts } from '../../lib/sync/kindeCandidateRetiredConflictDecisionBridge';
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
    it('shows a retired offline journal as blocked without offering a claim or deleting edits', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockResolvedValue({
            kind: 'retired-pending', slot: 's04', generation: 2, reason: 'replaced', pendingOperations: 3,
        });
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', {
            name: 'Controlla modifiche offline su questo dispositivo',
        }));
        await screen.findByText(/3 operazioni restano nel journal locale senza ACK verificato/);
        expect(screen.getByText(/non tentare di riattribuire automaticamente/)).toBeTruthy();
        expect(inspectKindeCandidateOfflineReplicaJournal).toHaveBeenCalledWith({
            expected: { uid: principal.uid, fenceEpoch: 1, healthConsentRevision: 1 },
            stillCurrent: expect.any(Function),
        });
        expect(prepareKindeCandidateOwner).not.toHaveBeenCalled();
        expect(retireKindeCandidateReplica).not.toHaveBeenCalled();
        expect(inspectKindeCandidateRetiredReplicaWithExistingKey).not.toHaveBeenCalled();
    });

    it('lets the owner inspect and save a local preference only after a retired journal was observed', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockResolvedValue({
            kind: 'retired-pending', slot: 's04', generation: 2, reason: 'retired', pendingOperations: 2,
        });
        render(<KindeAccountEntry candidateMode="preparation" />);
        expect(screen.queryByRole('button', { name: 'Esamina le alternative cifrate già conservate' })).toBeNull();
        fireEvent.click(await screen.findByRole('button', { name: 'Controlla modifiche offline su questo dispositivo' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Esamina le alternative cifrate già conservate' }));
        await screen.findByText(/Alternativa 1 di 1: giornata nutrizionale/);
        expect(screen.getByText(/questa scelta non recupera, cancella o sincronizza nulla/)).toBeTruthy();
        expect(screen.getByText(/nessuna preferenza scelta/)).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Preferisci combinare i campi' })).toBeTruthy();
        expect(screen.getByText(/Le preferenze sono conservate solo su questo dispositivo, senza modificare le versioni originali/)).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Preferisci combinare i campi' }));
        await screen.findByText(/preferenza combinazione conservata/);
        expect(inspectOrChooseKindeCandidateRetiredConflicts).toHaveBeenCalledWith({
            expected: { uid: principal.uid, fenceEpoch: 1, healthConsentRevision: 1 },
            stillCurrent: expect.any(Function),
            selection: { expectedRevision: 9, identity: { kind: 'nutrition', entityId: '2026-11-13' }, choice: 'combined' },
        });
        fireEvent.click(screen.getByRole('button', { name: 'Rimuovi la preferenza' }));
        await screen.findByText(/nessuna preferenza scelta/);
        expect(prepareKindeCandidateOwner).not.toHaveBeenCalled();
        expect(preserveKindeCandidateRetiredReplicaConflicts).not.toHaveBeenCalled();
    });

    it('offers an authenticated, read-only baseline comparison only after a retired journal was observed', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockResolvedValue({
            kind: 'retired-pending', slot: 's04', generation: 2, reason: 'retired', pendingOperations: 3,
        });
        render(<KindeAccountEntry candidateMode="preparation" />);
        const diagnosticName = 'Analizza la copia cloud e i possibili conflitti';
        expect(screen.queryByRole('button', { name: diagnosticName })).toBeNull();
        fireEvent.click(await screen.findByRole('button', { name: 'Controlla modifiche offline su questo dispositivo' }));
        fireEvent.click(await screen.findByRole('button', { name: diagnosticName }));
        await screen.findByText(/la copia remota corrispondeva alla base delle 3 operazioni locali/);
        expect(inspectKindeCandidateRetiredReplicaWithExistingKey).toHaveBeenCalledWith({
            expected: { uid: principal.uid, fenceEpoch: 1, healthConsentRevision: 1 },
            stillCurrent: expect.any(Function),
        });
        expect(screen.getByText(/Questo controllo non modifica, trasferisce o conferma alcun dato/)).toBeTruthy();
        expect(prepareKindeCandidateOwner).not.toHaveBeenCalled();
        expect(retireKindeCandidateReplica).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Controlla modifiche offline su questo dispositivo' }));
        await screen.findByText(/3 operazioni restano nel journal locale/);
        expect(screen.queryByText(/la copia remota corrispondeva alla base/)).toBeNull();
    });

    it('shows divergence counts without claiming disjoint fields are recoverable', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockResolvedValue({
            kind: 'retired-pending', slot: 's04', generation: 2, reason: 'replaced', pendingOperations: 2,
        });
        vi.mocked(inspectKindeCandidateRetiredReplicaWithExistingKey).mockResolvedValue({
            kind: 'reconciliation-required', reason: 'cloud-diverged', evidence: {
                changedCloudFieldStamps: 2, pendingWithOverlappingCloudStamps: 0, unclassifiedDocuments: 1, entitiesWithCompetingVersions: 1,
            },
        });
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Controlla modifiche offline su questo dispositivo' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Analizza la copia cloud e i possibili conflitti' }));
        await screen.findByText(/2 stamp causali differenti, 0 operazioni con possibili sovrapposizioni/);
        expect(screen.getByText(/1 giornate o allenamenti con versioni business differenti/)).toBeTruthy();
        expect(screen.getByText(/nessuna versione viene scelta o sovrascritta/)).toBeTruthy();
        const preserve = screen.getByRole('button', { name: 'Conserva le versioni concorrenti nell’archivio cifrato' });
        fireEvent.click(preserve);
        await screen.findByText(/Conservata 1 entità con versioni concorrenti/);
        expect(screen.getByText(/1 entità con campi combinabili e 0 che richiedono una scelta esplicita/)).toBeTruthy();
        expect(preserveKindeCandidateRetiredReplicaConflicts).toHaveBeenCalledWith({
            expected: { uid: principal.uid, fenceEpoch: 1, healthConsentRevision: 1 },
            stillCurrent: expect.any(Function),
        });
        expect((preserve as HTMLButtonElement).disabled).toBe(true);
        vi.mocked(inspectKindeCandidateRetiredReplicaWithExistingKey).mockRejectedValueOnce(
            new Error('registry changed'),
        );
        fireEvent.click(screen.getByRole('button', { name: 'Analizza la copia cloud e i possibili conflitti' }));
        await screen.findByText(/Non è stato possibile verificare la copia cloud/);
        expect(screen.getByText(/Conservata 1 entità con versioni concorrenti/)).toBeTruthy();
        expect(preserveKindeCandidateRetiredReplicaConflicts).toHaveBeenCalledTimes(1);
    });

    it('does not interpret a possible lost ACK or a failed key inspection as recovered data', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockResolvedValue({
            kind: 'retired-pending', slot: 's04', generation: 2, reason: 'expired', pendingOperations: 1,
        });
        vi.mocked(inspectKindeCandidateRetiredReplicaWithExistingKey).mockResolvedValueOnce({
            kind: 'reconciliation-required', reason: 'possible-lost-ack',
        }).mockRejectedValueOnce(new Error('ADK not issued'));
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Controlla modifiche offline su questo dispositivo' }));
        const diagnose = await screen.findByRole('button', { name: 'Analizza la copia cloud e i possibili conflitti' });
        fireEvent.click(diagnose);
        await screen.findByText(/potrebbe esistere un invio già applicato senza conferma locale/);
        expect(screen.queryByRole('button', { name: 'Conserva le versioni concorrenti nell’archivio cifrato' })).toBeNull();
        fireEvent.click(diagnose);
        await screen.findByText(/Non è stato possibile verificare la copia cloud con una chiave cloud già emessa/);
        expect(screen.queryByText(/potrebbe esistere un invio già applicato/)).toBeNull();
        expect(inspectKindeCandidateRetiredReplicaWithExistingKey).toHaveBeenCalledTimes(2);
    });

    it('shows unverifiable lineage as a blocker without proposing a causal transfer', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockResolvedValue({
            kind: 'retired-pending', slot: 's04', generation: 2, reason: 'missing', pendingOperations: 1,
        });
        vi.mocked(inspectKindeCandidateRetiredReplicaWithExistingKey).mockResolvedValue({
            kind: 'reconciliation-required', reason: 'unverifiable-lineage',
        });
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Controlla modifiche offline su questo dispositivo' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Analizza la copia cloud e i possibili conflitti' }));
        await screen.findByText(/il registro non conserva una storia coerente della replica originale/);
        expect(screen.queryByText(/la copia remota corrispondeva alla base/)).toBeNull();
        expect(screen.getByText(/Questo controllo non modifica, trasferisce o conferma alcun dato/)).toBeTruthy();
    });

    it('does not publish a causal diagnosis after a session cookie rotation', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockResolvedValue({
            kind: 'retired-pending', slot: 's04', generation: 2, reason: 'retired', pendingOperations: 1,
        });
        let finish!: (value: { kind: 'baseline-unchanged'; pendingOperations: number; cloudRevision: number }) => void;
        vi.mocked(inspectKindeCandidateRetiredReplicaWithExistingKey).mockImplementationOnce(() =>
            new Promise(resolve => { finish = resolve; }));
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Controlla modifiche offline su questo dispositivo' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Analizza la copia cloud e i possibili conflitti' }));
        await waitFor(() => expect(inspectKindeCandidateRetiredReplicaWithExistingKey).toHaveBeenCalledTimes(1));
        browserWitness.csrf = REPLACEMENT_CSRF;
        await act(async () => { finish({ kind: 'baseline-unchanged', pendingOperations: 1, cloudRevision: 5 }); });
        await screen.findByText(/Non è stato possibile verificare la copia cloud con una chiave cloud già emessa/);
        expect(screen.queryByText(/la copia remota corrispondeva alla base/)).toBeNull();
    });

    it('does not present an unreadable offline vault as an empty journal', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockRejectedValueOnce(new Error('vault unavailable'));
        render(<KindeAccountEntry candidateMode="preparation" />);
        const button = await screen.findByRole('button', {
            name: 'Controlla modifiche offline su questo dispositivo',
        });
        fireEvent.click(button);
        await screen.findByText(/Non è possibile verificare il journal locale/);
        expect(screen.queryByText(/Nessuna operazione nel journal/)).toBeNull();
        fireEvent.click(button);
        await screen.findByText(/Nessuna operazione nel journal corrente/);
    });

    it('warns that historical consent journals survive even when the current queue is empty', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateOfflineReplicaJournal).mockResolvedValue({
            kind: 'archived-consent-pending', archivedOperations: 2,
        });
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Controlla modifiche offline su questo dispositivo' }));
        await screen.findByText(/conserva 2 operazioni storiche di un consenso precedente/);
        expect(screen.queryByText(/Nessuna operazione nel journal corrente/)).toBeNull();
    });

});
