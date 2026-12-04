import 'fake-indexeddb/auto';
import { clear, get } from 'idb-keyval';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEGAL_VERSIONS } from '../legalVersions';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { initializeLocal, readLocal } from './localArchiveBootstrap';
import { createAndMigrateVault } from './secureArchiveMigration';
import { lockAllVaults } from './secureArchiveSession';
import { commitLocal } from './localSnapshotCommit';
import { acknowledgeThrough } from './localJournalAcknowledgement';
import { stageCloudflareDelivery } from './cloudReplicaDurableDelivery';
import { guestKindeD1AcknowledgementFromReceipt, parseGuestKindeD1Acknowledgement } from './guestKindeD1Acknowledgement';
import { completionForReadback } from './guestKindeAccountCompletionRecord';
import { commitDomainOperations } from './localDomainCommit';
import type { CloudReplicaBatch, CloudReplicaControlSnapshot, CloudReplicaSnapshot } from './cloudReplicaTransport';
import { isKindeGuestImportD1ControlPristine } from '../auth/kindeCandidateGuestTransferD1Preflight';
import { assertDurableProjection } from './localJournalProjectionIntegrity';
import { assertKindeGuestImportJournalExact } from './kindeGuestImportJournalIntegrity';
import { updateArchiveRecord } from './secureArchiveRepository';
import type { LocalEnvelope } from './localEnvelopeValidation';
import { deliverCloudflareJournalCandidate } from './cloudflareJournalCandidate';
import { importRecordForEscrow, parseGuestKindeAccountImportRecord } from './guestKindeAccountImportRecord';
import type { GuestKindeAccountEscrowRecord } from './guestKindeAccountEscrowRecord';

const UID = 'k_' + 'A'.repeat(43);
const OWNER = 'user:' + UID;
const consent = {
    hasAcceptedTerms: true, hasAcceptedHealthData: true,
    acceptedAt: '2026-12-03T10:00:00.000Z',
    privacyVersion: LEGAL_VERSIONS.privacy,
    termsVersion: LEGAL_VERSIONS.terms,
};
const base = (): UserData => UserDataSchema.parse({ legalConsent: consent }) as UserData;
const imported = (): UserData => UserDataSchema.parse({
    legalConsent: consent, profile: { height: '183' },
    history: [{ id: 'guest-workout', date: '2026-12-01',
        routineName: 'Ospite', exercises: [] }],
}) as UserData;
const escrow = (): GuestKindeAccountEscrowRecord => ({
    format: 2, guestCiphertextDigest: 'f'.repeat(64),
    uid: UID, owner: OWNER, writtenAt: '2026-12-03T10:00:00.000Z',
    data: UserDataSchema.parse({ profile: { height: '183' } }) as UserData,
    handoff: {
        format: 1, intentId: 'a'.repeat(32), guestGeneration: 'b'.repeat(32),
        vaultEpoch: 'c'.repeat(32), guestConsentMarker: null,
        sourceRevision: 0, stagedRevision: 1, sourceDigest: 'd'.repeat(64),
        targetUid: UID, fenceEpoch: 1, consentRevision: 1,
        capturedAt: '2026-12-03T10:00:00.000Z',
    },
});
let grant: Awaited<ReturnType<typeof createAndMigrateVault>>;
beforeEach(async () => {
    lockAllVaults();
    localStorage.clear();
    sessionStorage.clear();
    await clear();
    vi.stubGlobal('navigator', {
        onLine: true,
        locks: { request: async (_name: string, _opts: unknown,
            run: () => Promise<unknown>) => run() },
    });
    grant = await createAndMigrateVault(OWNER);
    await initializeLocal(OWNER, base());
});
afterEach(() => {
    grant.release();
    lockAllVaults();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});
function scope(record = importRecordForEscrow(escrow())) {
    return { record, assertReady: (current: NonNullable<Awaited<ReturnType<typeof readLocal>>>) => {
        if (current.pending.length || current.data.profile?.height !== undefined) {
            throw new Error('Account non vuoto');
        }
    } };
}
describe('guest→Kinde atomic account business + journal candidate', () => {
    it('refuses empty D1 business if any retired or active replica has a historical causal dot', () => {
        const pristine = {
            uid: UID, revision: 3, consentRevision: 1, fenceEpoch: 1,
            replicas: { s00: { status: 'active' as const, replicaId: 'replica',
                generation: 1, leaseUntilMs: Date.now() + 10_000,
                checkpointAtMs: Date.now(), lastSeq: 0, checkpointClock: {} } },
        };
        expect(isKindeGuestImportD1ControlPristine(pristine)).toBe(true);
        expect(isKindeGuestImportD1ControlPristine({
            ...pristine, replicas: { ...pristine.replicas,
                s01: { ...pristine.replicas.s00, status: 'retired' as const,
                    replicaId: 'old-replica', lastSeq: 1,
                    checkpointClock: { s01: 1 } } },
        })).toBe(false);
        expect(isKindeGuestImportD1ControlPristine({
            ...pristine, replicas: { s00: { ...pristine.replicas.s00,
                checkpointClock: { s00: 1 } } },
        })).toBe(false);
    });

    it('rehearses representable business before creating an import witness', async () => {
        const original = await readLocal(OWNER);
        expect(original).toBeDefined();
        await expect(assertDurableProjection(original!.data, imported(),
            original!.actorId, original!.actorSeq, original!.clock)).resolves.toBeUndefined();
        expect((await readLocal(OWNER))?.guestKindeImport).toBeUndefined();
    });
    it('rejects device-only conflict metadata before committing guest business', async () => {
        const original = await readLocal(OWNER);
        expect(original).toBeDefined();
        const desired = imported();
        desired.pendingConflicts = {
            nutritionPlanning: { notes: 'Decisione ospite ancora pendente' },
        };
        const before = await get('logbook:v2:' + OWNER);
        await expect(assertDurableProjection(original!.data, desired,
            original!.actorId, original!.actorSeq, original!.clock, false))
            .rejects.toThrow(/non rappresentabili nel journal/);
        expect(await get('logbook:v2:' + OWNER)).toBe(before);
        expect((await readLocal(OWNER))?.guestKindeImport).toBeUndefined();
    });
    it('saves one encrypted business+journal transaction and an untrusted local witness', async () => {
        const original = await readLocal(OWNER);
        expect(original?.revision).toBe(0);
        const operations = await commitLocal(OWNER, imported(), base(), () => true, 0,
            undefined, scope());
        expect(operations.length).toBeGreaterThan(0);
        const saved = await readLocal(OWNER);
        expect(saved?.guestKindeImport).toMatchObject({
            intentId: 'a'.repeat(32), sourceDigest: 'd'.repeat(64),
        });
        expect(saved?.data.profile?.height).toBe('183');
        expect(saved?.pending).toEqual(operations);
        expect(await get('logbook:v2:' + OWNER)).toMatch(/^tlb-sealed:v1:/);
    });
    it('reconstructs the exact original import operations and refuses an added causal replay', async () => {
        // A first D1 writer has already claimed its real replica slot.
        await updateArchiveRecord<LocalEnvelope>(OWNER, current => {
            if (!current) throw new Error('Missing account');
            return { ...current, actorId: 's00', actorSeq: 0, clock: {},
                consentRevision: 1,
                replica: { slot: 's00', replicaId: 'first-import-fixture',
                    generation: 1, leaseUntilMs: Date.now() + 60_000,
                    checkpointAtMs: Date.now() } };
        });
        await commitLocal(OWNER, imported(), base(), () => true, 0,
            undefined, scope());
        const valid = await readLocal(OWNER);
        expect(valid).toBeDefined();
        await expect(assertKindeGuestImportJournalExact(valid!, () => true))
            .resolves.toBeUndefined();
        await updateArchiveRecord<LocalEnvelope>(OWNER, current => {
            if (!current) throw new Error('Missing account');
            return { ...current, pending: [...current.pending, current.pending[0]],
                revision: current.revision + 1 };
        });
        const changed = await readLocal(OWNER);
        const before = await get('logbook:v2:' + OWNER);
        await expect(assertKindeGuestImportJournalExact(changed!, () => true))
            .rejects.toThrow(/differente dal primo commit/);
        expect(await get('logbook:v2:' + OWNER)).toBe(before);
    });

    it('rejects a direct local ACK even with the correct import prefix but no D1 receipt', async () => {
        await updateArchiveRecord<LocalEnvelope>(OWNER, current => {
            if (!current) throw new Error('Missing account');
            return { ...current, actorId: 's00', actorSeq: 0, clock: {},
                consentRevision: 1,
                replica: { slot: 's00', replicaId: 'ack-refusal-test',
                    generation: 1, leaseUntilMs: Date.now() + 60_000,
                    checkpointAtMs: Date.now() } };
        });
        await commitLocal(OWNER, imported(), base(), () => true, 0,
            undefined, scope());
        const initial = (await readLocal(OWNER))!;
        const paths = [...new Set(initial.pending.map(op => op.docPath))];
        const control = {
            uid: UID, revision: 0, fenceEpoch: 1, consentRevision: 1,
            replicas: { s00: { ...initial.replica!, status: 'active' as const,
                lastSeq: 0, checkpointClock: {} } },
        };
        const snapshot = {
            revision: 0, fenceEpoch: 1, consentRevision: 1,
            documents: paths.map(path => ({ path, revision: null, document: null })),
        };
        const staged = await stageCloudflareDelivery(OWNER, initial.pending,
            snapshot, control, initial.replica!, 'unproven-guest-batch',
            new Uint8Array(32).fill(37), () => true);
        const original = await get('logbook:v2:' + OWNER);
        await expect(acknowledgeThrough(
            OWNER, initial.pending.at(-1)!.seq, imported(), [], {},
            { operations: initial.pending, replica: initial.replica!,
                trustedLegalConsent: consent, cloudflareBatchId: staged.batch.batchId },
        )).rejects.toThrow(/ACK guest senza ricevuta D1/);
        expect(await get('logbook:v2:' + OWNER)).toBe(original);
        expect((await readLocal(OWNER))?.guestKindeD1Acknowledgement).toBeUndefined();
    });

    it('rejects forged D1 guest ACK fields and an ACK while the original journal remains pending', async () => {
        const importedWitness = importRecordForEscrow(escrow());
        const ack = {
            format: 1 as const, uid: UID, intentId: importedWitness.intentId,
            sourceDigest: importedWitness.sourceDigest,
            batchId: 'guest-receipt-original',
            replica: { slot: 's00', replicaId: 'ack-refusal-test', generation: 1 },
            fenceEpoch: 1,
            consentRevision: 1, revision: 1, lastSeq: 1,
            acknowledgedAt: '2026-12-03T11:00:00.000Z',
        };
        expect(() => parseGuestKindeD1Acknowledgement({
            ...ack, sourceDigest: 'a'.repeat(64),
        }, OWNER, importedWitness)).toThrow(/ACK D1 guest non valido/);
        expect(() => parseGuestKindeD1Acknowledgement({
            ...ack, fabricated: true,
        }, OWNER, importedWitness)).toThrow(/ACK D1 guest non valido/);
        await commitLocal(OWNER, imported(), base(), () => true, 0,
            undefined, scope(importedWitness));
        const initial = await get('logbook:v2:' + OWNER);
        await updateArchiveRecord<LocalEnvelope>(OWNER, current => {
            if (!current) throw new Error('Missing account');
            return { ...current, guestKindeD1Acknowledgement: ack };
        });
        await expect(readLocal(OWNER)).rejects.toThrow(
            /ACK D1 import incompatibile con un journal non concluso/,
        );
        expect(await get('logbook:v2:' + OWNER)).not.toBe(initial);
    });

    it('does not deliver an import using the ordinary D1 journal without a transfer checkpoint', async () => {
        await commitLocal(OWNER, imported(), base(), () => true, 0,
            undefined, scope());
        const raw = await get('logbook:v2:' + OWNER);
        const remote = {
            control: vi.fn(), read: vi.fn(), commit: vi.fn(),
            receipt: vi.fn(), commitOutcome: vi.fn(), scanAll: vi.fn(),
        } as unknown as Parameters<typeof deliverCloudflareJournalCandidate>[2];
        await expect(deliverCloudflareJournalCandidate(
            OWNER, new Uint8Array(32), remote, 'session-csrf', () => true,
            { consentRevision: 1, fenceEpoch: 1 },
        )).rejects.toThrow(/in attesa di riconciliazione D1/);
        expect(remote.control).not.toHaveBeenCalled();
        expect(await get('logbook:v2:' + OWNER)).toBe(raw);
    });

    it('replays a lost return without resealing or duplicating causal operations', async () => {
        const gate = scope();
        await commitLocal(OWNER, imported(), base(), () => true, 0, undefined, gate);
        const ciphertext = await get('logbook:v2:' + OWNER);
        const after = await readLocal(OWNER);
        const again = await commitLocal(OWNER, imported(), base(), () => true, 0,
            undefined, scope({ ...gate.record, importedAt: '2026-12-03T11:00:00.000Z' }));
        expect(again).toEqual([]);
        expect(await get('logbook:v2:' + OWNER)).toBe(ciphertext);
        expect((await readLocal(OWNER))?.pending).toEqual(after?.pending);
    });
    it('preserves the first ciphertext when a different escrow is presented', async () => {
        const gate = scope();
        await commitLocal(OWNER, imported(), base(), () => true, 0, undefined, gate);
        const raw = await get('logbook:v2:' + OWNER);
        await expect(commitLocal(OWNER, imported(), base(), () => true, 0, undefined,
            scope({ ...gate.record, intentId: 'e'.repeat(32) }))).rejects.toThrow(/diverso/);
        expect(await get('logbook:v2:' + OWNER)).toBe(raw);
    });
    it('fails closed on a concurrent revision or failed account guard', async () => {
        const raw = await get('logbook:v2:' + OWNER);
        await expect(commitLocal(OWNER, imported(), base(), () => true, 1,
            undefined, scope())).rejects.toThrow();
        await expect(commitLocal(OWNER, imported(), base(), () => false, 0,
            undefined, scope())).rejects.toThrow();
        expect(await get('logbook:v2:' + OWNER)).toBe(raw);
        expect((await readLocal(OWNER))?.guestKindeImport).toBeUndefined();
    });
    it('rejects malformed or guest-owned receipt rather than normalizing it', () => {
        const record = importRecordForEscrow(escrow());
        expect(() => parseGuestKindeAccountImportRecord({
            ...record, undocumented: true,
        }, OWNER)).toThrow();
        expect(() => parseGuestKindeAccountImportRecord(record, 'guest')).toThrow();
    });
    it('keeps the import frozen until full completion, then ACKs an ordinary account edit without rewriting the guest receipt', async () => {
        const replica = {
            slot: 's00', replicaId: 'completed-import-device', generation: 1,
            checkpointAtMs: Date.now(), leaseUntilMs: Date.now() + 86_400_000,
        };
        await updateArchiveRecord<LocalEnvelope>(OWNER, current => {
            if (!current) throw new Error('Account vault missing');
            return { ...current, actorId: replica.slot, actorSeq: 0, clock: {},
                consentRevision: 1, replica, revision: current.revision + 1 };
        });
        // The isolated D1 fixture returns an exact-batch receipt for encrypted
        // documents; its cloud root and causal frontier seed the next edit.
        await commitLocal(OWNER, imported(), base());
        const initial = (await readLocal(OWNER))!;
        expect(initial.pending.length).toBeGreaterThan(0);
        const firstControl: CloudReplicaControlSnapshot = {
            uid: UID, revision: 0, fenceEpoch: 1, consentRevision: 1,
            replicas: { s00: { ...replica, status: 'active', lastSeq: 0, checkpointClock: {} } },
        };
        const firstSnapshot: CloudReplicaSnapshot = {
            revision: 0, fenceEpoch: 1, consentRevision: 1,
            documents: [...new Set(initial.pending.map(op => op.docPath))].map(path => ({
                path, revision: null, document: null,
            })),
        };
        const key = new Uint8Array(32).fill(37);
        const makeTransport = (control: CloudReplicaControlSnapshot, snapshot: CloudReplicaSnapshot,
            initialReceiptVisible = true) => {
            let committed: CloudReplicaBatch | null = null;
            let receiptVisible = initialReceiptVisible;
            return {
                revealReceipt: () => { receiptVisible = true; },
                control: vi.fn(async () => control),
                read: vi.fn(async () => snapshot),
                commit: vi.fn(async (batch: CloudReplicaBatch, csrf: string) => {
                    expect(csrf).toBe('synthetic-csrf');
                    committed = structuredClone(batch);
                    return { revision: batch.expectedRevision + 1, lastSeq: batch.lastSeq, replayed: false };
                }),
                receipt: vi.fn(async (batch: CloudReplicaBatch) => {
                    if (!committed || !receiptVisible) return null;
                    expect(batch).toEqual(committed);
                    return { revision: batch.expectedRevision + 1, lastSeq: batch.lastSeq };
                }),
                commitOutcome: vi.fn(async () => ({ outcome: 'inconclusive' as const, currentRevision: control.revision })),
                scanAll: vi.fn(async () => ({
                    revision: control.revision, fenceEpoch: control.fenceEpoch,
                    consentRevision: control.consentRevision, documents: [],
                })),
            };
        };
        const firstD1 = makeTransport(firstControl, firstSnapshot);
        await expect(deliverCloudflareJournalCandidate(
            OWNER, key, firstD1, 'synthetic-csrf', () => true,
            { consentRevision: 1, fenceEpoch: 1, trustedLegalConsent: consent },
        )).resolves.toBe('acknowledged');
        const firstBatch = firstD1.commit.mock.calls[0][0];
        const importedWitness = importRecordForEscrow(escrow());
        const originalAck = guestKindeD1AcknowledgementFromReceipt(importedWitness, firstBatch, {
            revision: 1, lastSeq: firstBatch.lastSeq,
        });
        await updateArchiveRecord<LocalEnvelope>(OWNER, current => {
            if (!current || current.pending.length) throw new Error('First cloud ACK not persisted');
            return { ...current, guestKindeImport: importedWitness,
                guestKindeD1Acknowledgement: originalAck, revision: current.revision + 1 };
        });
        const frozen = await get('logbook:v2:' + OWNER);
        const profilePatch = { type: 'profile.patch' as const, patch: { height: '184' } };
        await expect(commitDomainOperations(OWNER, profilePatch, imported()))
            .rejects.toThrow(/Import guest non finalizzato/);
        await expect(commitLocal(OWNER, { ...imported(), profile: { height: '184' } }, imported()))
            .rejects.toThrow(/Import guest non finalizzato/);
        await expect(deliverCloudflareJournalCandidate(
            OWNER, key, firstD1, 'synthetic-csrf', () => true,
            { consentRevision: 1, fenceEpoch: 1, trustedLegalConsent: consent },
        )).rejects.toThrow(/in attesa di riconciliazione D1/);
        expect(await get('logbook:v2:' + OWNER)).toBe(frozen);

        const completed = completionForReadback({
            imported: importedWitness, ack: originalAck,
            guestCiphertextDigest: escrow().guestCiphertextDigest,
            documentCount: firstBatch.documents.length,
        });
        await updateArchiveRecord<LocalEnvelope>(OWNER, current => {
            if (!current || !current.guestKindeD1Acknowledgement) throw new Error('Guest ACK missing');
            return { ...current, guestKindeCompletion: completed, revision: current.revision + 1 };
        });
        const committed = await commitDomainOperations(OWNER, profilePatch, imported());
        expect(committed.operations.length).toBeGreaterThan(0);
        expect((await readLocal(OWNER))?.guestKindeCompletion).toEqual(completed);

        const root = firstBatch.documents.find(doc => doc.path === '');
        expect(root).toBeDefined();
        const secondControl: CloudReplicaControlSnapshot = {
            ...firstControl, revision: 1,
            replicas: { s00: {
                ...firstControl.replicas.s00,
                lastSeq: firstBatch.lastSeq,
                checkpointClock: { s00: firstBatch.lastSeq },
            } },
        };
        const nextSnapshot: CloudReplicaSnapshot = {
            revision: 1, fenceEpoch: 1, consentRevision: 1,
            documents: [{ path: '', revision: 1, document: root!.document }],
        };
        const nextD1 = makeTransport(secondControl, nextSnapshot, false);
        await expect(deliverCloudflareJournalCandidate(
            OWNER, key, nextD1, 'synthetic-csrf', () => true,
            { consentRevision: 1, fenceEpoch: 1, trustedLegalConsent: consent },
        )).rejects.toThrow(/Ricevuta D1/);
        const uncertain = (await readLocal(OWNER))!;
        expect(uncertain.cloudflareDelivery).toBeDefined();
        expect(uncertain.pending.length).toBeGreaterThan(0);
        expect(uncertain.guestKindeD1Acknowledgement).toEqual(originalAck);
        nextD1.revealReceipt();
        await expect(deliverCloudflareJournalCandidate(
            OWNER, key, nextD1, 'synthetic-csrf', () => true,
            { consentRevision: 1, fenceEpoch: 1, trustedLegalConsent: consent },
        )).resolves.toBe('acknowledged');
        expect(nextD1.commit).toHaveBeenCalledOnce();
        expect(nextD1.receipt).toHaveBeenCalled();
        const saved = (await readLocal(OWNER))!;
        expect(saved.pending).toEqual([]);
        expect(saved.cloudflareDelivery).toBeUndefined();
        expect(saved.data.profile?.height).toBe('184');
        expect(saved.guestKindeImport).toEqual(importedWitness);
        expect(saved.guestKindeD1Acknowledgement).toEqual(originalAck);
        expect(saved.guestKindeCompletion).toEqual(completed);

        // The historic first ACK remains a replay fence for its own replica,
        // even though subsequent correctly sequenced account edits are valid.
        await updateArchiveRecord<LocalEnvelope>(OWNER, current => {
            if (!current) throw new Error('Account vault missing');
            return { ...current, pending: structuredClone(initial.pending),
                revision: current.revision + 1 };
        });
        await expect(readLocal(OWNER)).rejects.toThrow(/ACK D1 import incompatibile/);
    });

});
