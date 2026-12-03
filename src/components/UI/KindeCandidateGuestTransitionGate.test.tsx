import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KindeGuestTransferSource } from '../../lib/auth/kindeCandidateGuestTransferSource';
import type {
    KindeGuestTransferIntent, KindeGuestTransferReservationState,
} from '../../lib/auth/kindeCandidateGuestTransferIntent';
import { GuestKindeTransitionGate } from './AppGuestAccess';
import { beginKindeGuestTransferOAuth } from '../../lib/auth/kindeCandidateGuestTransferStart';
import { inspectKindeGuestTransferSource } from '../../lib/auth/kindeCandidateGuestTransferSource';
import { inspectKindeGuestTransferOAuthReturn } from '../../lib/auth/kindeCandidateGuestTransferPreflight';
import {
    inspectKindeGuestTransferReservation,
    cancelKindeGuestTransferIntent,
    abandonKindeGuestTransferIntentExplicitly,
} from '../../lib/auth/kindeCandidateGuestTransferIntent';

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
    cancelKindeGuestTransferIntent: vi.fn(),
    abandonKindeGuestTransferIntentExplicitly: vi.fn(),
}));

const ISSUER = 'https://kinde.example';
const intent: KindeGuestTransferIntent = {
    version: 1, id: 'a'.repeat(32), mode: 'register', startedAt: Date.now(),
    source: {
        guestGeneration: 'c'.repeat(32), sourceRevision: 7,
        vaultEpoch: 'd'.repeat(32), guestConsentMarker: null,
    },
};
const source: KindeGuestTransferSource = {
    kind: 'source-observed',
    witness: intent.source,
    data: {} as KindeGuestTransferSource['data'],
};
let reservation: KindeGuestTransferReservationState;

const mount = (issuerOrigin: string | null = ISSUER, onClose = vi.fn()) => {
    const props = issuerOrigin === null ? {} : { candidateIssuerOrigin: issuerOrigin };
    return {
        onClose,
        ...render(<GuestKindeTransitionGate onClose={onClose} {...props} />),
    };
};
const candidateDialog = () => screen.findByRole('dialog', { name: 'Accesso Kinde per archivio locale' });

describe('isolated candidate guest OAuth dialog (public gate unchanged)', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        reservation = { kind: 'absent' };
        vi.mocked(inspectKindeGuestTransferReservation).mockImplementation(() => reservation);
        vi.mocked(inspectKindeGuestTransferSource).mockResolvedValue(source);
        vi.mocked(beginKindeGuestTransferOAuth).mockImplementation(async () => {
            reservation = { kind: 'own-tab', intent, expired: false };
        });
        vi.mocked(inspectKindeGuestTransferOAuthReturn).mockResolvedValue({
            kind: 'oauth-return-observed', reservationId: intent.id,
            principal: { uid: 'k_' + 'A'.repeat(43), fenceEpoch: 1, healthConsentRevision: 0 },
        });
        vi.mocked(cancelKindeGuestTransferIntent).mockImplementation(async () => {
            reservation = { kind: 'absent' };
        });
        vi.mocked(abandonKindeGuestTransferIntentExplicitly).mockImplementation(async () => {
            reservation = { kind: 'absent' };
        });
    });

    it('never mounts the candidate without an explicitly configured trusted issuer', () => {
        mount(null);
        expect(screen.getByRole('dialog', { name: 'Passaggio a Kinde non disponibile' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Crea un account' })).toBeNull();
        expect(inspectKindeGuestTransferReservation).not.toHaveBeenCalled();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
    });

    it('offers guest registration only, not a login that imports into an existing account', async () => {
        mount();
        await candidateDialog();
        expect(screen.queryByRole('button', { name: /Accedi con Kinde/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /Registrati con Kinde/ })).toBeNull();
        expect(screen.getByText(/Se Kinde riconosce un account già usato/)).toBeTruthy();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Crea un account' }));
        await waitFor(() => {
            expect(beginKindeGuestTransferOAuth).toHaveBeenCalledTimes(1);
            expect(screen.getByRole('button', { name: 'Verifica il ritorno da Kinde' })).toBeTruthy();
        });
        const [args] = vi.mocked(beginKindeGuestTransferOAuth).mock.calls[0];
        expect(args).toMatchObject({ source, mode: 'register', issuerOrigin: ISSUER });
        expect(args.stillCurrent()).toBe(true);
        expect(inspectKindeGuestTransferOAuthReturn).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferIntent).not.toHaveBeenCalled();
    });

    it('requires an explicit return check and never displays an owner grant or an ACK', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        mount();
        await candidateDialog();
        expect(inspectKindeGuestTransferOAuthReturn).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Verifica il ritorno da Kinde' }));
        expect(await screen.findByText(/Sessione Kinde e ritorno OAuth verificati/)).toBeTruthy();
        expect(inspectKindeGuestTransferOAuthReturn).toHaveBeenCalledTimes(1);
        const [args] = vi.mocked(inspectKindeGuestTransferOAuthReturn).mock.calls[0];
        expect(args.stillCurrent()).toBe(true);
        expect(screen.getByText(/Il trasferimento dei progressi non è ancora abilitato/)).toBeTruthy();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
    });

    it('keeps an ambiguous OAuth request recoverable instead of auto-retrying or clearing data', async () => {
        vi.mocked(beginKindeGuestTransferOAuth).mockImplementationOnce(async () => {
            reservation = { kind: 'own-tab', intent, expired: false };
            throw new Error('lost network response');
        });
        mount();
        await candidateDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Crea un account' }));
        expect(await screen.findByText(/Operazione non confermata/)).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Annulla il tentativo corrente' })).toBeTruthy();
        expect(beginKindeGuestTransferOAuth).toHaveBeenCalledTimes(1);
        expect(cancelKindeGuestTransferIntent).not.toHaveBeenCalled();
    });

    it('never resumes another tab implicitly and requires explicit abandonment', async () => {
        reservation = { kind: 'other-tab', intent, expired: false };
        mount();
        await candidateDialog();
        expect(screen.queryByRole('button', { name: 'Verifica il ritorno da Kinde' })).toBeNull();
        expect(screen.getByText(/tentativo associato a un’altra scheda/)).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Abbandona il tentativo di un’altra scheda' }));
        await waitFor(() => expect(abandonKindeGuestTransferIntentExplicitly).toHaveBeenCalledTimes(1));
        expect(abandonKindeGuestTransferIntentExplicitly).toHaveBeenCalledWith(
            intent.id, expect.any(Function),
        );
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
        expect(cancelKindeGuestTransferIntent).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Crea un account' })).toBeTruthy();
    });

    it('does not verify an expired intent, but permits explicit safe cancellation', async () => {
        reservation = { kind: 'own-tab', intent, expired: true };
        mount();
        await candidateDialog();
        expect(screen.queryByRole('button', { name: 'Verifica il ritorno da Kinde' })).toBeNull();
        expect(screen.getByText(/La prenotazione non è più valida/)).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Annulla il tentativo corrente' }));
        await waitFor(() => expect(cancelKindeGuestTransferIntent).toHaveBeenCalledWith(intent.id));
        expect(inspectKindeGuestTransferOAuthReturn).not.toHaveBeenCalled();
        expect(beginKindeGuestTransferOAuth).not.toHaveBeenCalled();
    });

    it('fails closed on unreadable storage, leaving the guest screen available to close', async () => {
        vi.mocked(inspectKindeGuestTransferReservation).mockImplementation(() => {
            throw new Error('Corrupt envelope');
        });
        const { onClose } = mount();
        await candidateDialog();
        expect(screen.getByRole('alert').textContent).toContain('I progressi locali rimangono conservati');
        expect(screen.queryByRole('button', { name: 'Crea un account' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Annulla il tentativo corrente' })).toBeNull();
        expect(inspectKindeGuestTransferSource).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Torna alla modalità locale' }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('a change in another tab clears the visible OAuth attestation without new HTTP I/O', async () => {
        reservation = { kind: 'own-tab', intent, expired: false };
        mount();
        await candidateDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Verifica il ritorno da Kinde' }));
        await screen.findByText(/Sessione Kinde e ritorno OAuth verificati/);
        reservation = { kind: 'own-tab', intent, expired: true };
        await act(async () => { window.dispatchEvent(new Event('storage')); });
        expect(screen.queryByText(/Sessione Kinde e ritorno OAuth verificati/)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Verifica il ritorno da Kinde' })).toBeNull();
        expect(inspectKindeGuestTransferOAuthReturn).toHaveBeenCalledTimes(1);
    });

    it('a pageshow restore invalidates an in-flight redirect without dropping the guest', async () => {
        let capturedCurrent: (() => boolean) | null = null;
        let release!: () => void;
        vi.mocked(beginKindeGuestTransferOAuth).mockImplementationOnce(async args => {
            capturedCurrent = args.stillCurrent;
            await new Promise<void>(resolve => { release = resolve; });
            if (!args.stillCurrent()) throw new Error('restore superseded action');
        });
        mount();
        await candidateDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Crea un account' }));
        await waitFor(() => expect(capturedCurrent).not.toBeNull());
        expect(capturedCurrent!()).toBe(true);
        await act(async () => { window.dispatchEvent(new Event('pageshow')); });
        expect(capturedCurrent!()).toBe(false);
        await act(async () => { release(); });
        expect(await screen.findByRole('button', { name: 'Crea un account' })).toBeTruthy();
        expect(beginKindeGuestTransferOAuth).toHaveBeenCalledTimes(1);
    });

    it('closing the modal invalidates an in-flight action before navigation', async () => {
        let capturedCurrent: (() => boolean) | null = null;
        let release!: () => void;
        vi.mocked(beginKindeGuestTransferOAuth).mockImplementationOnce(async args => {
            capturedCurrent = args.stillCurrent;
            await new Promise<void>(resolve => { release = resolve; });
            if (!args.stillCurrent()) throw new Error('closed');
        });
        const { onClose } = mount();
        await candidateDialog();
        fireEvent.click(screen.getByRole('button', { name: 'Crea un account' }));
        await waitFor(() => expect(capturedCurrent).not.toBeNull());
        expect(capturedCurrent!()).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: 'Torna alla modalità locale' }));
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(capturedCurrent!()).toBe(false);
        await act(async () => { release(); });
        expect(beginKindeGuestTransferOAuth).toHaveBeenCalledTimes(1);
    });
});
