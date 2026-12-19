import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { get, set } from 'idb-keyval';
import { screen, waitFor } from '@testing-library/react';
import { runKindeGuestImportD1Candidate } from '../../lib/auth/kindeCandidateGuestTransferD1Orchestrator';
import { stageKindeGuestAccountBusinessImport } from '../../lib/auth/kindeCandidateGuestTransferAccountEscrow';
import { finalizeKindeGuestImportCandidate, inspectKindeGuestImportCompletionLocal } from '../../lib/auth/kindeCandidateGuestTransferCompletion';
import { readLocal } from '../../lib/sync/localArchiveBootstrap';
import { registerGuestImportProgressFixture, UID, OWNER, ESCROW_KEY, getSession, mount } from './KindeCandidateGuestImportProgressFixture';

vi.mock('../../lib/auth/kindeCandidateGuestTransferD1Orchestrator', () => ({
    runKindeGuestImportD1Candidate: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestEmptyRegistration', () => ({
    finalizeKindeGuestEmptyRegistrationCandidate: vi.fn(),
    inspectKindeGuestEmptyRegistrationLocal: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferAccountEscrow', () => ({
    stageKindeGuestAccountBusinessImport: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferCompletion', () => ({
    finalizeKindeGuestImportCandidate: vi.fn(),
    inspectKindeGuestImportCompletionLocal: vi.fn(),
}));
vi.mock('../../lib/sync/secureArchiveSession', () => ({
    unlockVaultForOwner: vi.fn(),
    isVaultUnlocked: vi.fn(),
}));
vi.mock('../../lib/sync/localArchiveBootstrap', () => ({
    readLocal: vi.fn(),
}));

vi.mock('../../lib/auth/accountFitnessProtocol', () => ({ ACCOUNT_FITNESS_PROTOCOL: 3 }));
vi.mock('../../lib/sync/guestKindeAccountEscrowRepository', () => ({
    readGuestKindeAccountEscrow: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferredCopyRetirement', () => ({
    retireTransferredGuestCopyAfterVerifiedImport: vi.fn(),
}));

registerGuestImportProgressFixture();

describe('Kinde candidate guest D1 progress gate', () => {
    it('resumes an already imported account without generic account bootstrap or duplicate import', async () => {
        await set(ESCROW_KEY, 'tlb-sealed:v1:retained');
        await set('logbook:v2:' + OWNER, 'tlb-sealed:v1:account');
        vi.mocked(readLocal).mockResolvedValue({
            guestKindeImport: { intentId: 'original' },
        } as unknown as Awaited<ReturnType<typeof readLocal>>);
        const session = getSession();
        mount(session);
        await waitFor(() => expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(1));
        expect(session.prepareCandidateArchive).not.toHaveBeenCalled();
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
    });

    it.each(['focus', 'visibilitychange'] as const)(
        'invalidates an earlier partial D1 prefix on %s without automatic delivery', async eventName => {
            await set(ESCROW_KEY, 'tlb-sealed:v1:retained');
            let round = 0;
            vi.mocked(runKindeGuestImportD1Candidate).mockImplementation(async () => {
                round += 1;
                return {
                    kind: 'account-prefix-confirmed-guest-intact',
                    revision: 2 + round, confirmedDocumentCount: round,
                    remainingDocumentCount: 12 - round, remainingBatchCount: 12 - round,
                };
            });
            mount();
                expect(await screen.findByText(/Verificati 8 documenti/)).toBeTruthy();
            (eventName === 'visibilitychange' ? document : window).dispatchEvent(new Event(eventName));
            expect(await screen.findByRole('button', { name: 'Riprendi il trasferimento' })).toBeTruthy();
            expect(screen.queryByText(/Verificati 8 documenti/)).toBeNull();
            expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(8);
            expect(finalizeKindeGuestImportCandidate).not.toHaveBeenCalled();
            expect(await get(ESCROW_KEY)).toBe('tlb-sealed:v1:retained');
    });

    it('recognizes authenticated completion after reload without another D1 write', async () => {
        await set(ESCROW_KEY, 'tlb-sealed:v1:escrow-retained');
        await set('logbook:v2:' + OWNER, 'tlb-sealed:v1:account-retained');
        vi.mocked(inspectKindeGuestImportCompletionLocal).mockResolvedValueOnce({
            format: 1, uid: UID, intentId: 'f'.repeat(32),
            sourceDigest: 'a'.repeat(64), guestGeneration: 'c'.repeat(32),
            guestCiphertextDigest: 'b'.repeat(64), consentRevision: 1,
            fenceEpoch: 1, batchId: 'batch-id-1234567', d1Revision: 4, lastSeq: 10,
            documentCount: 3, verifiedAt: new Date().toISOString(),
        });
        mount();
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
        expect(finalizeKindeGuestImportCandidate).not.toHaveBeenCalled();
    });

    it.each(['focus', 'pageshow', 'storage'] as const)(
        'does not rotate an active completed-account vault on %s', async eventName => {
            await set(ESCROW_KEY, 'tlb-sealed:v1:original-escrow');
            await set('logbook:v2:' + OWNER, 'tlb-sealed:v1:account-completed');
            vi.mocked(inspectKindeGuestImportCompletionLocal).mockResolvedValue({
                format: 1, uid: UID, intentId: 'f'.repeat(32),
                sourceDigest: 'a'.repeat(64), guestGeneration: 'c'.repeat(32),
                guestCiphertextDigest: 'b'.repeat(64), consentRevision: 1,
                fenceEpoch: 1, batchId: 'batch-id-1234567', d1Revision: 4, lastSeq: 10,
                documentCount: 3, verifiedAt: new Date().toISOString(),
            });
            mount();
            expect(await screen.findByText('Editor fitness account')).toBeTruthy();
            window.dispatchEvent(new Event(eventName));
            expect(screen.getByText('Editor fitness account')).toBeTruthy();
            expect(inspectKindeGuestImportCompletionLocal).toHaveBeenCalledTimes(1);
            expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
        },
    );

});
