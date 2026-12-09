import 'fake-indexeddb/auto';
import { get } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { initializeLocal, readLocal } from '../sync/localArchiveBootstrap';
import { cancelKindeGuestTransferSafely } from './kindeCandidateGuestTransferCancellation';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { importRecordForEscrow } from '../sync/guestKindeAccountImportRecord';
import { updateArchiveRecord, GuestKindeTransferFrozenError } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { retireStagedKindeGuestHandoffExplicitly } from './kindeCandidateGuestTransferHandoff';
import { stageKindeGuestAccountEscrow, retireKindeGuestAccountEscrowExplicitly } from './kindeCandidateGuestTransferAccountEscrow';
import { registerKindeGuestEscrowFixture, OWNER, ESCROW_KEY, cookie, guestKey, seed, mockedAccess, stageGuestMarker, escrowRequest } from './kindeCandidateGuestTransferAccountEscrowFixture';

registerKindeGuestEscrowFixture();

describe('guest→Kinde escrow: cancellation and source preservation (candidate only)', () => {
    it('freezes guest edits while handoff exists and rejects a withdrawn guest consent', async () => {
        await stageGuestMarker();
        const retained = await get(guestKey);
        await expect(updateArchiveRecord<LocalEnvelope>('guest', record => {
            if (!record) throw new Error('Missing guest');
            return { ...record, data: { ...record.data,
                profile: { ...record.data.profile, height: '190' } } };
        })).rejects.toBeInstanceOf(GuestKindeTransferFrozenError);
        expect(await get(guestKey)).toBe(retained);
        expect(await get(ESCROW_KEY)).toBeUndefined();
        // Independent local consent withdrawal remains possible while sealed.
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        await expect(stageKindeGuestAccountEscrow(escrowRequest())).rejects.toThrow();
        expect(await get(guestKey)).toBe(retained);
        expect(await get(ESCROW_KEY)).toBeUndefined();
    });

    it('does not retire the guest marker while account ciphertext is present', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const original = await get(ESCROW_KEY);
        const guestBefore = await get(guestKey);
        await expect(retireStagedKindeGuestHandoffExplicitly(intent.id))
            .rejects.toThrow(/Escrow cifrato Kinde ancora presente/);
        expect(await get(ESCROW_KEY)).toBe(original);
        expect(await get(guestKey)).toBe(guestBefore);
    });

    it('explicitly cancels account ciphertext first, then guest marker, preserving business', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        await expect(retireKindeGuestAccountEscrowExplicitly({
            intentId: 'f'.repeat(32), stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(await get(ESCROW_KEY)).toBeDefined();
        await retireKindeGuestAccountEscrowExplicitly({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(await get(ESCROW_KEY)).toBeUndefined();
        await retireStagedKindeGuestHandoffExplicitly(intent.id);
        const local = await readLocal('guest');
        expect(local?.data).toEqual(seed());
        expect(local?.guestKindeHandoff).toBeUndefined();
        expect(local?.pending).toEqual([]);
        expect(localStorage.getItem('logbook_is_guest')).toBe('true');
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
    });

    it('cancels a staged guest handoff before account consent when no escrow exists', async () => {
        const intent = await stageGuestMarker();
        const original = await get(guestKey);
        const offline = vi.fn<typeof fetch>().mockRejectedValue(new Error('Kinde unavailable'));
        const inaccessibleCookies = vi.fn(() => { throw new Error('No account cookie'); });
        await cancelKindeGuestTransferSafely({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: inaccessibleCookies, send: offline,
        });
        expect(offline).not.toHaveBeenCalled();
        expect(inaccessibleCookies).not.toHaveBeenCalled();
        expect((await readLocal('guest'))?.data).toEqual(seed());
        expect((await readLocal('guest'))?.guestKindeHandoff).toBeUndefined();
        expect(await get(guestKey)).not.toBe(original);
        expect(await get(ESCROW_KEY)).toBeUndefined();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
    });

    it('never bypasses account consent when an escrow ciphertext already exists', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        const inaccessible = vi.fn<typeof fetch>().mockRejectedValue(new Error('Kinde unavailable'));
        await expect(cancelKindeGuestTransferSafely({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: cookie, send: inaccessible,
        })).rejects.toThrow();
        expect(inaccessible).toHaveBeenCalled();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).not.toBeNull();
    });

    it('cancels the prepared transfer in escrow-marker-intent order, preserving guest', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        await cancelKindeGuestTransferSafely({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(await get(ESCROW_KEY)).toBeUndefined();
        expect((await readLocal('guest'))?.guestKindeHandoff).toBeUndefined();
        expect((await readLocal('guest'))?.data).toEqual(seed());
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
    });

    it('resumes cancellation after an interrupted escrow-only retirement', async () => {
        const intent = await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        await retireKindeGuestAccountEscrowExplicitly({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect((await readLocal('guest'))?.guestKindeHandoff).toBeDefined();
        await cancelKindeGuestTransferSafely({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect((await readLocal('guest'))?.guestKindeHandoff).toBeUndefined();
        expect(localStorage.getItem('logbook:v2:guest:kinde-transfer-intent')).toBeNull();
        expect((await readLocal('guest'))?.data).toEqual(seed());
    });

    it('blocks escrow cancellation after the first local account import witness', async () => {
        const intent = await stageGuestMarker();
        const staged = await stageKindeGuestAccountEscrow(escrowRequest());
        const accountGrant = await createAndMigrateVault(OWNER);
        try {
            await initializeLocal(OWNER, UserDataSchema.parse({}) as UserData);
            await updateArchiveRecord<LocalEnvelope>(OWNER, record => {
                if (!record) throw new Error('Account vault missing');
                return { ...record, guestKindeImport: importRecordForEscrow(staged) };
            });
        } finally { accountGrant.release(); }
        const original = await get(ESCROW_KEY);
        await expect(retireKindeGuestAccountEscrowExplicitly({
            intentId: intent.id, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow(/già importati localmente/);
        expect(await get(ESCROW_KEY)).toBe(original);
        expect((await readLocal('guest'))?.guestKindeHandoff?.intentId).toBe(intent.id);
    });

});
