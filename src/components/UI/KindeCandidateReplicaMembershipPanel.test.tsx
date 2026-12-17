import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { browserWitness, principal, REPLACEMENT_CSRF } from './KindeAccountEntryTestFixture';
import { KindeAccountEntry } from './KindeAccountEntry';
import { KindeCandidateReplicaRegistryPanel } from './KindeCandidateReplicaRegistryPanel';
import type { KindeReplicaRegistrySession } from './useKindeReplicaRegistryPanelController';
import { inspectKindeCandidateReplicaRegistry } from '../../lib/sync/kindeCandidateReplicaRegistry';
import { retireKindeCandidateReplica, recoverKindeCandidateReplicaRetirement } from '../../lib/sync/kindeCandidateReplicaRetirementBridge';
import { inspectKindeCandidatePendingReplicaMutation, cancelKindeCandidatePendingReplicaMutation } from '../../lib/sync/kindeCandidateReplicaCancellationBridge';
import { prepareKindeCandidateOwner } from '../../lib/sync/kindeCandidateOwnerBootstrap';
import { authenticated, registry } from './KindeCandidateReplicaRegistryPanelFixture';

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
    it('shows technical membership without inventing device names or online state', async () => {
        authenticated();
        render(<KindeAccountEntry candidateMode="preparation" />);
        const button = await screen.findByRole('button', { name: 'Consulta il registro' });
        expect(screen.queryByText(/Replica s04/)).toBeNull();
        fireEvent.click(button);
        await screen.findByText(/Replica s04 · generazione 2/);
        expect(screen.getByText(/replica contrassegnata attiva/)).toBeTruthy();
        expect(screen.getByText(/non dimostra che un dispositivo sia online/)).toBeTruthy();
        expect(screen.queryByText('replica-05')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Prepara ritiro replica s04' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Conferma ritiro replica s04' })).toBeNull();
        expect(prepareKindeCandidateOwner).not.toHaveBeenCalled();
        expect(inspectKindeCandidateReplicaRegistry).toHaveBeenCalledTimes(1);
        expect(vi.mocked(inspectKindeCandidateReplicaRegistry).mock.calls[0][0].expected)
            .toMatchObject({ uid: principal.uid, fenceEpoch: 1, healthConsentRevision: 1 });
    });

    it('requires an explicit warning confirmation for the exact observed incarnation', async () => {
        authenticated();
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Consulta il registro' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Prepara ritiro replica s04' }));
        const action = screen.getByRole('button', { name: 'Conferma ritiro replica s04' });
        expect((action as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getByText(/rimaste soltanto offline/)).toBeTruthy();
        expect(retireKindeCandidateReplica).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('checkbox', { name: /Confermo di voler ritirare/ }));
        expect((action as HTMLButtonElement).disabled).toBe(false);
        fireEvent.click(action);
        await screen.findByText(/Il ritiro è stato verificato sul registro/);
        expect(retireKindeCandidateReplica).toHaveBeenCalledWith({
            expected: { uid: principal.uid, fenceEpoch: 1, healthConsentRevision: 1 },
            witness: { slot: 's04', replicaId: 'replica-05', generation: 2, lastSeq: 13,
                checkpointAtMs: 1_790_000_000_000, leaseUntilMs: 1_800_000_000_000 },
            stillCurrent: expect.any(Function),
        });
        expect(screen.queryByText(/Replica s04 · generazione/)).toBeNull();
    });

    it('preserves uncertainty on lost response and requires explicit recovery after reload', async () => {
        authenticated();
        vi.mocked(retireKindeCandidateReplica).mockRejectedValueOnce(new Error('lost response'));
        vi.mocked(recoverKindeCandidateReplicaRetirement).mockResolvedValueOnce('reconciliation-required');
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Consulta il registro' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Prepara ritiro replica s04' }));
        fireEvent.click(screen.getByRole('checkbox', { name: /Confermo di voler ritirare/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Conferma ritiro replica s04' }));
        await screen.findByText(/La richiesta potrebbe essere già stata salvata o inviata/);
        expect(screen.queryByRole('button', { name: 'Conferma ritiro replica s04' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Verifica una richiesta di ritiro in sospeso' }));
        await screen.findByText(/Ritiro ancora da riconciliare/);
        expect(recoverKindeCandidateReplicaRetirement).toHaveBeenCalledTimes(1);
        expect(retireKindeCandidateReplica).toHaveBeenCalledTimes(1);
    });

    it('keeps retired registrations out of the ordinary removal list without exposing technical identifiers', async () => {
        const observed = { ...registry, control: { ...registry.control, replicas: {
            ...registry.control.replicas,
            s03: { ...registry.control.replicas.s04, status: 'retired' as const, replicaId: 'old-replica' },
        } } };
        const session = {
            busy: false, inspectCandidateReplicas: vi.fn().mockResolvedValue(observed),
        } as unknown as KindeReplicaRegistrySession;
        render(<KindeCandidateReplicaRegistryPanel session={session} entryRecovery />);
        await screen.findByRole('button', { name: 'Rimuovi registrazione s04' });
        expect(screen.queryByText('Registrazione s03')).toBeNull();
        expect(screen.queryByText('old-replica')).toBeNull();
        expect(screen.getByText('1 registrazione attiva')).toBeTruthy();
    });

    it('notifies entry recovery once only after the verified retirement and account work have settled', async () => {
        let finish!: (value: 'retired') => void;
        const manage = vi.fn(() => new Promise<'retired'>(resolve => { finish = resolve; }));
        const session = {
            busy: false, inspectCandidateReplicas: vi.fn().mockResolvedValue(registry),
            manageCandidateReplicaRetirement: manage,
        } as unknown as KindeReplicaRegistrySession;
        const notify = vi.fn();
        const props = { session, entryRecovery: true, onRetirementVerified: notify };
        const { rerender } = render(<KindeCandidateReplicaRegistryPanel {...props} />);
        const remove = await screen.findByRole('button', { name: 'Rimuovi registrazione s04' });
        expect(screen.queryByText('replica-05')).toBeNull();
        const advanced = screen.getByText('Altre opzioni di recupero').closest('details');
        expect(advanced?.open).toBe(false);
        fireEvent.click(remove);
        fireEvent.click(screen.getByRole('checkbox', { name: /Confermo di voler rimuovere/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Conferma rimozione s04' }));
        rerender(<KindeCandidateReplicaRegistryPanel {...props} session={{ ...session, busy: true }} />);
        await act(async () => { finish('retired'); });
        expect(notify).not.toHaveBeenCalled();
        rerender(<KindeCandidateReplicaRegistryPanel {...props} />);
        await waitFor(() => expect(notify).toHaveBeenCalledOnce());
        rerender(<KindeCandidateReplicaRegistryPanel {...props} />);
        await act(async () => {});
        expect(notify).toHaveBeenCalledOnce();
        expect(manage).toHaveBeenCalledOnce();
    });

    it.each(['reconciliation-required', 'retry-staged', 'lost-response'] as const)(
        'does not resume entry after an unverified retirement (%s)', async outcome => {
            const manage = vi.fn(async () => {
                if (outcome === 'lost-response') throw new Error('lost response');
                return outcome;
            });
            const session = {
                busy: false, inspectCandidateReplicas: vi.fn().mockResolvedValue(registry),
                manageCandidateReplicaRetirement: manage,
            } as unknown as KindeReplicaRegistrySession;
            const notify = vi.fn();
            render(<KindeCandidateReplicaRegistryPanel session={session} entryRecovery onRetirementVerified={notify} />);
            fireEvent.click(await screen.findByRole('button', { name: 'Rimuovi registrazione s04' }));
            fireEvent.click(screen.getByRole('checkbox', { name: /Confermo di voler rimuovere/ }));
            fireEvent.click(screen.getByRole('button', { name: 'Conferma rimozione s04' }));
            await screen.findByText(outcome === 'lost-response'
                ? /La richiesta potrebbe essere già stata salvata o inviata/ : /Ritiro ancora da riconciliare/);
            expect(notify).not.toHaveBeenCalled();
            expect(manage).toHaveBeenCalledOnce();
        },
    );

    it('inspects the sealed claim before requiring confirmation of its exact mutation ID', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidatePendingReplicaMutation).mockResolvedValue({
            kind: 'claim', mutationId: 'claim-123', slot: null, generation: null, cancellationRequested: false,
        });
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Esamina una richiesta da annullare' }));
        await screen.findByText(/Riferimento operazione:/);
        expect(screen.getByText('claim-123')).toBeTruthy();
        const action = screen.getByRole('button', { name: 'Conferma annullamento richiesta' });
        expect((action as HTMLButtonElement).disabled).toBe(true);
        expect(cancelKindeCandidatePendingReplicaMutation).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('checkbox', { name: /Confermo di voler annullare/ }));
        fireEvent.click(action);
        await screen.findByText(/Il server ha provato che la richiesta non è stata eseguita/);
        expect(cancelKindeCandidatePendingReplicaMutation).toHaveBeenCalledWith({
            expected: { uid: principal.uid, fenceEpoch: 1, healthConsentRevision: 1 },
            mutationId: 'claim-123', stillCurrent: expect.any(Function),
        });
        expect(screen.queryByText('claim-123')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Conferma annullamento richiesta' })).toBeNull();
    });

    it('preserves uncertainty on a lost cancellation reply and offers explicit reinspection', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidatePendingReplicaMutation).mockResolvedValue({
            kind: 'retirement', mutationId: 'retire-123', slot: 's04', generation: 2,
            cancellationRequested: true,
        });
        vi.mocked(cancelKindeCandidatePendingReplicaMutation).mockRejectedValueOnce(new Error('lost response'));
        render(<KindeAccountEntry candidateMode="preparation" />);
        const inspect = await screen.findByRole('button', { name: 'Esamina una richiesta da annullare' });
        fireEvent.click(inspect);
        await screen.findByText(/Annullamento già richiesto/);
        fireEvent.click(screen.getByRole('checkbox', { name: /Confermo di voler annullare/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Conferma annullamento richiesta' }));
        await screen.findByText(/Esito dell’annullamento sconosciuto/);
        expect(cancelKindeCandidatePendingReplicaMutation).toHaveBeenCalledTimes(1);
        fireEvent.click(inspect);
        await screen.findByText(/Annullamento già richiesto/);
        expect(inspectKindeCandidatePendingReplicaMutation).toHaveBeenCalledTimes(2);
        expect(cancelKindeCandidatePendingReplicaMutation).toHaveBeenCalledTimes(1);
    });

    it('does not interpret an already committed membership mutation as a successful cancellation', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidatePendingReplicaMutation).mockResolvedValue({
            kind: 'retirement', mutationId: 'retire-123', slot: 's04', generation: 2,
            cancellationRequested: false,
        });
        vi.mocked(cancelKindeCandidatePendingReplicaMutation).mockResolvedValue('committed');
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Esamina una richiesta da annullare' }));
        await screen.findByText(/Riferimento operazione:/);
        fireEvent.click(screen.getByRole('checkbox', { name: /Confermo di voler annullare/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Conferma annullamento richiesta' }));
        await screen.findByText(/La richiesta originale risulta già eseguita/);
        expect(screen.queryByText(/Il server ha provato che la richiesta non è stata eseguita/)).toBeNull();
    });

    it('never exposes the retirement action to the public identity-only entry', async () => {
        authenticated();
        render(<KindeAccountEntry identityOnly />);
        await screen.findByText(/Sessione Kinde verificata/);
        expect(screen.queryByRole('button', { name: /ritiro/i })).toBeNull();
        expect(screen.queryByRole('button', { name: /annullare/i })).toBeNull();
        expect(retireKindeCandidateReplica).not.toHaveBeenCalled();
        expect(inspectKindeCandidatePendingReplicaMutation).not.toHaveBeenCalled();
    });

    it('fails without showing a stale registry after a rotated cookie', async () => {
        authenticated();
        let finish!: (value: typeof registry) => void;
        vi.mocked(inspectKindeCandidateReplicaRegistry).mockImplementationOnce(() =>
            new Promise(resolve => { finish = resolve; }));
        render(<KindeAccountEntry candidateMode="preparation" />);
        fireEvent.click(await screen.findByRole('button', { name: 'Consulta il registro' }));
        await waitFor(() => expect(inspectKindeCandidateReplicaRegistry).toHaveBeenCalledTimes(1));
        browserWitness.csrf = REPLACEMENT_CSRF;
        await act(async () => { finish(registry); });
        await screen.findByText(/Registro non verificabile in questa sessione/);
        expect(screen.queryByText(/Replica s04/)).toBeNull();
    });

    it('preserves data and permits a read-only retry after a failed observation', async () => {
        authenticated();
        vi.mocked(inspectKindeCandidateReplicaRegistry).mockRejectedValueOnce(new Error('network'));
        render(<KindeAccountEntry candidateMode="preparation" />);
        const button = await screen.findByRole('button', { name: 'Consulta il registro' });
        fireEvent.click(button);
        await screen.findByRole('alert');
        expect(screen.queryByText(/Replica s04/)).toBeNull();
        fireEvent.click(button);
        await screen.findByText(/Replica s04/);
        expect(inspectKindeCandidateReplicaRegistry).toHaveBeenCalledTimes(2);
        expect(prepareKindeCandidateOwner).not.toHaveBeenCalled();
    });
});
