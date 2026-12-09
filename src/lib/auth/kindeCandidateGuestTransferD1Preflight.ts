import equal from 'fast-deep-equal';
import type { UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { hasUserData } from '../merge';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { assertGuestKindeSourceCiphertextUnchanged } from '../sync/guestKindeSourceCiphertext';
import { sameGuestKindeImport, importRecordForEscrow } from '../sync/guestKindeAccountImportRecord';
import { inspectKindeCandidateCloudCheckpoint } from '../sync/kindeCandidateCheckpointBridge';
import { createGuestKindeD1ReadFence } from './kindeCandidateGuestTransferD1ReadFence';
import { createCloudflareReplicaTransport, type CloudReplicaControlSnapshot } from '../sync/cloudReplicaTransport';
import { readLocal } from '../sync/localArchiveBootstrap';
import { assertKindeGuestImportJournalExact } from '../sync/kindeGuestImportJournalIntegrity';
import { planGuestKindeImportBatches } from '../sync/guestKindeImportBatchSchedule';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
import { userOwner } from '../sync/owner';
import { unlockVaultForOwner } from '../sync/secureArchiveSession';
import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    readKindeCandidateAccess, type KindeCandidateAccess,
} from './kindeCandidateClient';

type Confirmed = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>;
type Principal = Confirmed['principal'];

/** Pristine means no historical D1 writer or checkpoint clock, even retired. */
export function isKindeGuestImportD1ControlPristine(control: CloudReplicaControlSnapshot): boolean {
    return Object.values(control.replicas).every(entry =>
        entry.lastSeq === 0 && Object.keys(entry.checkpointClock).length === 0);
}

export type KindeGuestImportD1Preflight =
    | { kind: 'ready-to-prepare'; checkpointRevision: number; pendingCount: number }
    | { kind: 'multi-batch-required'; batchesRequired: number; documentCount: number; pendingCount: number }
    | { kind: 'receipt-recovery-required' }
    | { kind: 'journal-absent-unconfirmed' }
    | { kind: 'reconciliation-required' };

/**
 * Read-only gate for the FIRST guest-import D1 batch. It cannot emit a key,
 * stage ciphertext, create membership, send a batch or acknowledge anything.
 * A clear result is an observation that can expire immediately, NOT a writer
 * permit: the future writer must repeat D1 CAS and source/owner guards.
 */
export async function inspectKindeGuestImportD1Preflight({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<KindeGuestImportD1Preflight> {
    const owner = userOwner(expected.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => fence.stillCurrent()
        && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision);
    const check = () => { if (!current()) throw new KindeCandidateBoundaryError(); };
    check();
    const request = { stillCurrent: current, send, browserCookies };
    const first = await readKindeCandidateAccess(request);
    if (first.kind !== 'consent-confirmed'
        || !equal(first.principal, expected)) throw new KindeCandidateBoundaryError();
    check();
    // An ordinary preflight cannot create a new device DEK or overwrite
    // an orphan. Unlock the existing account vault and release this grant.
    const grant = await unlockVaultForOwner(owner, current);
    const scoped = () => current() && grant.isCurrent();
    const requireScoped = () => { if (!scoped()) throw new KindeCandidateBoundaryError(); };
    const readback = createGuestKindeD1ReadFence(scoped, send);
    try {
        requireScoped();
        const escrow = await readGuestKindeAccountEscrow(owner);
        const initial = await readLocal(owner);
        requireScoped();
        if (!escrow || !initial || !initial.guestKindeImport
            || escrow.uid !== expected.uid
            || escrow.handoff.fenceEpoch !== expected.fenceEpoch
            || escrow.handoff.consentRevision !== expected.healthConsentRevision
            || !sameGuestKindeImport(initial.guestKindeImport, importRecordForEscrow(escrow))
            || initial.consentRevision !== expected.healthConsentRevision
            || !equal(initial.data.legalConsent, first.legalConsent)
            || initial.cloudIntegrityFence || initial.cloudflareReplicaClaim
            || initial.cloudflareReplicaRetirement || initial.cloudflareReplicaCancellation) {
            throw new KindeCandidateBoundaryError();
        }
        await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
        if (initial.cloudflareDelivery) {
            if (initial.cloudflareDelivery.batch.expectedFenceEpoch !== expected.fenceEpoch
                || initial.cloudflareDelivery.batch.consentRevision !== expected.healthConsentRevision) {
                throw new KindeCandidateBoundaryError();
            }
            return { kind: 'receipt-recovery-required' };
        }
        if (!initial.pending.length) return { kind: 'journal-absent-unconfirmed' };
        const proposed = UserDataSchema.parse({
            ...structuredClone(escrow.data), legalConsent: first.legalConsent,
        }) as UserData;
        if (!equal(initial.data, proposed)
            || hasUserData(initial.baseline)
            || !equal(initial.baseline.legalConsent, first.legalConsent)
            || Object.keys(initial.syncMetaByDocument).length !== 0
            || initial.pending.some(op => op.actorId !== initial.actorId)
            || !initial.replica || initial.actorId !== initial.replica.slot
            || initial.replica.leaseUntilMs <= Date.now()) {
            return { kind: 'reconciliation-required' };
        }
        await assertKindeGuestImportJournalExact(initial, scoped);
        requireScoped();
        const transport = createCloudflareReplicaTransport(readback.send);
        const control = await transport.control();
        requireScoped();
        const member = control.replicas[initial.replica.slot];
        if (control.uid !== expected.uid
            || control.fenceEpoch !== expected.fenceEpoch
            || control.consentRevision !== expected.healthConsentRevision
            || !member || member.status !== 'active'
            || member.replicaId !== initial.replica.replicaId
            || member.generation !== initial.replica.generation
            || member.leaseUntilMs !== initial.replica.leaseUntilMs
            || member.checkpointAtMs !== initial.replica.checkpointAtMs
            || member.leaseUntilMs <= Date.now()
            || !isKindeGuestImportD1ControlPristine(control)) {
            return { kind: 'reconciliation-required' };
        }
        const observation = await inspectKindeCandidateCloudCheckpoint({
            expected, stillCurrent: readback.current, send: readback.send,
            browserCookies, keyPurpose: 'recovery-inspect',
        });
        requireScoped();
        if (!equal(observation.legalConsent, first.legalConsent)
            || observation.checkpoint.fenceEpoch !== expected.fenceEpoch
            || observation.checkpoint.consentRevision !== expected.healthConsentRevision
            || observation.checkpoint.revision !== control.revision
            // Cleared business can still hide durable tombstones/causal history.
            || observation.checkpoint.documents.size !== 0) {
            return { kind: 'reconciliation-required' };
        }
        const again = await transport.control();
        const after = await readKindeCandidateAccess({
            ...request, stillCurrent: readback.current, send: readback.send,
        });
        requireScoped();
        const latest = await readLocal(owner);
        await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
        if (after.kind !== 'consent-confirmed'
            || !equal(after.principal, expected)
            || !equal(after.legalConsent, first.legalConsent)
            || !equal(control, again) || !equal(initial, latest)) {
            return { kind: 'reconciliation-required' };
        }
        const schedule = planGuestKindeImportBatches(initial.pending);
        if (schedule.batchesRequired > 1) {
            // A valid guest with many months is not an account conflict.
            // No single batch may be staged until a receipt-chained,
            // crash-resumable multi-batch importer is implemented.
            return { kind: 'multi-batch-required', ...schedule };
        }
        return {
            kind: 'ready-to-prepare', checkpointRevision: control.revision,
            pendingCount: initial.pending.length,
        };
    } catch (error) {
        readback.throwIfGuestConsentLost();
        throw error;
    } finally {
        grant.release();
    }
}
