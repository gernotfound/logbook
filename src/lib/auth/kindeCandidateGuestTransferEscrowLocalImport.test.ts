import 'fake-indexeddb/auto';
import { get, set, del } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
import { LEGAL_VERSIONS } from '../legalVersions';
import { CURRENT_DATA_SCHEMA } from '../schemaEvolution';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { initializeLocal, readLocal } from '../sync/localArchiveBootstrap';
import * as checkpointBridge from '../sync/kindeCandidateCheckpointBridge';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { lockAllVaults, unlockVaultForOwner, requireUnlockedLocalKey } from '../sync/secureArchiveSession';
import { sealLocalJson } from '../sync/secureArchiveCipher';
import { invalidateSession } from '../sync/session';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import * as archiveRepository from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { inspectKindeGuestAccountEscrow, stageKindeGuestAccountEscrow, stageKindeGuestAccountBusinessImport } from './kindeCandidateGuestTransferAccountEscrow';
import { registerKindeGuestEscrowFixture, OWNER, ESCROW_KEY, cookie, guestKey, principal, signedConsent, mockedAccess, stageGuestMarker, escrowRequest, preparedGuestD1Batch } from './kindeCandidateGuestTransferAccountEscrowFixture';

registerKindeGuestEscrowFixture();

describe('guest→Kinde escrow: local owner journal import (candidate only)', () => {
    it('saves guest business+journal on the signed account after mode switch and retries without duplicate dots', async () => {
        await stageGuestMarker();
        const escrow = await stageKindeGuestAccountEscrow(escrowRequest());
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        const legalConsent = {
            hasAcceptedTerms: true, hasAcceptedHealthData: true,
            acceptedAt: signedConsent.acceptedAt,
            privacyVersion: LEGAL_VERSIONS.privacy,
            termsVersion: LEGAL_VERSIONS.terms,
        };
        const empty = UserDataSchema.parse({ legalConsent }) as UserData;
        const grant = await createAndMigrateVault(OWNER);
        try {
            await initializeLocal(OWNER, empty);
            await updateArchiveRecord<LocalEnvelope>(OWNER, record => {
                if (!record) throw new Error('Account vault missing');
                return { ...record, actorId: 's00', actorSeq: 0, clock: {},
                    consentRevision: 1,
                    replica: { slot: 's00', replicaId: 'account-replica-test',
                        generation: 1, leaseUntilMs: Date.now() + 60_000,
                        checkpointAtMs: Date.now() },
                };
            });
            const checkpoint = vi.spyOn(checkpointBridge, 'inspectKindeCandidateCloudCheckpoint')
                .mockResolvedValue({
                    kind: 'checkpoint-observed', principal, legalConsent,
                    checkpoint: {
                        revision: 0, fenceEpoch: 1, consentRevision: 1,
                        documents: new Map(),
                    },
                });
            const first = await stageKindeGuestAccountBusinessImport({
                expected: principal, stillCurrent: () => true,
                browserCookies: cookie, send: mockedAccess(false, 2),
            });
            expect(first).toBe('staged-locally');
            expect(checkpoint).toHaveBeenCalledWith(expect.objectContaining({
                keyPurpose: 'recovery-inspect', expected: principal,
            }));
            // The import owns and releases its vault capability. A later
            // observer must explicitly unlock; a stale grant is not reusable.
            await unlockVaultForOwner(OWNER);
            const local = await readLocal(OWNER);
            expect(local?.data.profile?.height).toBe('183');
            expect(local?.data.history?.[0]?.id).toBe('guest-workout');
            expect(local?.data.legalConsent).toEqual(legalConsent);
            expect(local?.guestKindeImport?.sourceDigest).toBe(escrow.handoff.sourceDigest);
            expect(local?.pending.length).toBeGreaterThan(0);
            const ciphertext = await get('logbook:v2:' + OWNER);
            const retry = await stageKindeGuestAccountBusinessImport({
                expected: principal, stillCurrent: () => true,
                browserCookies: cookie, send: mockedAccess(false, 2),
            });
            expect(retry).toBe('already-staged');
            expect(await get('logbook:v2:' + OWNER)).toBe(ciphertext);
            expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
        } finally { grant.release(); }
    });

    it('blocks the initial account journal if guest consent is withdrawn at the actual IndexedDB commit', async () => {
        const f = await preparedGuestD1Batch({ skipBusinessImport: true });
        const escrowBytes = await get(ESCROW_KEY);
        const update = archiveRepository.updateArchiveRecord;
        let injected = false;
        vi.spyOn(archiveRepository, 'updateArchiveRecord').mockImplementation(
            (owner, transform, options) => update(owner, raw => {
                if (owner === OWNER) {
                    injected = true;
                    localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
                }
                return transform(raw);
            }, options),
        );
        await expect(stageKindeGuestAccountBusinessImport({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(injected).toBe(true);
        expect(await get('logbook:v2:' + OWNER)).toBe(f.ciphertext);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(f.commit).not.toHaveBeenCalled();
    });

    it('preserves both archives when the network bounces inside the initial import transaction', async () => {
        const f = await preparedGuestD1Batch({ skipBusinessImport: true });
        const escrowBytes = await get(ESCROW_KEY);
        const update = archiveRepository.updateArchiveRecord;
        let injected = false;
        vi.spyOn(archiveRepository, 'updateArchiveRecord').mockImplementation(
            (owner, transform, options) => update(owner, raw => {
                if (owner === OWNER && !injected) {
                    injected = true;
                    window.dispatchEvent(new Event('offline'));
                    window.dispatchEvent(new Event('online'));
                }
                return transform(raw);
            }, options),
        );
        await expect(stageKindeGuestAccountBusinessImport({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(injected).toBe(true);
        expect(await get('logbook:v2:' + OWNER)).toBe(f.ciphertext);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(f.commit).not.toHaveBeenCalled();
    });

    it('rejects a previously staged journal when guest consent changes during final trusted access', async () => {
        const f = await preparedGuestD1Batch({ skipBatchStage: true });
        const escrowBytes = await get(ESCROW_KEY);
        const trusted = mockedAccess(false, 2);
        const send: typeof fetch = async (route, init) => {
            const response = await trusted(route, init);
            if (trusted.mock.calls.length === 6) {
                localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
            }
            return response;
        };
        await expect(stageKindeGuestAccountBusinessImport({
            expected: principal, stillCurrent: () => true, browserCookies: cookie, send,
        })).rejects.toThrow(/Consenso salute ospite revocato/);
        expect(trusted).toHaveBeenCalledTimes(6);
        expect(await get('logbook:v2:' + OWNER)).toBe(f.ciphertext);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(f.commit).not.toHaveBeenCalled();
    });

    it('rejects escrow removed while reading D1, without importing a stale copy', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        const guestBytes = await get(guestKey);
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        const legalConsent = {
            hasAcceptedTerms: true, hasAcceptedHealthData: true,
            acceptedAt: signedConsent.acceptedAt,
            privacyVersion: LEGAL_VERSIONS.privacy,
            termsVersion: LEGAL_VERSIONS.terms,
        };
        const grant = await createAndMigrateVault(OWNER);
        try {
            await initializeLocal(OWNER, UserDataSchema.parse({ legalConsent }) as UserData);
            const leaseUntilMs = Date.now() + 60_000;
            const checkpointAtMs = Date.now();
            await updateArchiveRecord<LocalEnvelope>(OWNER, current => {
                if (!current) throw new Error('Missing account');
                return { ...current, actorId: 's00', actorSeq: 0, clock: {},
                    consentRevision: 1,
                    replica: { slot: 's00', replicaId: 'account-replica-test',
                        generation: 1, leaseUntilMs, checkpointAtMs } };
            });
            vi.spyOn(checkpointBridge, 'inspectKindeCandidateCloudCheckpoint')
                .mockImplementation(async () => {
                    // Simulate escrow retirement during the awaited D1 read.
                    await del(ESCROW_KEY);
                    return {
                        kind: 'checkpoint-observed', principal, legalConsent,
                        checkpoint: { revision: 3, fenceEpoch: 1,
                            consentRevision: 1, documents: new Map() },
                    };
                });
            const original = await get('logbook:v2:' + OWNER);
            await expect(stageKindeGuestAccountBusinessImport({
                expected: principal, stillCurrent: () => true,
                browserCookies: cookie, send: mockedAccess(false, 2),
            })).rejects.toThrow(/Escrow Kinde ritirato/);
            expect(await get('logbook:v2:' + OWNER)).toBe(original);
            expect(await get(guestKey)).toBe(guestBytes);
            expect(await get(ESCROW_KEY)).toBeUndefined();
        } finally { grant.release(); }
    });

    it('detects an authenticated guest edit after escrow when the account reopens', async () => {
        await stageGuestMarker();
        const escrow = await stageKindeGuestAccountEscrow(escrowRequest());
        const accountCopy = await get(ESCROW_KEY);
        const guestCopy = await get(guestKey);
        // Simulate an authenticated but unauthorized ciphertext mutation
        // below the production writer fence, to exercise recovery rejection.
        const guest = (await readLocal('guest'))!;
        await set(guestKey, sealLocalJson(requireUnlockedLocalKey('guest'),
            'guest', guestKey, { ...guest, revision: guest.revision + 1,
                data: { ...guest.data, profile: { ...guest.data.profile, height: '196' } } }));
        expect(await get(guestKey)).not.toBe(guestCopy);
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        const observation = await inspectKindeGuestAccountEscrow({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(observation).toMatchObject({
            kind: 'sealed-account-escrow', source: 'changed-requires-new-choice',
        });
        await expect(stageKindeGuestAccountBusinessImport({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow(/Sorgente guest cambiata/);
        expect(await get('logbook:v2:' + OWNER)).toBeUndefined();
        expect(await get(ESCROW_KEY)).toBe(accountCopy);
        expect((await get(guestKey))).toMatch(/^tlb-sealed:v1:/);
        expect(escrow.guestCiphertextDigest).toMatch(/^[a-f0-9]{64}$/);
    });

    it('refuses an authenticated empty-looking D1 root with causal history', async () => {
        await stageGuestMarker();
        await stageKindeGuestAccountEscrow(escrowRequest());
        lockAllVaults();
        localStorage.setItem('logbook_is_guest', 'false');
        invalidateSession();
        const legalConsent = {
            hasAcceptedTerms: true, hasAcceptedHealthData: true,
            acceptedAt: signedConsent.acceptedAt,
            privacyVersion: LEGAL_VERSIONS.privacy,
            termsVersion: LEGAL_VERSIONS.terms,
        };
        const empty = UserDataSchema.parse({ legalConsent }) as UserData;
        const grant = await createAndMigrateVault(OWNER);
        try {
            await initializeLocal(OWNER, empty);
            await updateArchiveRecord<LocalEnvelope>(OWNER, record => {
                if (!record) throw new Error('Account missing');
                return { ...record, actorId: 's00', actorSeq: 0, clock: {},
                    consentRevision: 1,
                    replica: { slot: 's00', replicaId: 'account-replica-test',
                        generation: 1, leaseUntilMs: Date.now() + 60_000,
                        checkpointAtMs: Date.now() },
                };
            });
            vi.spyOn(checkpointBridge, 'inspectKindeCandidateCloudCheckpoint')
                .mockResolvedValue({
                    kind: 'checkpoint-observed', principal, legalConsent,
                    checkpoint: {
                        revision: 3, fenceEpoch: 1, consentRevision: 1,
                        // The data is empty but a real account root exists;
                        // its stamped causal history must not be overwritten.
                        documents: new Map([['', {
                            business: { profile: {} },
                            dataSchemaVersion: CURRENT_DATA_SCHEMA,
                            sync: { protocolVersion: 3, clock: { s01: 1 }, fields: {},
                                writer: { slot: 's01', replicaId: 'earlier-replica',
                                    generation: 1, seq: 1, consentRevision: 1 } },
                        }]]),
                    },
                } as Awaited<ReturnType<typeof checkpointBridge.inspectKindeCandidateCloudCheckpoint>>);
            const bytes = await get('logbook:v2:' + OWNER);
            await expect(stageKindeGuestAccountBusinessImport({
                expected: principal, stillCurrent: () => true,
                browserCookies: cookie, send: mockedAccess(false, 2),
            })).rejects.toThrow(/storia causale/);
            expect(await get('logbook:v2:' + OWNER)).toBe(bytes);
            expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
        } finally { grant.release(); }
    });

});
