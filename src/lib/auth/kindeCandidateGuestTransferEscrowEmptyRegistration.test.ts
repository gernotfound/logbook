import 'fake-indexeddb/auto';
import { get } from 'idb-keyval';
import { describe, expect, it } from 'vitest';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { initializeLocal, readLocal } from '../sync/localArchiveBootstrap';
import { finalizeKindeGuestEmptyRegistrationCandidate, inspectKindeGuestEmptyRegistrationLocal } from './kindeCandidateGuestEmptyRegistration';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { unlockVaultForOwner } from '../sync/secureArchiveSession';
import { emptyRegistrationForEscrow } from '../sync/guestKindeEmptyRegistrationRecord';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { stageKindeGuestAccountEscrow, retireKindeGuestAccountEscrowExplicitly } from './kindeCandidateGuestTransferAccountEscrow';
import { registerKindeGuestEscrowFixture, UID, OWNER, ESCROW_KEY, cookie, guestKey, principal, mockedAccess, stageGuestMarker, emptyGuestBusinessFixture, escrowRequest, preparedGuestD1Batch } from './kindeCandidateGuestTransferAccountEscrowFixture';

registerKindeGuestEscrowFixture();

describe('empty guest → Kinde: no-import candidate (genuine boundary fixtures)', () => {
    async function prepareNoBusinessGuest() {
        await emptyGuestBusinessFixture();
        return preparedGuestD1Batch({ skipBusinessImport: true, skipBatchStage: true });
    }

    it('authenticates empty guest + clean D1 and saves an independent marker, not a receipt', async () => {
        const f = await prepareNoBusinessGuest();
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        const result = await finalizeKindeGuestEmptyRegistrationCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(result).toBe('empty-guest-registration-verified');
        const ownerVault = await unlockVaultForOwner(OWNER);
        try {
            const local = (await readLocal(OWNER))!;
            expect(local.guestKindeEmptyRegistration).toMatchObject({
                uid: UID, intentId: f.escrow.handoff.intentId,
                sourceDigest: f.escrow.handoff.sourceDigest,
                guestCiphertextDigest: f.escrow.guestCiphertextDigest,
            });
            expect(local.guestKindeImport).toBeUndefined();
            expect(local.guestKindeD1Acknowledgement).toBeUndefined();
            expect(local.guestKindeCompletion).toBeUndefined();
            expect(local.pending).toEqual([]);
            expect(local.actorSeq).toBe(0);
        } finally { ownerVault.release(); }
        expect(await inspectKindeGuestEmptyRegistrationLocal({
            expected: principal, stillCurrent: () => true,
        })).toMatchObject({
            intentId: f.escrow.handoff.intentId,
        });
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        expect(f.controlRead).toHaveBeenCalledTimes(2);
        expect(f.commit).not.toHaveBeenCalled();
        expect(f.receipt).not.toHaveBeenCalled();
    });

    it('resumes an already sealed empty registration without another D1 control read', async () => {
        const f = await prepareNoBusinessGuest();
        const request = () => ({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(await finalizeKindeGuestEmptyRegistrationCandidate(request()))
            .toBe('empty-guest-registration-verified');
        const copy = await get('logbook:v2:' + OWNER);
        f.controlRead.mockClear();
        expect(await finalizeKindeGuestEmptyRegistrationCandidate(request()))
            .toBe('empty-guest-registration-verified');
        expect(await get('logbook:v2:' + OWNER)).toBe(copy);
        expect(f.controlRead).not.toHaveBeenCalled();
        expect(f.commit).not.toHaveBeenCalled();
    });

    it('does not retire the source escrow if the owner vault already holds a no-import registration marker', async () => {
        await emptyGuestBusinessFixture();
        const intent = await stageGuestMarker();
        const staged = await stageKindeGuestAccountEscrow(escrowRequest());
        const accountGrant = await createAndMigrateVault(OWNER);
        try {
            await initializeLocal(OWNER, UserDataSchema.parse({}) as UserData);
            await updateArchiveRecord<LocalEnvelope>(OWNER, record => {
                if (!record) throw new Error('Account vault missing');
                return { ...record,
                    guestKindeEmptyRegistration: emptyRegistrationForEscrow(staged) };
            });
        } finally { accountGrant.release(); }
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        await expect(retireKindeGuestAccountEscrowExplicitly({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow(/Registrazione guest già confermata/);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        expect((await readLocal('guest'))?.guestKindeHandoff?.intentId).toBe(intent.id);
    });

    it('fails closed on a previously used D1 replica even when no business is visible', async () => {
        const f = await prepareNoBusinessGuest();
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        f.controlRead.mockResolvedValue({
            ...f.control,
            replicas: { s00: { ...f.control.replicas.s00, lastSeq: 1 } },
        });
        await expect(finalizeKindeGuestEmptyRegistrationCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        const ownerVault = await unlockVaultForOwner(OWNER);
        try {
            expect((await readLocal(OWNER))?.guestKindeEmptyRegistration).toBeUndefined();
        } finally { ownerVault.release(); }
        expect(f.commit).not.toHaveBeenCalled();
    });

    it('rejects a dirty account journal instead of treating it as pristine', async () => {
        const f = await prepareNoBusinessGuest();
        const originalGuest = await get(guestKey);
        const ownerVault = await unlockVaultForOwner(OWNER);
        try {
            await updateArchiveRecord<LocalEnvelope>(OWNER, raw => {
                if (!raw) throw new Error('Missing account');
                return { ...raw, actorSeq: 1, clock: { s00: 1 }, revision: raw.revision + 1 };
            });
        } finally { ownerVault.release(); }
        await expect(finalizeKindeGuestEmptyRegistrationCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(await get(guestKey)).toBe(originalGuest);
        expect(f.controlRead).not.toHaveBeenCalled();
    });
});
