import { describe, expect, it, vi } from 'vitest';
import type { KindeGuestTransferReservationState } from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { LEGAL_VERSIONS } from '../../lib/legalVersions';
import { inspectKindeGuestTransferOAuthReturn } from '../../lib/auth/kindeCandidateGuestTransferPreflight';
import { cancelKindeGuestTransferSafely } from '../../lib/auth/kindeCandidateGuestTransferCancellation';
import { beginKindeGuestTransferOAuth } from '../../lib/auth/kindeCandidateGuestTransferStart';
import { KindeCandidateBoundaryError, readKindeCandidateAccess } from '../../lib/auth/kindeCandidateClient';
import { selectKindeGuestAccountModeCandidate } from '../../lib/auth/kindeCandidateGuestOwnerModeHandoff';
import { inspectKindeGuestReconciliationCandidate } from '../../lib/auth/kindeCandidateGuestReconciliationInspection';
import { registerGuestTransitionGateFixture, mount, candidateDialog, confirmAdultForRegistration, ISSUER, intent } from './KindeCandidateGuestTransitionGateFixture';

vi.mock('../../lib/auth/kindeCandidateGuestTransferStart', () => ({
    beginKindeGuestTransferOAuth: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferSource', () => ({
    inspectKindeGuestTransferSource: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferPreflight', () => ({
    inspectKindeGuestTransferOAuthReturn: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferIntent', () => ({
    inspectKindeGuestTransferReservation: vi.fn(),
 
}));

vi.mock('../../lib/auth/kindeCandidateGuestTransferRecovery', () => ({
    recoverKindeGuestTransferTabExplicitly: vi.fn(),
    retryOriginalKindeGuestRegistrationOAuth: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferCancellation', () => ({
    cancelKindeGuestTransferSafely: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateClient', async importOriginal => ({
    ...await importOriginal<typeof import('../../lib/auth/kindeCandidateClient')>(),
    readKindeCandidateAccess: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateConsent', () => ({
    acceptKindeCandidateInitialConsent: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferHandoff', () => ({
    inspectStagedKindeGuestHandoff: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferEscrowPreparation', () => ({
    prepareKindeGuestAccountEscrowCandidate: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestOwnerSwitchPreflight', () => ({
    inspectKindeGuestOwnerSwitchPreflight: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestOwnerModeHandoff', () => ({
    selectKindeGuestAccountModeCandidate: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestReconciliationInspection', () => ({
    inspectKindeGuestReconciliationCandidate: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateIdentity', () => ({
    readKindeCandidateIdentity: vi.fn(),
}));

let reservation: KindeGuestTransferReservationState;

describe('isolated candidate guest OAuth dialog (public gate unchanged)', () => {
    registerGuestTransitionGateFixture(
        () => reservation,
        value => { reservation = value; },
    );

    it('asks the guest for an invite code before any registration attempt', async () => {
        localStorage.removeItem('logbook_invite_entered');
        vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
        mount();
        await candidateDialog();
        expect(screen.queryByRole('button', { name: 'Crea un account' })).toBeNull();
        // Whoever already has an account learns that the code is not for them.
        expect(screen.getByText(/Per accedere, senza codice invito/)).toBeTruthy();
        fireEvent.change(screen.getByLabelText('Codice invito'), { target: { value: 'ABCD-EFGH-JKMN' } });
        fireEvent.click(screen.getByRole('button', { name: 'Continua' }));
        expect(await screen.findByRole('button', { name: 'Crea un account' })).toBeTruthy();
        expect(screen.queryByLabelText('Codice invito')).toBeNull();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
    });

    it('asks again when the server refuses the registration start', async () => {
        vi.mocked(beginKindeGuestTransferOAuth).mockImplementation(async () => {
            reservation = { kind: 'own-tab', intent, expired: false };
            throw new KindeCandidateBoundaryError(403);
        });
        mount();
        await candidateDialog();
        confirmAdultForRegistration();
        fireEvent.click(screen.getByRole('button', { name: 'Crea un account' }));
        expect(await screen.findByText(/Il codice non è più valido/)).toBeTruthy();
        expect(screen.getByLabelText('Codice invito')).toBeTruthy();
        // The hint is cleared by an effect after the message is on screen.
        await waitFor(() => expect(localStorage.getItem('logbook_invite_entered')).toBeNull());
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

    it('shows only evidence from an explicitly requested original guest comparison, never a merge action', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        mount();
        await candidateDialog();
        expect(inspectKindeGuestReconciliationCandidate).not.toHaveBeenCalled();
        expect(screen.queryByRole('status', { name: 'Confronto dati ospite e copia Kinde' })).toBeNull();
        fireEvent.click(screen.getByText('Confronto e recupero delle copie'));
        fireEvent.click(screen.getByRole('button', { name: 'Confronta le copie preparate (sola lettura)' }));
        expect(await screen.findByRole('status', { name: 'Confronto dati ospite e copia Kinde' })).toBeTruthy();
        expect(screen.getByText(/1 aggiunti/)).toBeTruthy();
        expect(screen.getByText(/1 rimosse/)).toBeTruthy();
        expect(screen.getByText(/Altre sezioni modificate: 2/)).toBeTruthy();
        expect(screen.getByText(/nessuna fusione automatica/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Passa all’account e porta con te i tuoi dati' })).toBeNull();
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });


    it('offers current D1 checkpoint only after a linked historical proof and never a recovery action', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        const historical = {
            kind: 'guest-business-comparison-observed' as const,
            guestCiphertextMatchesEscrow: false,
            comparison: {
                kind: 'business-different' as const, rootFieldsChanged: 0,
                workouts: { additions: 1, edits: 0, removals: 0 },
                nutritionDays: { additions: 0, edits: 0, removals: 0 },
                unclassifiedChanges: false,
            },
            localAccountComparison: null,
            historicalD1Readback: { d1Revision: 4, coverage: 'complete' as const },
        };
        vi.mocked(inspectKindeGuestReconciliationCandidate)
            .mockResolvedValueOnce(historical)
            .mockResolvedValueOnce({
                ...historical,
                currentD1Checkpoint: {
                    revision: 5, documentCount: 2, checkpointDigest: 'a'.repeat(64),
                    comparison: { kind: 'conflicts', independentGuestChanges: 0,
                        alreadyPresentInCloud: 0, conflictingGuestChanges: 1, causallyUncertainGuestChanges: 0 },
                },
            });
        mount();
        await candidateDialog();
        expect(screen.queryByRole('button', { name: /Verifica l’archivio D1 attuale/ })).toBeNull();
        fireEvent.click(screen.getByText('Confronto e recupero delle copie'));
        fireEvent.click(screen.getByRole('button', { name: 'Confronta le copie preparate (sola lettura)' }));
        const currentButton = await screen.findByRole('button', { name: /Verifica l’archivio D1 attuale/ });
        expect(vi.mocked(inspectKindeGuestReconciliationCandidate).mock.calls[0]?.[0]).toMatchObject({
            verifyCurrentD1Checkpoint: false,
        });
        fireEvent.click(currentButton);
        expect(await screen.findByText(/Archivio D1 autenticato: revisione 5/)).toBeTruthy();
        expect(screen.getByText(/in conflitto: 1/)).toBeTruthy();
        expect(vi.mocked(inspectKindeGuestReconciliationCandidate).mock.calls[1]?.[0]).toMatchObject({
            verifyCurrentD1Checkpoint: true,
        });
        expect(screen.queryByRole('button', { name: /unisci|recupera modifiche/i })).toBeNull();
    });
    it.each(['unchanged', 'replaced'] as const)('stages, resumes and selects account mode only through separate explicit actions (%s)', async scenario => {
        reservation = { kind: 'own-tab', intent, expired: false };
        const historical = {
            kind: 'guest-business-comparison-observed' as const,
            guestCiphertextMatchesEscrow: false,
            comparison: {
                kind: 'business-different' as const, rootFieldsChanged: 1,
                workouts: { additions: 0, edits: 0, removals: 0 },
                nutritionDays: { additions: 0, edits: 0, removals: 0 },
                unclassifiedChanges: false,
            },
            localAccountComparison: null,
            historicalD1Readback: { d1Revision: 4, coverage: 'complete' as const },
        };
        const currentD1Checkpoint = {
            revision: 5, documentCount: 2, checkpointDigest: 'a'.repeat(64),
            comparison: { kind: 'no-collisions' as const, independentGuestChanges: 1,
                alreadyPresentInCloud: 0, conflictingGuestChanges: 0, causallyUncertainGuestChanges: 0 },
        };
        const batch = { format: 1 as const, batchId: 'b'.repeat(32), baseRevision: 5, lastSeq: 2 };
        const replaced = scenario === 'replaced';
        const submitted = replaced ? { ...batch, batchId: 'c'.repeat(32), baseRevision: 6 } : batch;
        const verified = { ...submitted, receiptRevision: submitted.baseRevision + 1,
            verifiedRevision: submitted.baseRevision + 1 };
        const inspect = vi.mocked(inspectKindeGuestReconciliationCandidate)
            .mockResolvedValueOnce(historical)
            .mockResolvedValueOnce({ ...historical, currentD1Checkpoint })
            .mockResolvedValueOnce({ ...historical, reconciliationBatch: batch });
        if (replaced) inspect.mockResolvedValueOnce({ ...historical, reconciliationBatch: submitted });
        inspect.mockResolvedValueOnce({ ...historical, reconciliationBatch: verified, reconciliationReadbackCurrent: true })
            .mockResolvedValueOnce({ ...historical, reconciliationBatch: verified, accountModeSelected: true });
        const reload = vi.fn();
        mount(ISSUER, vi.fn(), reload);
        await candidateDialog();
        fireEvent.click(screen.getByText('Confronto e recupero delle copie'));
        fireEvent.click(screen.getByRole('button', { name: 'Confronta le copie preparate (sola lettura)' }));
        const verify = await screen.findByRole('button', { name: /Verifica l’archivio D1 attuale/ });
        expect(screen.queryByRole('button', { name: /Prepara le modifiche ospite/ })).toBeNull();
        fireEvent.click(verify);
        fireEvent.click(await screen.findByRole('button', { name: /Prepara le modifiche ospite/ }));
        expect(vi.mocked(inspectKindeGuestReconciliationCandidate).mock.calls[2]?.[0]).toMatchObject({
            verifyCurrentD1Checkpoint: true, stageForCheckpointDigest: currentD1Checkpoint.checkpointDigest,
        });
        const resume = await screen.findByRole('button', { name: /Riprendi la sincronizzazione delle modifiche/ });
        expect(screen.queryByRole('button', { name: /Continua nell’account dopo la verifica/ })).toBeNull();
        expect(reload).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(resume); });
        if (replaced) {
            expect(inspect).toHaveBeenCalledTimes(4);
            expect(screen.getByText(/Nessun nuovo invio D1 confermato/)).toBeTruthy();
            expect(screen.queryByRole('button', { name: /Continua nell’account dopo la verifica/ })).toBeNull();
            expect(reload).not.toHaveBeenCalled();
            fireEvent.click(screen.getByRole('button', { name: /Riprendi la sincronizzazione delle modifiche/ }));
        }
        const continueButton = await screen.findByRole('button', { name: /Continua nell’account dopo la verifica/ });
        expect(vi.mocked(inspectKindeGuestReconciliationCandidate).mock.calls[3]?.[0]).toMatchObject({
            resumeForBatchId: batch.batchId, verifyCurrentD1Checkpoint: false,
        });
        expect(inspect.mock.calls[3]?.[0].selectAccountAfterReadback).toBeUndefined();
        if (replaced) {
            expect(inspect.mock.calls[4]?.[0]).toMatchObject({
                resumeForBatchId: submitted.batchId, verifyCurrentD1Checkpoint: false,
            });
            expect(inspect.mock.calls[4]?.[0].selectAccountAfterReadback).toBeUndefined();
        }
        expect(reload).not.toHaveBeenCalled();
        fireEvent.click(continueButton);
        await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
        expect(inspect.mock.calls[replaced ? 5 : 4]?.[0]).toMatchObject({
            resumeForBatchId: submitted.batchId, selectAccountAfterReadback: true,
        });
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

    it('requires separate original-prefix preparation, submission and readback actions before reconciling late changes', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        const historical = {
            kind: 'guest-business-comparison-observed' as const,
            guestCiphertextMatchesEscrow: false,
            comparison: {
                kind: 'business-different' as const, rootFieldsChanged: 1,
                workouts: { additions: 0, edits: 0, removals: 0 },
                nutritionDays: { additions: 0, edits: 0, removals: 0 },
                unclassifiedChanges: false,
            },
            localAccountComparison: null,
            historicalD1Readback: { d1Revision: 4, coverage: 'prefix' as const },
        };
        const checkpoint = {
            revision: 4, documentCount: 8, checkpointDigest: 'a'.repeat(64),
            comparison: { kind: 'incomplete-original' as const, independentGuestChanges: 0,
                alreadyPresentInCloud: 0, conflictingGuestChanges: 0, causallyUncertainGuestChanges: 0 },
        };
        const batchId = 'c'.repeat(32);
        const inspect = vi.mocked(inspectKindeGuestReconciliationCandidate)
            .mockResolvedValueOnce({ ...historical, savedD1Checkpoint: checkpoint })
            .mockResolvedValueOnce({ ...historical, currentD1Checkpoint: { ...checkpoint, revision: 5 } })
            .mockResolvedValueOnce({ ...historical, currentD1Checkpoint: checkpoint, originalImportCanStage: true })
            .mockResolvedValueOnce({ ...historical, historicalD1Readback: undefined,
                originalImportRecovery: { kind: 'staged', batchId } })
            .mockResolvedValueOnce({ ...historical, historicalD1Readback: undefined,
                originalImportRecovery: { kind: 'verify' } })
            .mockResolvedValueOnce({ ...historical,
                historicalD1Readback: { d1Revision: 5, coverage: 'complete' },
                currentD1Checkpoint: { ...checkpoint, revision: 5,
                    comparison: { ...checkpoint.comparison, kind: 'no-collisions', independentGuestChanges: 1 } } });
        const reload = vi.fn();
        mount(ISSUER, vi.fn(), reload);
        await candidateDialog();
        fireEvent.click(screen.getByText('Confronto e recupero delle copie'));
        fireEvent.click(screen.getByRole('button', { name: 'Confronta le copie preparate (sola lettura)' }));
        await screen.findByText(/Ultima verifica D1 salvata/);
        const prepareName = 'Prepara il prossimo batch del trasferimento originale';
        const lateName = 'Prepara le modifiche ospite per la sincronizzazione';
        expect(screen.queryByRole('button', { name: prepareName })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Verifica l’archivio D1 attuale/ }));
        await screen.findByText(/Archivio D1 autenticato: revisione 5/);
        expect(screen.queryByRole('button', { name: prepareName })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Verifica l’archivio D1 attuale/ }));
        fireEvent.click(await screen.findByRole('button', { name: prepareName }));
        const submit = await screen.findByRole('button', { name: 'Invia il batch originale preparato' });
        expect(inspect).toHaveBeenCalledTimes(4);
        expect(inspect.mock.calls[3]?.[0]).toMatchObject({
            verifyCurrentD1Checkpoint: false, originalImportAction: { kind: 'stage', checkpointDigest: checkpoint.checkpointDigest },
        });
        expect(screen.queryByRole('button', { name: lateName })).toBeNull();
        expect(reload).not.toHaveBeenCalled();
        fireEvent.click(submit);
        const verify = await screen.findByRole('button', { name: 'Verifica il trasferimento originale dopo la ricevuta' });
        expect(inspect).toHaveBeenCalledTimes(5);
        expect(inspect.mock.calls[4]?.[0]).toMatchObject({ originalImportAction: { kind: 'resume', batchId } });
        expect(screen.queryByRole('button', { name: lateName })).toBeNull();
        fireEvent.click(verify);
        await screen.findByRole('button', { name: lateName });
        expect(inspect.mock.calls[5]?.[0]).toMatchObject({ originalImportAction: { kind: 'verify' } });
        expect(reload).not.toHaveBeenCalled();
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

    it('requires a current matching checkpoint before an equivalent archive can continue without sending', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        const historical = {
            kind: 'guest-business-comparison-observed' as const,
            guestCiphertextMatchesEscrow: false,
            comparison: {
                kind: 'business-identical' as const, rootFieldsChanged: 0,
                workouts: { additions: 0, edits: 0, removals: 0 },
                nutritionDays: { additions: 0, edits: 0, removals: 0 },
                unclassifiedChanges: false,
            },
            localAccountComparison: null,
            historicalD1Readback: { d1Revision: 4, coverage: 'complete' as const },
        };
        const checkpoint = {
            revision: 4, documentCount: 2, checkpointDigest: 'a'.repeat(64),
            comparison: { kind: 'no-collisions' as const, independentGuestChanges: 0,
                alreadyPresentInCloud: 0, conflictingGuestChanges: 0, causallyUncertainGuestChanges: 0 },
        };
        const observed = { ...historical, savedD1Checkpoint: checkpoint };
        vi.mocked(inspectKindeGuestReconciliationCandidate)
            .mockResolvedValueOnce(observed)
            .mockResolvedValueOnce({ ...historical, currentD1Checkpoint: { ...checkpoint, revision: 5 } })
            .mockResolvedValueOnce({ ...historical, currentD1Checkpoint: checkpoint })
            .mockResolvedValueOnce({ ...historical, currentD1Checkpoint: checkpoint, accountModeSelected: true });
        const reload = vi.fn();
        mount(ISSUER, vi.fn(), reload);
        await candidateDialog();
        const continueName = 'Continua nell’account senza nuovi invii';
        fireEvent.click(screen.getByText('Confronto e recupero delle copie'));
        fireEvent.click(screen.getByRole('button', { name: 'Confronta le copie preparate (sola lettura)' }));
        await screen.findByText(/Ultima verifica D1 salvata/);
        expect(screen.queryByRole('button', { name: continueName })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Verifica l’archivio D1 attuale/ }));
        await screen.findByText(/Archivio D1 autenticato: revisione 5/);
        expect(screen.queryByRole('button', { name: continueName })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Verifica l’archivio D1 attuale/ }));
        const proceed = await screen.findByRole('button', { name: continueName });
        expect(screen.queryByRole('button', { name: /Prepara le modifiche ospite/ })).toBeNull();
        expect(reload).not.toHaveBeenCalled();
        fireEvent.click(proceed);
        await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
        const args = vi.mocked(inspectKindeGuestReconciliationCandidate).mock.calls[3]?.[0];
        expect(args).toMatchObject({
            verifyCurrentD1Checkpoint: true, selectEquivalentForCheckpointDigest: checkpoint.checkpointDigest,
        });
        expect(args?.stageForCheckpointDigest).toBeUndefined();
        expect(args?.resumeForBatchId).toBeUndefined();
        expect(args?.selectAccountAfterReadback).toBeUndefined();
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

    it('labels local collisions as diagnostic, never as recovered D1 changes', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        vi.mocked(inspectKindeGuestReconciliationCandidate).mockResolvedValueOnce({
            kind: 'guest-business-comparison-observed',
            guestCiphertextMatchesEscrow: false,
            comparison: {
                kind: 'business-different', rootFieldsChanged: 0,
                workouts: { additions: 1, edits: 1, removals: 0 },
                nutritionDays: { additions: 0, edits: 0, removals: 0 },
                unclassifiedChanges: false,
            },
            localAccountComparison: {
                kind: 'local-conflicts', independentGuestChanges: 1,
                alreadyPresentLocally: 0, conflictingGuestChanges: 1,
            },
        });
        mount();
        await candidateDialog();
        fireEvent.click(screen.getByText('Confronto e recupero delle copie'));
        fireEvent.click(screen.getByRole('button', { name: 'Confronta le copie preparate (sola lettura)' }));
        expect(await screen.findByText(/Confronto con la copia locale dell’account/)).toBeTruthy();
        expect(screen.getByText(/in conflitto: /)).toBeTruthy();
        expect(screen.getByText(/non verifica la copia D1/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: /unisci|recupera modifiche/i })).toBeNull();
    });

    it('invalidates an old comparison on a new tab-focus lease', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        mount();
        await candidateDialog();
        fireEvent.click(screen.getByText('Confronto e recupero delle copie'));
        fireEvent.click(screen.getByRole('button', { name: 'Confronta le copie preparate (sola lettura)' }));
        expect(await screen.findByRole('status', { name: 'Confronto dati ospite e copia Kinde' })).toBeTruthy();
        window.dispatchEvent(new Event('focus'));
        await waitFor(() => expect(screen.queryByRole('status', {
            name: 'Confronto dati ospite e copia Kinde',
        })).toBeNull());
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
    });

    it('offers the candidate mode pivot only after explicit account consent, escrow and copy verification', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        const uid = 'k_' + 'A'.repeat(43);
        vi.mocked(inspectKindeGuestTransferOAuthReturn).mockResolvedValue({
            kind: 'oauth-return-observed', reservationId: intent.id,
            principal: { uid, fenceEpoch: 1, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({
            kind: 'consent-confirmed',
            principal: { uid, fenceEpoch: 1, healthConsentRevision: 1 },
            legalConsent: { hasAcceptedTerms: true, hasAcceptedHealthData: true,
                privacyVersion: LEGAL_VERSIONS.privacy, termsVersion: LEGAL_VERSIONS.terms,
                acceptedAt: new Date().toISOString() },
        });
        const onClose = vi.fn();
        const reload = vi.fn();
        mount(ISSUER, onClose, reload);
        await candidateDialog();
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
                        expect(await screen.findByRole('button', {
            name: 'Passa all’account e porta con te i tuoi dati',
        })).toBeTruthy();
        expect(selectKindeGuestAccountModeCandidate).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', {
            name: 'Passa all’account e porta con te i tuoi dati',
        }));
        await waitFor(() => {
            expect(selectKindeGuestAccountModeCandidate).toHaveBeenCalledTimes(1);
            expect(reload).toHaveBeenCalledTimes(1);
        });
        expect(screen.getByText(/Le copie sono conservate/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: /Annulla in sicurezza/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Torna alla modalità locale' })).toBeNull();
        await act(async () => { window.dispatchEvent(new Event('storage')); });
        expect(screen.getByRole('button', { name: 'Ricarica per continuare nell’account' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Ricarica per continuare nell’account' }));
        expect(reload).toHaveBeenCalledTimes(2);
        expect(onClose).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

    it('keeps the original guest controls when the account mode pivot fails', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        const uid = 'k_' + 'A'.repeat(43);
        vi.mocked(inspectKindeGuestTransferOAuthReturn).mockResolvedValue({
            kind: 'oauth-return-observed', reservationId: intent.id,
            principal: { uid, fenceEpoch: 1, healthConsentRevision: 1 },
        });
        vi.mocked(readKindeCandidateAccess).mockResolvedValue({
            kind: 'consent-confirmed',
            principal: { uid, fenceEpoch: 1, healthConsentRevision: 1 },
            legalConsent: { hasAcceptedTerms: true, hasAcceptedHealthData: true,
                privacyVersion: LEGAL_VERSIONS.privacy, termsVersion: LEGAL_VERSIONS.terms,
                acceptedAt: new Date().toISOString() },
        });
        vi.mocked(selectKindeGuestAccountModeCandidate).mockRejectedValueOnce(new Error('Old guest tab changed'));
        const reload = vi.fn();
        mount(ISSUER, vi.fn(), reload);
        await candidateDialog();
                                fireEvent.click(await screen.findByRole('button', { name: 'Passa all’account e porta con te i tuoi dati' }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Torna alla modalità locale' })).toBeTruthy();
        expect(reload).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferSafely).not.toHaveBeenCalled();
    });

});
