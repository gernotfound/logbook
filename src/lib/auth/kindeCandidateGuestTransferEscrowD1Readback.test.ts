import 'fake-indexeddb/auto';
import { get, set, del } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { readLocal } from '../sync/localArchiveBootstrap';
import * as checkpointBridge from '../sync/kindeCandidateCheckpointBridge';
import { createCloudflareReplicaTransport } from '../sync/cloudReplicaTransport';
import { inspectKindeGuestImportD1Readback } from './kindeCandidateGuestTransferD1Readback';
import { stageNextKindeGuestImportD1Batch } from './kindeCandidateGuestTransferD1Stage';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { parseSyncMeta } from '../sync/semanticProjection';
import equal from 'fast-deep-equal';
import { projectDocuments } from '../sync/documentProjection';
import { findLossyNormalization } from '../sync/businessNormalizationIntegrity';
import { defaultUserDataFallback } from '../schema';
import { getCachedCatalog } from '../catalog/catalogService';
import { readGuestKindeSourceCiphertextDigest } from '../sync/guestKindeSourceCiphertext';
import { unlockVaultForOwner } from '../sync/secureArchiveSession';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { registerKindeGuestEscrowFixture, OWNER, ESCROW_KEY, cookie, guestKey, principal, mockedAccess, preparedGuestD1Readback, preparedGuestPartialD1Readback, reply } from './kindeCandidateGuestTransferAccountEscrowFixture';

const createScanTransport = createCloudflareReplicaTransport;

registerKindeGuestEscrowFixture();

describe('guest→Kinde escrow: authenticated D1 readback and integrity (candidate only)', () => {
    it('independently reads AEAD-confirmed D1 business and causal metadata after ACK', async () => {
        const { guestCopy, committed, documents, controlRead, observation } = await preparedGuestD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        const escrowBytes = await get(ESCROW_KEY);
        await unlockVaultForOwner(OWNER);
        const saved = (await readLocal(OWNER))!;
        const catalogue = await getCachedCatalog();
        const originalGuest = UserDataSchema.parse({
            ...structuredClone((await readGuestKindeAccountEscrow(OWNER))!.data),
            legalConsent: observation.legalConsent,
        }) as UserData;
        const originDocuments = projectDocuments(originalGuest, catalogue);
        const baselineDocuments = projectDocuments(saved.baseline, catalogue);
        expect.soft(equal(saved.data, saved.baseline), 'account data must equal ACKed baseline').toBe(true);
        expect.soft(baselineDocuments.size === originDocuments.size, 'source and baseline document count').toBe(true);
        expect.soft(baselineDocuments.size === documents.size, 'source and D1 document count').toBe(true);
        expect.soft(Object.keys(saved.syncMetaByDocument).length === documents.size,
            'account causal metadata document count').toBe(true);
        expect.soft((await readGuestKindeSourceCiphertextDigest())
            === (await readGuestKindeAccountEscrow(OWNER))!.guestCiphertextDigest,
        'guest ciphertext digest after receipt').toBe(true);
        for (const [path, sourceBusiness] of originDocuments) {
            const remote = documents.get(path);
            const accountBusiness = baselineDocuments.get(path);
            const metadata = saved.syncMetaByDocument[path];
            expect.soft(equal(accountBusiness, sourceBusiness), 'account projection of ' + path).toBe(true);
            const root = path === '' && remote?.business.legalConsent === null
                ? { ...remote.business, legalConsent: sourceBusiness.legalConsent }
                : remote?.business;
            const sourcePlan = sourceBusiness.nutritionPlanning;
            const remotePlan = root?.nutritionPlanning;
            const generatedDefault = UserDataSchema.parse({
                ...defaultUserDataFallback, legalConsent: observation.legalConsent,
            }).nutritionPlanning;
            const emptyPlan = UserDataSchema.parse({
                nutritionPlanning: {}, legalConsent: observation.legalConsent,
            }).nutritionPlanning;
            const isHarmlessPlan = (value: unknown) =>
                equal(value, generatedDefault) || equal(value, emptyPlan);
            const generatedPlanOnly = path === ''
                && sourceBusiness.nutritionPlanningOrigin !== 'user-edited'
                && root?.nutritionPlanningOrigin !== 'user-edited'
                && ((sourcePlan === null && isHarmlessPlan(remotePlan))
                    || (remotePlan === null && isHarmlessPlan(sourcePlan)));
            const remoteBusiness = generatedPlanOnly
                ? { ...root, nutritionPlanning: sourcePlan }
                : root;
            if (path === '') {
                expect.soft(remotePlan === null
                    && isHarmlessPlan(sourcePlan)
                    && sourceBusiness.nutritionPlanningOrigin !== 'user-edited',
                'only schema-normalized generated defaults can be absent on D1').toBe(true);
            }
            expect.soft({
                absentOrChanged: findLossyNormalization(sourceBusiness, remoteBusiness)?.join('.'),
                unexpectedOrChanged: findLossyNormalization(remoteBusiness, sourceBusiness)?.join('.'),
            }, 'D1 root differences by property path only: ' + path).toEqual({
                absentOrChanged: undefined, unexpectedOrChanged: undefined,
            });
            expect.soft(equal(remote && parseSyncMeta(remote.sync), metadata),
                'account causal metadata of ' + path).toBe(true);
            expect.soft(remote && parseSyncMeta(remote.sync).writer?.seq === committed.lastSeq,
                'D1 writer seq of ' + path).toBe(true);
        }
        const readback = () => inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        });
        expect(await readback()).toEqual({
            kind: 'account-readback-confirmed-guest-intact',
            revision: committed.expectedRevision + 1,
            documentCount: documents.size,
        });
        expect(await readback()).toEqual({
            kind: 'account-readback-confirmed-guest-intact',
            revision: committed.expectedRevision + 1,
            documentCount: documents.size,
        });
        expect(controlRead).toHaveBeenCalledTimes(4);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(guestCopy);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it.each([false, true])('reports late guest consent withdrawal during final readback access (partial=%s)', async (partial) => {
        const f = partial ? await preparedGuestPartialD1Readback() : await preparedGuestD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        const escrowBytes = await get(ESCROW_KEY);
        const trusted = mockedAccess(false, 2);
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            const response = await trusted(route, init);
            if (trusted.mock.calls.length === 6) {
                localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
            }
            return response;
        });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true, browserCookies: cookie, send,
        })).toMatchObject({
            kind: 'guest-source-consent-unavailable',
        });
        expect(send).toHaveBeenCalledTimes(6);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(f.commit).toHaveBeenCalledTimes(1);
    });

    it('does not report a stable account readback if its local revision changes during final trusted access', async () => {
        const f = await preparedGuestD1Readback();
        const trusted = mockedAccess(false, 2);
        const send = vi.fn<typeof fetch>().mockImplementation(async (route, init) => {
            const response = await trusted(route, init);
            if (trusted.mock.calls.length === 6) {
                await updateArchiveRecord<LocalEnvelope>(OWNER, raw => {
                    if (!raw) throw new Error('Missing local archive');
                    return { ...raw, revision: raw.revision + 1 };
                });
            }
            return response;
        });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true, browserCookies: cookie, send,
        })).toEqual({ kind: 'reconciliation-required' });
        expect(send).toHaveBeenCalledTimes(6);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(f.commit).toHaveBeenCalledTimes(1);
    });

    it('rejects a D1 scan missing one imported month while preserving both owners', async () => {
        const { documents, observation, guestCopy } = await preparedGuestD1Readback();
        const incomplete = new Map(documents);
        const monthlyPath = [...incomplete.keys()].find(path => path.startsWith('history_months/'));
        expect(monthlyPath).toBeDefined();
        incomplete.delete(monthlyPath!);
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...observation, checkpoint: {
                ...observation.checkpoint, documents: incomplete,
            } });
        const before = await get('logbook:v2:' + OWNER);
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
        expect(await get('logbook:v2:' + OWNER)).toBe(before);
        expect(await get(guestKey)).toBe(guestCopy);
    });

    it('rejects additional D1 documents absent from the guest snapshot', async () => {
        const { documents, observation } = await preparedGuestD1Readback();
        const extra = new Map(documents);
        extra.set('history_months/2026-10', documents.get('')!);
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...observation, checkpoint: {
                ...observation.checkpoint, documents: extra,
            } });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
    });

    it('rejects changed business even with the expected D1 revision', async () => {
        const { documents, observation } = await preparedGuestD1Readback();
        const corrupted = new Map(documents);
        const root = corrupted.get('')!;
        corrupted.set('', { ...root, business: { ...root.business,
            profile: { height: '999' },
        } });
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...observation, checkpoint: {
                ...observation.checkpoint, documents: corrupted,
            } });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
    });

    it('rejects a forged causal writer in an otherwise identical remote snapshot', async () => {
        const { documents, observation } = await preparedGuestD1Readback();
        const mutated = new Map(documents);
        const original = mutated.get('')!;
        const sync = parseSyncMeta(original.sync);
        mutated.set('', { ...original, sync: { ...sync,
            writer: { ...sync.writer!, seq: sync.writer!.seq + 1 },
        } });
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...observation, checkpoint: {
                ...observation.checkpoint, documents: mutated,
            } });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
    });

    it('detects an advanced D1 revision before treating the ACK as recoverability', async () => {
        const { control, controlRead } = await preparedGuestD1Readback();
        controlRead.mockResolvedValue({ ...control, revision: control.revision + 1 });
        const readback = vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint);
        readback.mockClear();
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 1),
        })).toEqual({ kind: 'reconciliation-required' });
        expect(readback).not.toHaveBeenCalled();
    });

    it('does not combine a stable scan with a changing primary control', async () => {
        const { control, controlRead } = await preparedGuestD1Readback();
        controlRead.mockResolvedValueOnce(control)
            .mockResolvedValueOnce({ ...control, revision: control.revision + 1 });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
    });

    it('does not start a health-D1 scan when guest consent is withdrawn during primary control read', async () => {
        const f = await preparedGuestD1Readback();
        const guestBytes = await get(guestKey);
        const accountBytes = await get('logbook:v2:' + OWNER);
        const escrowBytes = await get(ESCROW_KEY);
        f.controlRead.mockImplementationOnce(async () => {
            localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
            return f.control;
        });
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint).mockClear();
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 1),
        })).toEqual({ kind: 'guest-source-consent-unavailable' });
        expect(f.controlRead).toHaveBeenCalledOnce();
        expect(checkpointBridge.inspectKindeCandidateCloudCheckpoint).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(f.commit).toHaveBeenCalledTimes(1);
    });

    it.each(['readback', 'next stage'])('stops paginated D1 %s when guest consent is withdrawn after the first page', async (step) => {
        const f = step === 'readback' ? await preparedGuestD1Readback()
            : await preparedGuestPartialD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        const escrowBytes = await get(ESCROW_KEY);
        const accountAccess = mockedAccess(false, 4);
        const paths = ['', ...Array.from({ length: 7 }, (_, index) =>
            'history_months/2026-0' + (index + 1))];
        const sendPage = vi.fn(async (): Promise<Response> => {
            if (sendPage.mock.calls.length === 1) {
                localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
                return reply({
                    revision: f.control.revision, fenceEpoch: principal.fenceEpoch,
                    consentRevision: principal.healthConsentRevision, complete: false,
                    nextAfter: paths.at(-1), documents: paths.map(path => ({
                        path, revision: f.control.revision, document: { _sealed: {} },
                    })),
                });
            }
            return reply({
                revision: f.control.revision, fenceEpoch: principal.fenceEpoch,
                consentRevision: principal.healthConsentRevision, complete: true,
                nextAfter: null, documents: [],
            });
        });
        const send: typeof fetch = (route, init) => route === '/v1/sync/scan'
            ? sendPage() : accountAccess(route, init);
        const checkpoint = vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint);
        if (step === 'next stage') checkpoint.mockResolvedValueOnce(f.observation);
        checkpoint.mockImplementationOnce(async ({ send: readbackSend }) => {
            await createScanTransport(readbackSend).scanAll();
            return f.observation;
        });

        const request = { expected: principal, stillCurrent: () => true, browserCookies: cookie, send };
        if (step === 'readback') {
            await expect(inspectKindeGuestImportD1Readback(request)).resolves
                .toEqual({ kind: 'guest-source-consent-unavailable' });
        } else {
            await expect(stageNextKindeGuestImportD1Batch(request)).rejects
                .toThrow(/Consenso salute ospite revocato/);
        }
        expect(sendPage).toHaveBeenCalledOnce();
        expect(f.controlRead).toHaveBeenCalledTimes(step === 'readback' ? 1 : 3);
        expect(accountAccess).toHaveBeenCalledTimes(step === 'readback' ? 3 : 9);
        expect(f.commit).toHaveBeenCalledOnce();
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it('does not open a health-D1 readback when guest consent was already withdrawn', async () => {
        const f = await preparedGuestD1Readback();
        const guestBytes = await get(guestKey);
        const accountBytes = await get('logbook:v2:' + OWNER);
        const escrowBytes = await get(ESCROW_KEY);
        f.controlRead.mockClear();
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint).mockClear();
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 1),
        })).toEqual({ kind: 'guest-source-consent-unavailable' });
        expect(f.controlRead).not.toHaveBeenCalled();
        expect(checkpointBridge.inspectKindeCandidateCloudCheckpoint).not.toHaveBeenCalled();
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
    });

    it('reports changed guest ciphertext without erasing a verified account copy', async () => {
        const { committed, documents, guestCopy, lateGuestCopy } = await preparedGuestD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        await set(guestKey, lateGuestCopy);
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({
            kind: 'account-readback-confirmed-guest-diverged',
            revision: committed.expectedRevision + 1, documentCount: documents.size,
        });
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).not.toBe(guestCopy);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
    });

    it('refuses to publish readback evidence after the Kinde session changes mid-scan', async () => {
        const { observation, guestCopy } = await preparedGuestD1Readback();
        let sameSession = true;
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockImplementationOnce(async () => {
                sameSession = false;
                return observation;
            });
        const accountBytes = await get('logbook:v2:' + OWNER);
        await expect(inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => sameSession,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(guestCopy);
    });

    it('rejects an account revision changed by another tab during the D1 scan', async () => {
        const { observation } = await preparedGuestD1Readback();
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockImplementationOnce(async () => {
                await updateArchiveRecord<LocalEnvelope>(OWNER, raw => {
                    if (!raw) throw new Error('Missing local archive');
                    return { ...raw, revision: raw.revision + 1 };
                });
                return observation;
            });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
    });

    it('preserves ciphertext when the independent checkpoint endpoint fails', async () => {
        const { guestCopy } = await preparedGuestD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockRejectedValueOnce(new Error('Synthetic D1 read offline'));
        await expect(inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow(/offline/);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(guestKey)).toBe(guestCopy);
    });

    it('detects a guest update occurring while the complete remote scan is running', async () => {
        const { observation, guestCopy, lateGuestCopy } = await preparedGuestD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockImplementationOnce(async () => {
                await set(guestKey, lateGuestCopy);
                return observation;
            });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toMatchObject({
            kind: 'account-readback-confirmed-guest-diverged',
        });
        expect(await get(guestKey)).not.toBe(guestCopy);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
    });

    it('fails closed when the original guest ciphertext disappears after ACK', async () => {
        await preparedGuestD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
        await del(guestKey);
        await expect(inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).rejects.toThrow();
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
    });

    it('never treats a customized remote nutrition plan as a generated default', async () => {
        const { documents, observation, guestCopy } = await preparedGuestD1Readback();
        const changed = new Map(documents);
        const root = changed.get('')!;
        changed.set('', { ...root, business: { ...root.business,
            nutritionPlanning: { ...defaultUserDataFallback.nutritionPlanning,
                weight: 99 },
        } });
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...observation, checkpoint: {
                ...observation.checkpoint, documents: changed,
            } });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
        expect(await get(guestKey)).toBe(guestCopy);
    });
    it('rejects a root consent value that disagrees with Kinde/D1 authority', async () => {
        const { documents, observation } = await preparedGuestD1Readback();
        const changed = new Map(documents);
        const root = changed.get('')!;
        changed.set('', { ...root, business: { ...root.business,
            legalConsent: { hasAcceptedTerms: false },
        } });
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockResolvedValue({ ...observation, checkpoint: {
                ...observation.checkpoint, documents: changed,
            } });
        expect(await inspectKindeGuestImportD1Readback({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 2),
        })).toEqual({ kind: 'reconciliation-required' });
    });

});
