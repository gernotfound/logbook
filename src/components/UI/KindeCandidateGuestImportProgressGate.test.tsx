import 'fake-indexeddb/auto';
import { clear, get, set } from 'idb-keyval';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { KindeCandidateGuestImportProgressGate } from './KindeCandidateGuestImportProgressGate';
import { runKindeGuestImportD1Candidate } from '../../lib/auth/kindeCandidateGuestTransferD1Orchestrator';
import { stageKindeGuestAccountBusinessImport } from '../../lib/auth/kindeCandidateGuestTransferAccountEscrow';
import { unlockVaultForOwner } from '../../lib/sync/secureArchiveSession';
import { readLocal } from '../../lib/sync/localArchiveBootstrap';
import { guestKindeAccountEscrowStorageKey } from '../../lib/sync/guestKindeAccountEscrowRecord';

vi.mock('../../lib/auth/kindeCandidateGuestTransferD1Orchestrator', () => ({
    runKindeGuestImportD1Candidate: vi.fn(),
}));
vi.mock('../../lib/auth/kindeCandidateGuestTransferAccountEscrow', () => ({
    stageKindeGuestAccountBusinessImport: vi.fn(),
}));
vi.mock('../../lib/sync/secureArchiveSession', () => ({
    unlockVaultForOwner: vi.fn(),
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
    await clear();
    localStorage.clear();
    localStorage.setItem('logbook_is_guest', 'false');
    vi.mocked(stageKindeGuestAccountBusinessImport).mockResolvedValue('staged-locally');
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
    it('does not contact D1 or block an account with no escrow', async () => {
        mount();
        expect(await screen.findByText('Editor fitness account')).toBeTruthy();
        expect(stageKindeGuestAccountBusinessImport).not.toHaveBeenCalled();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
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

    it('keeps fitness closed while escrow is present and confirms only complete D1 readback', async () => {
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
        expect(await screen.findByText(/Ricevute e rilettura completa Cloudflare confermate/)).toBeTruthy();
        expect(session.prepareCandidateArchive).toHaveBeenCalledWith({ drainPendingJournal: false });
        expect(stageKindeGuestAccountBusinessImport).toHaveBeenCalledTimes(1);
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledWith({
            expected: { uid: UID, fenceEpoch: 1, healthConsentRevision: 1 },
            stillCurrent: expect.any(Function),
            onProgress: expect.any(Function),
        });
        expect(await get(GUEST_KEY)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(escrow);
        expect(screen.queryByText('Editor fitness account')).toBeNull();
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

    it('does not turn a verified prefix into full completion and resumes explicitly', async () => {
        await set(ESCROW_KEY, 'tlb-sealed:v1:retained');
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
        expect(await screen.findByText(/Verificati 2 documenti/)).toBeTruthy();
        expect(screen.queryByText(/Ricevute e rilettura completa Cloudflare confermate/)).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
        expect(await screen.findByText(/Ricevute e rilettura completa Cloudflare confermate/)).toBeTruthy();
        expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(2);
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
        'invalidates an earlier D1 completion on %s without automatic delivery', async eventName => {
            await set(ESCROW_KEY, 'tlb-sealed:v1:retained');
            mount();
            fireEvent.click(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' }));
            expect(await screen.findByText(/Ricevute e rilettura completa Cloudflare confermate/)).toBeTruthy();
            (eventName === 'visibilitychange' ? document : window).dispatchEvent(new Event(eventName));
            expect(await screen.findByRole('button', { name: 'Riprendi e verifica su Cloudflare' })).toBeTruthy();
            expect(screen.queryByText(/Ricevute e rilettura completa Cloudflare confermate/)).toBeNull();
            expect(runKindeGuestImportD1Candidate).toHaveBeenCalledTimes(1);
            expect(await get(ESCROW_KEY)).toBe('tlb-sealed:v1:retained');
    });

    it('fails closed on an invalid account escrow rather than exposing the fitness editor', async () => {
        await set(ESCROW_KEY, { invalid: true });
        mount();
        expect(await screen.findByText(/Non posso verificare lo stato/)).toBeTruthy();
        expect(screen.queryByText('Editor fitness account')).toBeNull();
        expect(runKindeGuestImportD1Candidate).not.toHaveBeenCalled();
    });
});
