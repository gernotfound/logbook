import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { get, set } from 'idb-keyval';
import { LEGAL_VERSIONS } from '../legalVersions';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { initializeLocal, readLocal } from '../sync/localArchiveBootstrap';
import { inspectKindeGuestReconciliationCandidate } from './kindeCandidateGuestReconciliationInspection';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { unlockVaultForOwner, requireUnlockedLocalKey } from '../sync/secureArchiveSession';
import { sealLocalJson } from '../sync/secureArchiveCipher';
import { importRecordForEscrow } from '../sync/guestKindeAccountImportRecord';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { stageKindeGuestAccountEscrow } from './kindeCandidateGuestTransferAccountEscrow';
import { registerKindeGuestEscrowFixture, OWNER, ESCROW_KEY, cookie, guestKey, seed, signedConsent, mockedAccess, stageGuestMarker, escrowRequest } from './kindeCandidateGuestTransferAccountEscrowFixture';

registerKindeGuestEscrowFixture();

describe('original guest vs account escrow: read-only business reconciliation', () => {
    it('authenticates both keys and the original Kinde intent before comparing, with no writes', async () => {
        await stageGuestMarker();
        const escrow = await stageKindeGuestAccountEscrow(escrowRequest());
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        const originalAccount = await get('logbook:v2:' + OWNER);
        const send = mockedAccess(true, 2);
        const original = await inspectKindeGuestReconciliationCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        });
        expect(original).toMatchObject({
            kind: 'guest-business-comparison-observed',
            guestCiphertextMatchesEscrow: true,
            comparison: { kind: 'business-identical', rootFieldsChanged: 0 },
        });
        expect(escrow.data.history).toHaveLength(1);
        expect(send).toHaveBeenCalledTimes(7);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        expect(await get('logbook:v2:' + OWNER)).toBe(originalAccount);
    });

    it('counts valid older-tab guest additions without replacing the original escrow or claiming an ACK', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const originalEscrow = await get(ESCROW_KEY);
        const before = (await readLocal('guest'))!;
        const modified = UserDataSchema.parse({ ...before.data, history: [
            ...before.data.history ?? [],
            { id: 'later-guest-workout', date: '2026-12-02',
                routineName: 'Altra scheda', exercises: [] },
        ] }) as UserData;
        const guestBytes = sealLocalJson(requireUnlockedLocalKey('guest'), 'guest', guestKey, {
            ...before, data: modified, baseline: modified, revision: before.revision + 1,
        });
        // An older PWA tab did not have the reservation fence: model the
        // ciphertext it could leave, not a bypass in the production writer.
        await set(guestKey, guestBytes);
        const outcome = await inspectKindeGuestReconciliationCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedAccess(true, 2),
        });
        expect(outcome).toMatchObject({
            kind: 'guest-business-comparison-observed',
            guestCiphertextMatchesEscrow: false,
            comparison: {
                kind: 'business-different', rootFieldsChanged: 0,
                workouts: { additions: 1, edits: 0, removals: 0 },
                nutritionDays: { additions: 0, edits: 0, removals: 0 },
                unclassifiedChanges: false,
            },
        });
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
    });

    async function prepareLinkedAccountForLocalComparison(escrow: Awaited<ReturnType<typeof stageKindeGuestAccountEscrow>>) {
        const legalConsent = {
            hasAcceptedTerms: true, hasAcceptedHealthData: true,
            acceptedAt: signedConsent.acceptedAt,
            privacyVersion: LEGAL_VERSIONS.privacy,
            termsVersion: LEGAL_VERSIONS.terms,
        };
        const key = await createAndMigrateVault(OWNER);
        try {
            const account = UserDataSchema.parse({
                ...seed(), profile: { height: '190' }, legalConsent,
            }) as UserData;
            await initializeLocal(OWNER, account);
            await updateArchiveRecord<LocalEnvelope>(OWNER, raw => {
                if (!raw) throw new Error('Missing synthetic account archive');
                return {
                    ...raw, consentRevision: 1,
                    guestKindeImport: importRecordForEscrow(escrow),
                };
            });
        } finally { key.release(); }
        await unlockVaultForOwner('guest');
    }

    it('classifies only a linked local account; real guest changes and ciphertext remain untouched', async () => {
        await stageGuestMarker();
        const escrow = await stageKindeGuestAccountEscrow(escrowRequest());
        await prepareLinkedAccountForLocalComparison(escrow);
        const guest = (await readLocal('guest'))!;
        const modified = UserDataSchema.parse({
            ...guest.data,
            profile: { height: '184' },
            history: [...guest.data.history ?? [], {
                id: 'later', date: '2026-12-02',
                routineName: 'Altra scheda', exercises: [],
            }],
        }) as UserData;
        const guestBytes = sealLocalJson(requireUnlockedLocalKey('guest'), 'guest', guestKey, {
            ...guest, data: modified, baseline: modified, revision: guest.revision + 1,
        });
        await set(guestKey, guestBytes);
        const escrowBytes = await get(ESCROW_KEY);
        const accountBytes = await get('logbook:v2:' + OWNER);
        const outcome = await inspectKindeGuestReconciliationCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedAccess(true, 2),
        });
        expect(outcome).toMatchObject({
            kind: 'guest-business-comparison-observed',
            guestCiphertextMatchesEscrow: false,
            comparison: { workouts: { additions: 1, edits: 0, removals: 0 } },
            localAccountComparison: {
                kind: 'local-conflicts',
                independentGuestChanges: 1,
                alreadyPresentLocally: 0,
                conflictingGuestChanges: 1,
            },
        });
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
    });

    it('fails closed if a second tab changes the linked account while the final Kinde proof is pending', async () => {
        await stageGuestMarker();
        const escrow = await stageKindeGuestAccountEscrow(escrowRequest());
        await prepareLinkedAccountForLocalComparison(escrow);
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        const originalSend = mockedAccess(true, 2);
        let requests = 0;
        const send = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
            requests++;
            if (requests === 5) {
                // Between the first account AEAD read and the final one:
                // a concurrent account tab commits a new encrypted envelope.
                await updateArchiveRecord<LocalEnvelope>(OWNER, raw => {
                    if (!raw) throw new Error('Missing synthetic account archive');
                    return { ...raw, revision: raw.revision + 1 };
                });
            }
            return originalSend(url, init);
        });
        await expect(inspectKindeGuestReconciliationCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(requests).toBe(7);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it('rejects stale/foreign Kinde status and never returns business differences', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        await expect(inspectKindeGuestReconciliationCandidate({
            stillCurrent: () => true, browserCookies: cookie,
            send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
    });

    it('invalidates an observation if a competing old tab rewrites guest ciphertext during Kinde proof', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const before = (await readLocal('guest'))!;
        const guestBytes = sealLocalJson(requireUnlockedLocalKey('guest'), 'guest', guestKey, {
            ...before, revision: before.revision + 1,
        });
        const originalSend = mockedAccess(true, 2);
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            if (route === '/api/auth/kinde/transfer/status') {
                await set(guestKey, guestBytes);
            }
            return originalSend(route, init);
        });
        const originalEscrow = await get(ESCROW_KEY);
        await expect(inspectKindeGuestReconciliationCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
    });

    it('blocks consent withdrawal before any health data comparison', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const send = mockedAccess(true, 2);
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        await expect(inspectKindeGuestReconciliationCandidate({
            stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(send).not.toHaveBeenCalled();
    });
});
