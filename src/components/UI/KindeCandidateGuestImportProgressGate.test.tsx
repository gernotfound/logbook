import 'fake-indexeddb/auto';
import { clear, get, set } from 'idb-keyval';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { KindeCandidateGuestImportProgressGate } from './KindeCandidateGuestImportProgressGate';
import { runKindeGuestImportD1Candidate } from '../../lib/auth/kindeCandidateGuestTransferD1Orchestrator';
import { stageKindeGuestAccountBusinessImport } from '../../lib/auth/kindeCandidateGuestTransferAccountEscrow';
import {
    finalizeKindeGuestEmptyRegistrationCandidate,
    inspectKindeGuestEmptyRegistrationLocal,
} from '../../lib/auth/kindeCandidateGuestEmptyRegistration';
import {
    finalizeKindeGuestImportCandidate, inspectKindeGuestImportCompletionLocal,
} from '../../lib/auth/kindeCandidateGuestTransferCompletion';
import { isVaultUnlocked, unlockVaultForOwner } from '../../lib/sync/secureArchiveSession';
import { readLocal } from '../../lib/sync/localArchiveBootstrap';
import { guestKindeAccountEscrowStorageKey } from '../../lib/sync/guestKindeAccountEscrowRecord';
import { LocalCiphertextError } from '../../lib/sync/secureArchiveCipher';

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

const UID = 'k_' + 'A'.repeat(43);
const OWNER = 'user:' + UID;
const ESCROW_KEY = guestKindeAccountEscrowStorageKey(OWNER);
const GUEST_KEY = 'logbook:v2:guest';
const getSession = () => ({
    view: {
        phase: 'consent-confirmed' as const,
        generation: 1,
        principal: { uid: UID, fenceEpoch: 1, healthConsentRevision: 1, emailVerified: true },
    },
    prepareCandidateArchive: vi.fn().mockResolvedValue({
        kind: 'candidate-observed', checkpointRevision: 3, replicaOutcome: 'already-active',
    }),
});

function mount(session = getSession()) {
    render(<KindeCandidateGuestImportProgressGate
        session={session as unknown as ReturnType<typeof useKindeAccountSession>}
        management={<p>Gestione diritti account</p>}>
        <p>Editor fitness account</p>
    </KindeCandidateGuestImportProgressGate>);
}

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
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

describe('Kinde candidate guest D1 progress gate', () => {
    it('finishes a new registration after a data-free guest visit without staging business or inventing D1 receipts', async () => {
        const guest = 'tlb-sealed:v1:original-guest-unchanged';
        const escrow = 'tlb-sealed:v1:empty-source-escrow';
        await set(GUEST_KEY, guest);
        await set(ESCROW_KEY, escrow);
        vi.mocked(finalizeKindeGuestEmptyRegistrationCandidate)
            .mockResolvedValue('empty-guest-registration-verified');
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(finalizeKindeGuestEmptyRegistrationCandidate).toHaveBeenCalledTimes(1);
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
        expect(finalizeKindeGuestImportCandidate).not.toHaveBeenCalled();
        expect(await get(GUEST_KEY)).toBe(guest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
    });

    it('recovers the separately authenticated no-import marker after a reload', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
        await set(ESCROW_KEY, 'tlb-sealed:v1:original-empty-escrow');
        await set('logbook:v2:' + OWNER, 'tlb-sealed:v1:account-archive');
        vi.mocked(inspectKindeGuestEmptyRegistrationLocal).mockResolvedValue({
            format: 1, uid: UID, intentId: 'a'.repeat(32), sourceDigest: 'b'.repeat(64),
            guestGeneration: 'c'.repeat(32), guestCiphertextDigest: 'd'.repeat(64),
            consentRevision: 1, fenceEpoch: 1, verifiedAt: new Date().toISOString(),
        });
        mount();
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(inspectKindeGuestEmptyRegistrationLocal).toHaveBeenCalledTimes(1);
        expect(inspectKindeGuestImportCompletionLocal).not.toHaveBeenCalled();
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
    });

    it('keeps the editor locked when empty guest verification fails', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:original-guest');
        await set(ESCROW_KEY, 'tlb-sealed:v1:empty-escrow');
        vi.mocked(finalizeKindeGuestEmptyRegistrationCandidate).mockRejectedValue(
            new Error('D1 historical journal is not pristine'));
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
        expect(await get(GUEST_KEY)).toBeDefined();
    });

    it('does not contact D1 or block an account with no escrow', async () => {
        mount();
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
    });

    it.each(['unfinished import', 'completed import'] as const)(
        'blocks an orphan %s without guest escrow or ciphertext', async kind => {
            const ownerBytes = 'tlb-sealed:v1:account-import-preserved';
            await set('logbook:v2:' + OWNER, ownerBytes);
            vi.mocked(readLocal).mockResolvedValue({
                owner: OWNER,
                guestKindeImport: { intentId: 'original-guest' },
                ...(kind === 'completed import'
                    ? { guestKindeCompletion: { intentId: 'original-guest' } } : {}),
            } as unknown as Awaited<ReturnType<typeof readLocal>>);
            mount();
            expect(await screen.findByText(/Non posso verificare lo stato/)).toBeTruthy();
            expect(screen.queryByText('Editor fitness account')).toBeNull();
            expect(await get('logbook:v2:' + OWNER)).toBe(ownerBytes);
            expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
            expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
            expect(unlockVaultForOwner).toHaveBeenCalledOnce();
        },
    );

    it('does not open a no-import registration if its original sealed escrow is missing', async () => {
        const ownerBytes = 'tlb-sealed:v1:empty-registration-account';
        await set('logbook:v2:' + OWNER, ownerBytes);
        vi.mocked(readLocal).mockResolvedValue({
            owner: OWNER,
            guestKindeEmptyRegistration: {
                format: 1, uid: UID, intentId: 'a'.repeat(32),
                sourceDigest: 'b'.repeat(64), guestGeneration: 'c'.repeat(32),
                guestCiphertextDigest: 'd'.repeat(64), consentRevision: 1,
                fenceEpoch: 1, verifiedAt: new Date().toISOString(),
            },
        } as unknown as Awaited<ReturnType<typeof readLocal>>);
        mount();
        expect(await screen.findByText(/Non posso verificare lo stato/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get('logbook:v2:' + OWNER)).toBe(ownerBytes);
        expect(inspectKindeGuestEmptyRegistrationLocal).not.toHaveBeenCalled();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
    });

    it('accepts a verified ordinary account without escrow and does not rotate its unlocked vault', async () => {
        await set('logbook:v2:' + OWNER, 'tlb-sealed:v1:ordinary-account');
        vi.mocked(readLocal).mockResolvedValue({
            owner: OWNER,
        } as unknown as Awaited<ReturnType<typeof readLocal>>);
        vi.mocked(isVaultUnlocked).mockReturnValue(true);
        mount();
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(unlockVaultForOwner).not.toHaveBeenCalled();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
        window.dispatchEvent(new Event('focus'));
        expect(screen.getByText('Editor fitness account')).toBeTruthy();
        expect(readLocal).toHaveBeenCalledTimes(1);
        expect(unlockVaultForOwner).not.toHaveBeenCalled();
    });

    it('fails closed on unreadable owner bytes without creating a fresh account', async () => {
        const original = 'tlb-sealed:v1:unreadable-owner';
        await set('logbook:v2:' + OWNER, original);
        vi.mocked(readLocal).mockRejectedValueOnce(new Error('Corrupt authenticated envelope'));
        mount();
        expect(await screen.findByText(/Non posso verificare lo stato/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get('logbook:v2:' + OWNER)).toBe(original);
        expect(unlockVaultForOwner).toHaveBeenCalledOnce();
    });

    it('does not open account editors over orphan guest ciphertext even if its reservation was lost', async () => {
        await set(GUEST_KEY, 'tlb-sealed:v1:orphan-guest-no-intent');
        mount();
        expect(await screen.findByText(/Sul dispositivo esiste ancora un archivio ospite/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
        expect(await get(GUEST_KEY)).toBe('tlb-sealed:v1:orphan-guest-no-intent');
    });

    it('blocks account editors if a guest reservation survived without an account escrow', async () => {
        localStorage.setItem('logbook:v2:guest:kinde-transfer-intent', 'guest-attempt');
        mount();
        expect(await screen.findByText(/La preparazione ospite è ancora in sospeso/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
    });

    it('opens the account only after finalization persists a complete D1 readback', async () => {
        const originalGuest = 'tlb-sealed:v1:guest-retained';
        const escrow = 'tlb-sealed:v1:account-escrow';
        await set(GUEST_KEY, originalGuest);
        await set(ESCROW_KEY, escrow);
        const session = getSession();
        mount(session);
        expect(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' })).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(session.prepareCandidateArchive).toHaveBeenCalledWith({ drainPendingJournal: false });
        expect(stageKindeGuestAccountBusinessImport).toHaveBeenCalledTimes(1);
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledWith({
            expected: { uid: UID, fenceEpoch: 1, healthConsentRevision: 1 },
            stillCurrent: expect.any(Function),
            onProgress: expect.any(Function),
        });
        expect(await get(GUEST_KEY)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
        expect(finalizeKindeGuestImportCandidate).toHaveBeenCalledWith({
            expected: { uid: UID, fenceEpoch: 1, healthConsentRevision: 1 },
            stillCurrent: expect.any(Function),
        });
    });

    it('keeps the original copies on ambiguous remote failure and offers explicit retry', async () => {
        await set(ESCROW_KEY, 'tlb-sealed:v1:retained');
        vi.mocked(runKindeGuestImportD1Candidate).mockRejectedValueOnce(new Error('offline'));
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(await get(ESCROW_KEY)).toBe('tlb-sealed:v1:retained');
        expect(screen.queryByText(/Ricevute e rilettura completa Cloudflare confermate/)).toBeNull();
        expect(screen.getByRole('button', { name: 'Riprendi e verifica su Cloudflare' })).toBeTruthy();
    });

    it('continues a verified D1 prefix automatically and finalizes only after full readback', async () => {
        const originalGuest = 'tlb-sealed:v1:guest-retained';
        const escrow = 'tlb-sealed:v1:account-escrow';
        await set(GUEST_KEY, originalGuest);
        await set(ESCROW_KEY, escrow);
        vi.mocked(runKindeGuestImportD1Candidate)
            .mockResolvedValueOnce({
                kind: 'account-prefix-confirmed-guest-intact',
                revision: 3, confirmedDocumentCount: 2,
                remainingDocumentCount: 1, remainingBatchCount: 1,
            }).mockResolvedValueOnce({
                kind: 'account-readback-confirmed-guest-intact',
                revision: 4, documentCount: 3,
            });
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(2);
        expect(await get(GUEST_KEY)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
        expect(screen.getByText('Editor fitness account')).toBeTruthy();
    });

    it('bounds automatic continuation to eight confirmed prefixes and requires another explicit run', async () => {
        const escrow = 'tlb-sealed:v1:large-account-escrow';
        const guest = 'tlb-sealed:v1:large-guest';
        await set(GUEST_KEY, guest);
        await set(ESCROW_KEY, escrow);
        let round = 0;
        vi.mocked(runKindeGuestImportD1Candidate).mockImplementation(async () => {
            round += 1;
            return {
                kind: 'account-prefix-confirmed-guest-intact',
                revision: round + 2, confirmedDocumentCount: round,
                remainingDocumentCount: 12 - round, remainingBatchCount: 12 - round,
            };
        });
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        expect(await screen.findByText(/Verificati 8 documenti/)).toBeTruthy();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(8);
        expect(screen.getByRole('button', { name: 'Riprendi e verifica su Cloudflare' })).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(GUEST_KEY)).toBe(guest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
    });

    it('refuses to spin when a subsequent prefix does not advance its D1 revision', async () => {
        await set(ESCROW_KEY, 'tlb-sealed:v1:retained');
        vi.mocked(runKindeGuestImportD1Candidate).mockResolvedValue({
            kind: 'account-prefix-confirmed-guest-intact',
            revision: 3, confirmedDocumentCount: 2,
            remainingDocumentCount: 3, remainingBatchCount: 2,
        });
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        expect(await screen.findByText(/È necessaria una riconciliazione/)).toBeTruthy();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(2);
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(ESCROW_KEY)).toBe('tlb-sealed:v1:retained');
    });

    it('stops automatic continuation after a lost response and preserves original ciphertext', async () => {
        const guest = 'tlb-sealed:v1:guest-not-deleted';
        const escrow = 'tlb-sealed:v1:account-not-deleted';
        await set(GUEST_KEY, guest);
        await set(ESCROW_KEY, escrow);
        vi.mocked(runKindeGuestImportD1Candidate)
            .mockResolvedValueOnce({
                kind: 'account-prefix-confirmed-guest-intact',
                revision: 3, confirmedDocumentCount: 2,
                remainingDocumentCount: 1, remainingBatchCount: 1,
            })
            .mockRejectedValueOnce(new Error('Lost D1 receipt'));
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(2);
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(GUEST_KEY)).toBe(guest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
    });

    it('does not continue a stale prefix after the tab loses its foreground lease', async () => {
        const guest = 'tlb-sealed:v1:original-guest';
        const escrow = 'tlb-sealed:v1:original-escrow';
        await set(GUEST_KEY, guest);
        await set(ESCROW_KEY, escrow);
        let release!: (result: Awaited<ReturnType<typeof runKindeGuestImportD1Candidate>>) => void;
        vi.mocked(runKindeGuestImportD1Candidate).mockImplementationOnce(
            () => new Promise<Awaited<ReturnType<typeof runKindeGuestImportD1Candidate>>>(
                resolve => { release = resolve; },
            ),
        );
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        await waitFor(() => expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(1));
        window.dispatchEvent(new Event('focus'));
        await act(async () => {
            release({
                kind: 'account-prefix-confirmed-guest-intact',
                revision: 3, confirmedDocumentCount: 2,
                remainingDocumentCount: 1, remainingBatchCount: 1,
            });
        });
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(1);
        expect(screen.queryByText(/Verificati 2 documenti/)).toBeNull();
        expect(screen.getByRole('button', { name: 'Riprendi e verifica su Cloudflare' })
            .hasAttribute('disabled')).toBe(false);
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(GUEST_KEY)).toBe(guest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
    });

    it('resumes an already imported account without generic account bootstrap or duplicate import', async () => {
        await set(ESCROW_KEY, 'tlb-sealed:v1:retained');
        await set('logbook:v2:' + OWNER, 'tlb-sealed:v1:account');
        vi.mocked(readLocal).mockResolvedValue({
            guestKindeImport: { intentId: 'original' },
        } as unknown as Awaited<ReturnType<typeof readLocal>>);
        const session = getSession();
        mount(session);
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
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
            fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
            expect(await screen.findByText(/Verificati 8 documenti/)).toBeTruthy();
            (eventName === 'visibilitychange' ? document : window).dispatchEvent(new Event(eventName));
            expect(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' })).toBeTruthy();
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

    it('blocks another send when a genuine D1 batch ACK is saved but the guest source changes before readback', async () => {
        const originalGuest = 'tlb-sealed:v1:guest-changed-after-ack';
        const sealedEscrow = 'tlb-sealed:v1:original-ciphertext-escrow';
        await set(GUEST_KEY, originalGuest);
        await set(ESCROW_KEY, sealedEscrow);
        vi.mocked(runKindeGuestImportD1Candidate).mockResolvedValueOnce({
            kind: 'account-batch-acknowledged-guest-diverged',
        });
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        expect(await screen.findByText(/La copia ospite è cambiata/)).toBeTruthy();
        expect(screen.getByText(/rilettura completa/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Riprendi e verifica su Cloudflare' })).toBeNull();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(1);
        expect(finalizeKindeGuestImportCandidate).not.toHaveBeenCalled();
        expect(await get(GUEST_KEY)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(sealedEscrow);
    });

    it('does not offer another D1 import when the encrypted guest is missing or corrupted after ACK', async () => {
        const originalGuest = 'tlb-sealed:v1:guest-unreadable';
        const sealedEscrow = 'tlb-sealed:v1:escrow-unchanged';
        const accountBytes = 'tlb-sealed:v1:account-ack-unchanged';
        await set(GUEST_KEY, originalGuest);
        await set(ESCROW_KEY, sealedEscrow);
        await set('logbook:v2:' + OWNER, accountBytes);
        vi.mocked(readLocal).mockResolvedValue({
            owner: OWNER, guestKindeImport: { intentId: 'original-guest-intent' },
        } as unknown as Awaited<ReturnType<typeof readLocal>>);
        vi.mocked(runKindeGuestImportD1Candidate).mockRejectedValueOnce(new LocalCiphertextError());
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        expect(await screen.findByText(/Non posso verificare lo stato/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Riprendi e verifica su Cloudflare' })).toBeNull();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(1);
        expect(finalizeKindeGuestImportCandidate).not.toHaveBeenCalled();
        expect(await get(GUEST_KEY)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(sealedEscrow);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
    });

    it('keeps guest and account copies intact, with retry disabled when guest consent cannot be confirmed after D1 ACK', async () => {
        const originalGuest = 'tlb-sealed:v1:guest-retained-after-withdrawal';
        const sealedEscrow = 'tlb-sealed:v1:original-guest-owner-escrow';
        const accountBytes = 'tlb-sealed:v1:account-ack-retained';
        await set(GUEST_KEY, originalGuest);
        await set(ESCROW_KEY, sealedEscrow);
        await set('logbook:v2:' + OWNER, accountBytes);
        vi.mocked(readLocal).mockResolvedValue({
            owner: OWNER, guestKindeImport: { intentId: 'original-guest-intent' },
        } as unknown as Awaited<ReturnType<typeof readLocal>>);
        vi.mocked(runKindeGuestImportD1Candidate).mockResolvedValueOnce({
            kind: 'guest-source-consent-unavailable',
        });
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        expect(await screen.findByText(/consenso sanitario della modalità ospite/)).toBeTruthy();
        expect(screen.queryByText(/La copia ospite è cambiata/)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Riprendi e verifica su Cloudflare' })).toBeNull();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(1);
        expect(finalizeKindeGuestImportCandidate).not.toHaveBeenCalled();
        expect(await get(GUEST_KEY)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(sealedEscrow);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
    });

    it('blocks automatic re-send when the guest changed after an authenticated D1 prefix', async () => {
        const guest = 'tlb-sealed:v1:guest-changed-after-prefix';
        const escrow = 'tlb-sealed:v1:original-guest-copy';
        await set(GUEST_KEY, guest);
        await set(ESCROW_KEY, escrow);
        vi.mocked(runKindeGuestImportD1Candidate).mockResolvedValueOnce({
            kind: 'account-prefix-confirmed-guest-diverged', revision: 4,
            confirmedDocumentCount: 3, remainingDocumentCount: 4,
            remainingBatchCount: 1,
        });
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        expect(await screen.findByText(/La copia ospite è cambiata/)).toBeTruthy();
        expect(screen.getByText(/3 documenti/)).toBeTruthy();
        expect(screen.getByText(/4 non verificati/)).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Riprendi e verifica su Cloudflare' })).toBeNull();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(GUEST_KEY)).toBe(guest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
        expect(finalizeKindeGuestImportCandidate).not.toHaveBeenCalled();
    });

    it('reports the complete D1 proof for the original escrow without claiming late guest edits were imported', async () => {
        const guest = 'tlb-sealed:v1:guest-resealed-after-ack';
        const escrow = 'tlb-sealed:v1:escrow-original-account-owned';
        await set(GUEST_KEY, guest);
        await set(ESCROW_KEY, escrow);
        vi.mocked(runKindeGuestImportD1Candidate).mockResolvedValueOnce({
            kind: 'account-readback-confirmed-guest-diverged', revision: 6,
            documentCount: 11,
        });
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        expect(await screen.findByText(/rilettura cifrata completa su Cloudflare/)).toBeTruthy();
        expect(screen.getByText(/11 documenti della copia originale/)).toBeTruthy();
        expect(screen.getByText(/modifiche successive/)).toBeTruthy();
        expect(screen.queryByText(/rilettura completa non è ancora dimostrata/)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Riprendi e verifica su Cloudflare' })).toBeNull();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(1);
        expect(finalizeKindeGuestImportCandidate).not.toHaveBeenCalled();
        expect(await get(GUEST_KEY)).toBe(guest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
    });

    it('holds the account editor closed if durable D1 finalization is not verified', async () => {
        const guest = 'tlb-sealed:v1:preserved-guest';
        await set(GUEST_KEY, guest);
        await set(ESCROW_KEY, 'tlb-sealed:v1:preserved-escrow');
        vi.mocked(finalizeKindeGuestImportCandidate)
            .mockResolvedValueOnce({ kind: 'account-import-not-finalized' });
        mount();
        fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        expect(await screen.findByText(/È necessaria una riconciliazione/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(await get(GUEST_KEY)).toBe(guest);
    });

    it('fails closed on an invalid account escrow rather than exposing the fitness editor', async () => {
        await set(ESCROW_KEY, { invalid: true });
        mount();
        expect(await screen.findByText(/Non posso verificare lo stato/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
    });
});
