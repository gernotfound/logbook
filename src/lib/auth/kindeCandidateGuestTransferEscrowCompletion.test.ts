import 'fake-indexeddb/auto';
import { get, set, del } from 'idb-keyval';
import { describe, expect, it, vi } from 'vitest';
import { LEGAL_VERSIONS } from '../legalVersions';
import { readLocal } from '../sync/localArchiveBootstrap';
import * as checkpointBridge from '../sync/kindeCandidateCheckpointBridge';
import type { CloudReplicaBatch } from '../sync/cloudReplicaTransport';
import { runKindeGuestImportD1Candidate } from './kindeCandidateGuestTransferD1Orchestrator';
import { finalizeKindeGuestImportCandidate, inspectKindeGuestImportCompletionLocal } from './kindeCandidateGuestTransferCompletion';
import { readAccountCloudDocument } from '../sync/cloudDocumentRead';
import equal from 'fast-deep-equal';
import * as guestSource from '../sync/guestKindeSourceCiphertext';
import { commitDomainOperations } from '../sync/localDomainCommit';
import { deliverCloudflareJournalCandidate } from '../sync/cloudflareJournalCandidate';
import { unlockVaultForOwner } from '../sync/secureArchiveSession';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import * as archiveRepository from '../sync/secureArchiveRepository';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { registerKindeGuestEscrowFixture, UID, OWNER, ESCROW_KEY, CSRF, cookie, guestKey, principal, signedConsent, mockedAccess, preparedGuestD1Readback, preparedGuestD1Orchestration, readCompletionFixture } from './kindeCandidateGuestTransferAccountEscrowFixture';

registerKindeGuestEscrowFixture();

describe('guest→Kinde escrow: finalization after complete D1 ACK (candidate only)', () => {
    it('rejects a second-tab account revision change between complete D1 scan and finalization CAS', async () => {
        const fixture = await preparedGuestD1Orchestration();
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        const before = (await readCompletionFixture()).local!;
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        const authenticated = mockedAccess(false, 15);
        let consentReads = 0;
        let intervened = false;
        const send: typeof fetch = async (route, init) => {
            if (route === '/v1/consent/status' && ++consentReads === 4) {
                // A separate current-version writer advances owner metadata
                // AFTER the authenticated D1 readback and BEFORE final CAS.
                const grant = await unlockVaultForOwner(OWNER);
                try {
                    await updateArchiveRecord<LocalEnvelope>(OWNER, raw => {
                        if (!raw) throw new Error('Missing synthetic account');
                        return { ...raw, revision: raw.revision + 1 };
                    });
                } finally { grant.release(); }
                intervened = true;
            }
            return authenticated(route, init);
        };
        await expect(finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send,
        })).rejects.toThrow();
        expect(intervened).toBe(true);
        const after = (await readCompletionFixture()).local!;
        expect(after.revision).toBe(before.revision + 1);
        expect(after.guestKindeCompletion).toBeUndefined();
        expect(after.guestKindeD1Acknowledgement).toEqual(before.guestKindeD1Acknowledgement);
        expect(after.pending).toEqual(before.pending);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        expect(fixture.commit).toHaveBeenCalledTimes(2);

        // A fresh run may re-read D1 and commit against the new, unmodified
        // business snapshot; the stale completion was never accepted.
        expect(await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 15),
        })).toMatchObject({ kind: 'account-import-finalized-guest-preserved' });
        expect(fixture.commit).toHaveBeenCalledTimes(2);
        expect(await get(guestKey)).toBe(originalGuest);
    });

    it('does not finalize an import when the fresh D1 completion scan fails, and resumes without re-sending', async () => {
        const fixture = await preparedGuestD1Orchestration();
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        const before = await get('logbook:v2:' + OWNER);
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        vi.mocked(checkpointBridge.inspectKindeCandidateCloudCheckpoint)
            .mockRejectedValueOnce(new Error('Synthetic finalization scan unavailable'));
        await expect(finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 15),
        })).rejects.toThrow('Synthetic finalization scan unavailable');
        expect(await get('logbook:v2:' + OWNER)).toBe(before);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        expect(fixture.commit).toHaveBeenCalledTimes(2);

        expect(await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 15),
        })).toMatchObject({ kind: 'account-import-finalized-guest-preserved' });
        expect((await readCompletionFixture()).local?.guestKindeCompletion).toBeDefined();
        expect(fixture.commit).toHaveBeenCalledTimes(2);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
    });

    it('fails closed on corrupted account ciphertext after full D1 ACK without replacing either source', async () => {
        const fixture = await preparedGuestD1Orchestration();
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        const corrupt = 'tlb-sealed:v1:corrupt-owner-after-ack';
        await set('logbook:v2:' + OWNER, corrupt);
        await expect(finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 15),
        })).rejects.toThrow();
        expect(await get('logbook:v2:' + OWNER)).toBe(corrupt);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
        expect(fixture.commit).toHaveBeenCalledTimes(2);
    });

    it('recovers the exact third-or-later guest batch after a late network interruption', async () => {
        const fixture = await preparedGuestD1Orchestration(20);
        const originalGuest = await get(guestKey);
        const originalEscrow = await get(ESCROW_KEY);
        const first = await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 90), maxBatches: 2,
        });
        expect(first).toMatchObject({ kind: 'account-prefix-confirmed-guest-intact' });
        expect(fixture.receipts.size).toBe(2);
        const completedBeforeInterruption = [...fixture.receipts.values()];
        expect(completedBeforeInterruption[1].expectedRevision)
            .toBe(completedBeforeInterruption[0].expectedRevision + 1);

        fixture.commit.mockImplementationOnce(async () => {
            throw new Error('Synthetic third-batch connection interrupted before D1 CAS');
        });
        await expect(runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 90), maxBatches: 4,
        })).rejects.toThrow('Synthetic third-batch connection interrupted before D1 CAS');
        const encryptedAfterFailure = await get('logbook:v2:' + OWNER);
        const grant = await unlockVaultForOwner(OWNER);
        let savedThirdBatch: CloudReplicaBatch;
        try {
            const local = (await readLocal(OWNER))!;
            savedThirdBatch = structuredClone(local.cloudflareDelivery!.batch);
            expect(local.guestKindeD1Acknowledgement?.batchId)
                .toBe(completedBeforeInterruption[1].batchId);
            expect(local.pending.length).toBeGreaterThan(0);
        } finally { grant.release(); }
        expect(fixture.receipts.size).toBe(2);
        expect(savedThirdBatch!.expectedRevision)
            .toBe(completedBeforeInterruption[1].expectedRevision + 1);

        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 120), maxBatches: 4,
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        expect(fixture.commit.mock.calls[3][0]).toEqual(savedThirdBatch!);
        expect(fixture.receipts.size).toBeGreaterThan(2);
        expect(new Set([...fixture.receipts.keys()]).size).toBe(fixture.receipts.size);
        expect(await get('logbook:v2:' + OWNER)).not.toBe(encryptedAfterFailure);
        expect(await get(guestKey)).toBe(originalGuest);
        expect(await get(ESCROW_KEY)).toBe(originalEscrow);
    });

    it('finalizes only after full D1 AEAD readback and restores the authenticated owner marker', async () => {
        const f = await preparedGuestD1Orchestration();
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });

        const before = ((await readCompletionFixture()).local)!;
        expect(before.guestKindeCompletion).toBeUndefined();
        const done = await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 15),
        });
        expect(done).toMatchObject({ kind: 'account-import-finalized-guest-preserved' });
        const after = ((await readCompletionFixture()).local)!;
        expect(after.revision).toBe(before.revision + 1);
        expect(after.guestKindeCompletion).toMatchObject({
            uid: UID, intentId: before.guestKindeImport!.intentId,
            sourceDigest: before.guestKindeImport!.sourceDigest,
            d1Revision: before.guestKindeD1Acknowledgement!.revision,
            lastSeq: before.guestKindeD1Acknowledgement!.lastSeq,
            guestCiphertextDigest: (await readCompletionFixture()).escrow!.guestCiphertextDigest,
        });
        expect(after.data).toEqual(before.data);
        expect(after.pending).toEqual(before.pending);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(await inspectKindeGuestImportCompletionLocal({
            expected: principal, stillCurrent: () => true,
        })).toEqual(after.guestKindeCompletion);
        expect(f.receipts.size).toBe(2);

        const savedBytes = await get('logbook:v2:' + OWNER);
        expect(await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 3),
        })).toEqual(done);
        expect(await get('logbook:v2:' + OWNER)).toBe(savedBytes);
        expect(await get(guestKey)).toBe(guestBytes);
        expect(f.commit).toHaveBeenCalledTimes(2);
    });

    it('continues a real staged guest import with a new account journal, exact D1 receipt and no guest ACK replacement', async () => {
        const f = await preparedGuestD1Orchestration();
        const guestBytes = await get(guestKey);
        const escrowBytes = await get(ESCROW_KEY);
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        expect(f.receipts.size).toBe(2);

        expect(await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 15),
        })).toMatchObject({ kind: 'account-import-finalized-guest-preserved' });

        const grant = await unlockVaultForOwner(OWNER);
        try {
            const original = (await readLocal(OWNER))!;
            const importedAck = structuredClone(original.guestKindeD1Acknowledgement);
            const completed = structuredClone(original.guestKindeCompletion);
            expect(importedAck).toBeDefined();
            expect(completed).toBeDefined();
            expect(original.pending).toEqual([]);

            const edit = await commitDomainOperations(OWNER, {
                type: 'profile.patch', patch: { height: '184' },
            }, original.data);
            expect(edit.operations.length).toBeGreaterThan(0);
            expect((await readLocal(OWNER))?.pending).toEqual(edit.operations);

            // Reuse the actual ciphertext written during the guest import. A
            // separate strict CAS+receipt simulation models the following D1
            // account write; receipt lookup cannot invent an acknowledgement.
            const previousControl = await f.controlRead();
            let revision = previousControl.revision;
            let lastSeq = previousControl.replicas.s00.lastSeq;
            const committed = new Map<string, CloudReplicaBatch>();
            let receiptVisible = false;
            const transport = {
                control: async () => ({
                    ...previousControl, revision,
                    replicas: {
                        ...previousControl.replicas,
                        s00: { ...previousControl.replicas.s00, lastSeq },
                    },
                }),
                read: async (paths: string[]) => ({
                    revision, fenceEpoch: 1, consentRevision: 1,
                    documents: paths.map(path => {
                        const found = f.documents.get(path);
                        return { path, revision: found?.revision ?? null,
                            document: found?.document ?? null };
                    }),
                }),
                commit: vi.fn(async (batch: CloudReplicaBatch, csrf: string) => {
                    expect(csrf).toBe(CSRF);
                    if (batch.expectedRevision !== revision || batch.lastSeq <= lastSeq
                        || !batch.documents.length || committed.has(batch.batchId)) {
                        throw new Error('D1 post-import CAS rejected stale or duplicate batch');
                    }
                    revision++;
                    lastSeq = batch.lastSeq;
                    const sealed = structuredClone(batch);
                    for (const doc of sealed.documents) {
                        f.documents.set(doc.path, { document: doc.document, revision });
                    }
                    committed.set(batch.batchId, sealed);
                    return { revision, lastSeq, replayed: false };
                }),
                receipt: vi.fn(async (batch: CloudReplicaBatch) => {
                    const saved = committed.get(batch.batchId);
                    if (!receiptVisible || !saved || !equal(saved, batch)) return null;
                    return { revision: saved.expectedRevision + 1, lastSeq: saved.lastSeq };
                }),
                commitOutcome: async () => ({
                    outcome: 'inconclusive' as const, currentRevision: revision,
                }),
                scanAll: async () => ({
                    revision, fenceEpoch: 1, consentRevision: 1, documents: [],
                }),
            };
            const consent = {
                hasAcceptedTerms: true, hasAcceptedHealthData: true,
                acceptedAt: signedConsent.acceptedAt,
                privacyVersion: LEGAL_VERSIONS.privacy,
                termsVersion: LEGAL_VERSIONS.terms,
            };
            const scope = { consentRevision: 1, fenceEpoch: 1, trustedLegalConsent: consent };
            const accountKey = new Uint8Array(32).fill(37);
            await expect(deliverCloudflareJournalCandidate(
                OWNER, accountKey, transport, CSRF, () => true, scope,
            )).rejects.toThrow(/Ricevuta D1/);
            expect(transport.commit).toHaveBeenCalledOnce();
            const uncertain = (await readLocal(OWNER))!;
            expect(uncertain.cloudflareDelivery?.batch).toEqual(
                transport.commit.mock.calls[0][0]);
            expect(uncertain.pending).toEqual(edit.operations);
            expect(uncertain.guestKindeD1Acknowledgement).toEqual(importedAck);

            receiptVisible = true;
            await expect(deliverCloudflareJournalCandidate(
                OWNER, accountKey, transport, CSRF, () => true, scope,
            )).resolves.toBe('acknowledged');
            expect(transport.commit).toHaveBeenCalledOnce();
            const saved = (await readLocal(OWNER))!;
            expect(saved.pending).toEqual([]);
            expect(saved.cloudflareDelivery).toBeUndefined();
            expect(saved.data.profile?.height).toBe('184');
            expect(saved.guestKindeD1Acknowledgement).toEqual(importedAck);
            expect(saved.guestKindeCompletion).toEqual(completed);
            const root = f.documents.get('');
            expect(root).toBeDefined();
            const opened = readAccountCloudDocument(root!.document, 'post-import account D1',
                UID, '', accountKey);
            expect(opened.business.profile).toMatchObject({ height: '184' });
            expect(await get(guestKey)).toBe(guestBytes);
            expect(await get(ESCROW_KEY)).toBe(escrowBytes);
            expect(f.receipts.size).toBe(2);
        } finally { grant.release(); }
    });

    it('does not finalize an acknowledged but incomplete D1 prefix', async () => {
        const f = await preparedGuestD1Orchestration();
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 40), maxBatches: 1,
        })).toMatchObject({ kind: 'account-prefix-confirmed-guest-intact' });
        const beforeBytes = await get('logbook:v2:' + OWNER);
        expect(await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 3),
        })).toEqual({ kind: 'account-import-not-finalized' });
        expect(await get('logbook:v2:' + OWNER)).toBe(beforeBytes);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(((await readCompletionFixture()).local)?.guestKindeCompletion).toBeUndefined();
        expect(f.commit).toHaveBeenCalledTimes(1);
    });

    it('refuses completion when original guest ciphertext changed after full remote ACK', async () => {
        const f = await preparedGuestD1Orchestration();
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        const bytes = await get('logbook:v2:' + OWNER);
        await set(guestKey, 'tlb-sealed:v1:guest-replaced-after-readback');
        await expect(finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 6),
        })).rejects.toThrow();
        expect(await get('logbook:v2:' + OWNER)).toBe(bytes);
        expect(((await readCompletionFixture()).local)?.guestKindeCompletion).toBeUndefined();
        expect(await get(ESCROW_KEY)).toMatch(/^tlb-sealed:v1:/);
        expect(f.commit).toHaveBeenCalledTimes(2);
    });

    it('does not persist completion when guest consent is withdrawn inside the final account transaction', async () => {
        const f = await preparedGuestD1Readback();
        const accountBytes = await get('logbook:v2:' + OWNER);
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
        await expect(finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 4),
        })).rejects.toThrow();
        expect(injected).toBe(true);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(ESCROW_KEY)).toBe(escrowBytes);
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(f.commit).toHaveBeenCalledTimes(1);
    });

    it.each(['inspect', 'finalize'] as const)('rejects stale historical completion if escrow disappears during guest proof (%s)', async mode => {
        const f = await preparedGuestD1Readback();
        expect(await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 4),
        })).toMatchObject({ kind: 'account-import-finalized-guest-preserved' });
        const accountBytes = await get('logbook:v2:' + OWNER);
        const verify = guestSource.assertGuestKindeSourceCiphertextUnchanged;
        let injected = false;
        vi.spyOn(guestSource, 'assertGuestKindeSourceCiphertextUnchanged')
            .mockImplementationOnce(async (...args) => {
                await verify(...args);
                await del(ESCROW_KEY);
                injected = true;
            });
        const request = { expected: principal, stillCurrent: () => true };
        await expect(mode === 'inspect'
            ? inspectKindeGuestImportCompletionLocal(request)
            : finalizeKindeGuestImportCandidate({
                ...request, browserCookies: cookie, send: mockedAccess(false, 1),
            })).rejects.toThrow();
        expect(injected).toBe(true);
        expect(await get('logbook:v2:' + OWNER)).toBe(accountBytes);
        expect(await get(ESCROW_KEY)).toBeUndefined();
        expect(await get(guestKey)).toBe(f.guestCopy);
        expect(f.commit).toHaveBeenCalledTimes(1);
    });

    it('does not re-open an owner completion after source consent withdrawal', async () => {
        const f = await preparedGuestD1Orchestration();
        expect(await runKindeGuestImportD1Candidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 60),
        })).toMatchObject({ kind: 'account-readback-confirmed-guest-intact' });
        await finalizeKindeGuestImportCandidate({
            expected: principal, stillCurrent: () => true,
            browserCookies: cookie, send: mockedAccess(false, 15),
        });
        localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
        const ownerBytes = await get('logbook:v2:' + OWNER);
        await expect(inspectKindeGuestImportCompletionLocal({
            expected: principal, stillCurrent: () => true,
        })).rejects.toThrow();
        expect(await get('logbook:v2:' + OWNER)).toBe(ownerBytes);
        expect(await get(guestKey)).toBe(f.guestCopy);
    });

});
