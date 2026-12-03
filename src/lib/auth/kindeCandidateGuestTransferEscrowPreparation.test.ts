import { beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareKindeGuestAccountEscrowCandidate } from './kindeCandidateGuestTransferEscrowPreparation';
import {
    inspectKindeGuestTransferReservation,
    readKindeGuestTransferIntentForOwnTab,
    revalidateKindeGuestTransferIntent,
} from './kindeCandidateGuestTransferIntent';
import { inspectKindeGuestTransferSource } from './kindeCandidateGuestTransferSource';
import {
    inspectStagedKindeGuestHandoff, stageKindeGuestTransferHandoff,
} from './kindeCandidateGuestTransferHandoff';
import { stageKindeGuestAccountEscrow } from './kindeCandidateGuestTransferAccountEscrow';

vi.mock('./kindeCandidateGuestTransferIntent', () => ({
    inspectKindeGuestTransferReservation: vi.fn(),
    readKindeGuestTransferIntentForOwnTab: vi.fn(),
    revalidateKindeGuestTransferIntent: vi.fn(),
}));
vi.mock('./kindeCandidateGuestTransferSource', () => ({
    inspectKindeGuestTransferSource: vi.fn(),
}));
vi.mock('./kindeCandidateGuestTransferHandoff', () => ({
    inspectStagedKindeGuestHandoff: vi.fn(),
    stageKindeGuestTransferHandoff: vi.fn(),
}));
vi.mock('./kindeCandidateGuestTransferAccountEscrow', () => ({
    stageKindeGuestAccountEscrow: vi.fn(),
}));

const intent = {
    version: 1, id: 'a'.repeat(32), mode: 'register', startedAt: Date.now(),
    source: { guestGeneration: 'c'.repeat(32), sourceRevision: 7,
        vaultEpoch: 'd'.repeat(32), guestConsentMarker: null },
} as const;
const source = { kind: 'source-observed' as const, witness: intent.source, data: {} };
const marker = {
    intentId: intent.id, guestGeneration: intent.source.guestGeneration,
    sourceRevision: intent.source.sourceRevision,
    vaultEpoch: intent.source.vaultEpoch,
    guestConsentMarker: intent.source.guestConsentMarker,
    targetUid: 'k_' + 'A'.repeat(43),
};
const escrow = { uid: marker.targetUid, handoff: marker };

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(readKindeGuestTransferIntentForOwnTab).mockReturnValue(intent as never);
    vi.mocked(inspectKindeGuestTransferReservation).mockReturnValue({
        kind: 'own-tab', intent, expired: false,
    } as never);
    vi.mocked(inspectKindeGuestTransferSource).mockResolvedValue(source as never);
    vi.mocked(stageKindeGuestTransferHandoff).mockResolvedValue(marker as never);
    vi.mocked(stageKindeGuestAccountEscrow).mockResolvedValue(escrow as never);
    vi.mocked(inspectStagedKindeGuestHandoff).mockResolvedValue({
        kind: 'staged', source: 'intact', record: marker,
    } as never);
});

describe('guest-side escrow preparation candidate', () => {
    it('prepares marker once, then preserves account ciphertext without changing owner', async () => {
        vi.mocked(inspectStagedKindeGuestHandoff)
            .mockResolvedValueOnce({ kind: 'absent' })
            .mockResolvedValueOnce({ kind: 'staged', source: 'intact', record: marker } as never);
        await expect(prepareKindeGuestAccountEscrowCandidate({
            stillCurrent: () => true,
        })).resolves.toBe('account-escrow-preserved');
        expect(inspectKindeGuestTransferSource).toHaveBeenCalledTimes(1);
        expect(revalidateKindeGuestTransferIntent).toHaveBeenCalledWith(
            intent, source, expect.any(Function),
        );
        expect(stageKindeGuestTransferHandoff).toHaveBeenCalledWith({
            intent, source, stillCurrent: expect.any(Function),
            send: expect.any(Function), browserCookies: expect.any(Function),
        });
        expect(stageKindeGuestAccountEscrow).toHaveBeenCalledTimes(1);
    });

    it('recovers the original marker after a crash without recreating it', async () => {
        await expect(prepareKindeGuestAccountEscrowCandidate({
            stillCurrent: () => true,
        })).resolves.toBe('account-escrow-preserved');
        expect(inspectKindeGuestTransferSource).not.toHaveBeenCalled();
        expect(stageKindeGuestTransferHandoff).not.toHaveBeenCalled();
        expect(stageKindeGuestAccountEscrow).toHaveBeenCalledTimes(1);
    });

    it('rejects an expired, foreign-tab or login-mode reservation before encryption', async () => {
        for (const state of [
            { kind: 'own-tab', intent, expired: true },
            { kind: 'other-tab', intent, expired: false },
            { kind: 'own-tab', intent: { ...intent, mode: 'login' }, expired: false },
        ]) {
            vi.mocked(inspectKindeGuestTransferReservation).mockReturnValue(state as never);
            await expect(prepareKindeGuestAccountEscrowCandidate({
                stillCurrent: () => true,
            })).rejects.toThrow();
        }
        expect(stageKindeGuestTransferHandoff).not.toHaveBeenCalled();
        expect(stageKindeGuestAccountEscrow).not.toHaveBeenCalled();
    });

    it('does not continue when source changed after a partial guest marker', async () => {
        vi.mocked(inspectStagedKindeGuestHandoff).mockResolvedValueOnce({
            kind: 'staged', source: 'changed-requires-new-choice', record: marker,
        } as never);
        await expect(prepareKindeGuestAccountEscrowCandidate({
            stillCurrent: () => true,
        })).rejects.toThrow();
        expect(stageKindeGuestTransferHandoff).not.toHaveBeenCalled();
        expect(stageKindeGuestAccountEscrow).not.toHaveBeenCalled();
    });

    it('refuses to confirm a success if the source changed after escrow staging', async () => {
        vi.mocked(inspectStagedKindeGuestHandoff)
            .mockResolvedValueOnce({ kind: 'staged', source: 'intact', record: marker } as never)
            .mockResolvedValueOnce({
                kind: 'staged', source: 'changed-requires-new-choice', record: marker,
            } as never);
        await expect(prepareKindeGuestAccountEscrowCandidate({
            stillCurrent: () => true,
        })).rejects.toThrow();
        expect(stageKindeGuestAccountEscrow).toHaveBeenCalledTimes(1);
    });
});
