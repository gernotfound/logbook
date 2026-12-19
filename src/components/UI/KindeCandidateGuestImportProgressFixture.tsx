import 'fake-indexeddb/auto';
import { clear } from 'idb-keyval';
import { afterEach, beforeEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { KindeCandidateGuestImportProgressGate } from './KindeCandidateGuestImportProgressGate';
import { runKindeGuestImportD1Candidate } from '../../lib/auth/kindeCandidateGuestTransferD1Orchestrator';
import { stageKindeGuestAccountBusinessImport } from '../../lib/auth/kindeCandidateGuestTransferAccountEscrow';
import { finalizeKindeGuestEmptyRegistrationCandidate, inspectKindeGuestEmptyRegistrationLocal } from '../../lib/auth/kindeCandidateGuestEmptyRegistration';
import { finalizeKindeGuestImportCandidate, inspectKindeGuestImportCompletionLocal } from '../../lib/auth/kindeCandidateGuestTransferCompletion';
import { isVaultUnlocked, unlockVaultForOwner } from '../../lib/sync/secureArchiveSession';
import { readLocal } from '../../lib/sync/localArchiveBootstrap';
import { guestKindeAccountEscrowStorageKey } from '../../lib/sync/guestKindeAccountEscrowRecord';
import { readGuestKindeAccountEscrow } from '../../lib/sync/guestKindeAccountEscrowRepository';
import { retireTransferredGuestCopyAfterVerifiedImport } from '../../lib/auth/kindeCandidateGuestTransferredCopyRetirement';

export const UID = 'k_' + 'A'.repeat(43);
export const OWNER = 'user:' + UID;
export const ESCROW_KEY = guestKindeAccountEscrowStorageKey(OWNER);
export const GUEST_KEY = 'logbook:v2:guest';
export const getSession = () => ({
    view: {
        phase: 'consent-confirmed' as const,
        generation: 1,
        principal: { uid: UID, fenceEpoch: 1, healthConsentRevision: 1, emailVerified: true },
    },
    prepareCandidateArchive: vi.fn().mockResolvedValue({
        kind: 'candidate-observed', checkpointRevision: 3, replicaOutcome: 'already-active',
    }),
});

export function mount(session = getSession(), reloadDocument?: () => void, ordinaryEntry = false) {
    render(<KindeCandidateGuestImportProgressGate
        session={session as unknown as ReturnType<typeof useKindeAccountSession>}
        reloadDocument={reloadDocument}
        ordinaryEntry={ordinaryEntry}
        management={<p>Gestione diritti account</p>}>
        <p>Editor fitness account</p>
    </KindeCandidateGuestImportProgressGate>);
}

export function registerGuestImportProgressFixture() {
    beforeEach(async () => {
    // Clear queued one-time return values as well as calls. A previous test's
    // unconsumed D1 receipt/error must never determine the next test's result.
    vi.resetAllMocks();
    await clear();
    localStorage.clear();
    localStorage.setItem('logbook_is_guest', 'false');
    vi.mocked(isVaultUnlocked).mockReturnValue(false);
    vi.mocked(readLocal).mockResolvedValue(undefined);
    vi.mocked(stageKindeGuestAccountBusinessImport).mockResolvedValue('staged-locally');
    vi.mocked(finalizeKindeGuestEmptyRegistrationCandidate).mockResolvedValue('business-import-required');
    vi.mocked(inspectKindeGuestEmptyRegistrationLocal).mockResolvedValue(null);
    vi.mocked(finalizeKindeGuestImportCandidate).mockResolvedValue({
        kind: 'account-import-finalized-guest-preserved', documentCount: 3,
    });
    vi.mocked(inspectKindeGuestImportCompletionLocal).mockResolvedValue(null);
    vi.mocked(runKindeGuestImportD1Candidate).mockResolvedValue({
        kind: 'account-readback-confirmed-guest-intact',
        revision: 4, documentCount: 3,
    });
    vi.mocked(unlockVaultForOwner).mockImplementation(async () => ({
        isCurrent: () => true, release: vi.fn(),
    } as Awaited<ReturnType<typeof unlockVaultForOwner>>));
    vi.mocked(readGuestKindeAccountEscrow).mockResolvedValue({
        uid: UID, guestCiphertextDigest: 'd'.repeat(64),
    } as Awaited<ReturnType<typeof readGuestKindeAccountEscrow>>);
    vi.mocked(retireTransferredGuestCopyAfterVerifiedImport).mockResolvedValue('guest-copy-retired');
});
    afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});
}
