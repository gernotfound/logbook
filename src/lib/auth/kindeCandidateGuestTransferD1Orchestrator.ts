import equal from 'fast-deep-equal';
import { readLocal } from '../sync/localArchiveBootstrap';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
import { userOwner } from '../sync/owner';
import { unlockVaultForOwner } from '../sync/secureArchiveSession';
import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    readKindeCandidateAccess, type KindeCandidateAccess,
} from './kindeCandidateClient';
import { deliverKindeGuestImportD1Batch } from './kindeCandidateGuestTransferD1Delivery';
import {
    inspectKindeGuestImportD1Readback, type KindeGuestImportD1Readback,
} from './kindeCandidateGuestTransferD1Readback';
import {
    stageKindeGuestImportD1Batch, stageNextKindeGuestImportD1Batch,
} from './kindeCandidateGuestTransferD1Stage';

type Principal = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>['principal'];

export type KindeGuestImportD1RunOutcome =
    | KindeGuestImportD1Readback
    // An authentic D1 ACK was recorded, but an independent source check
    // failed before readback. This is NOT a complete readback or a purge grant.
    | { kind: 'account-batch-acknowledged-guest-diverged' }
    | { kind: 'receipt-recovery-required' }
    | { kind: 'journal-absent-unconfirmed' };

/** Progress originates at durable journal/receipt/readback boundaries only. */
export type KindeGuestImportD1Progress =
    | { kind: 'batch-prepared' }
    | { kind: 'batch-acknowledged'; acknowledgedBatches: number }
    | { kind: 'prefix-confirmed'; confirmedDocumentCount: number; remainingDocumentCount: number }
    | { kind: 'readback-confirmed'; documentCount: number };

/**
 * Explicit, non-UI guest import candidate. Each step reads the authenticated
 * owner vault afresh; immutable staging, receipt-first delivery, journal ACK
 * and full D1 readback remain in their independently fenced boundaries.
 *
 * A failed or ambiguous network request ends THIS invocation: re-entry must
 * first discover the original persisted ciphertext and its receipt. A capped
 * invocation can stop after an independently verified prefix and be resumed
 * without creating an alternate writer or journal. No result authorizes
 * guest cleanup, account cutover or public fitness activation.
 */
export async function runKindeGuestImportD1Candidate({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
    maxBatches = 4, onProgress,
}: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
    maxBatches?: number;
    onProgress?: (progress: KindeGuestImportD1Progress) => void;
}): Promise<KindeGuestImportD1RunOutcome> {
    if (!Number.isSafeInteger(maxBatches) || maxBatches < 1 || maxBatches > 16) {
        throw new Error('Numero di batch guest non valido: journal preservato.');
    }
    const owner = userOwner(expected.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => fence.stillCurrent()
        && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision);
    const requireCurrent = () => {
        if (!current()) throw new KindeCandidateBoundaryError();
    };
    const request = { expected, stillCurrent: current, send, browserCookies };
    // A readable CSRF cookie is not Kinde authorization. Authenticate the
    // account and its independent health consent BEFORE opening its vault.
    const first = await readKindeCandidateAccess({
        stillCurrent: current, send, browserCookies,
    });
    requireCurrent();
    if (first.kind !== 'consent-confirmed'
        || !equal(first.principal, expected)) throw new KindeCandidateBoundaryError();
    const inspectOwner = async () => {
        requireCurrent();
        const grant = await unlockVaultForOwner(owner, current);
        try {
            requireCurrent();
            const local = await readLocal(owner);
            requireCurrent();
            return local;
        } finally {
            grant.release();
        }
    };
    let acknowledgedBatches = 0;
    // A React listener cannot invalidate an already committed D1 receipt.
    // These callbacks are informational; only the returned verified outcome
    // governs completion and no callback authorizes account or guest cleanup.
    const report = (progress: KindeGuestImportD1Progress) => {
        if (!current()) return;
        try { onProgress?.(progress); } catch { /* Presentation does not control durable recovery. */ }
    };
    // At most a stage and a delivery per batch, plus final readback.
    // A changed tab/session never drives an unbounded retry loop.
    for (let step = 0; step < 2 * maxBatches + 2; step++) {
        const local = await inspectOwner();
        if (!local?.guestKindeImport || local.cloudIntegrityFence
            || local.cloudflareReplicaClaim || local.cloudflareReplicaRetirement
            || local.cloudflareReplicaCancellation) {
            return { kind: 'reconciliation-required' };
        }
        if (local.cloudflareDelivery) {
            if (acknowledgedBatches >= maxBatches) {
                return { kind: 'reconciliation-required' };
            }
            const result = await deliverKindeGuestImportD1Batch(request);
            requireCurrent();
            if (result === 'account-prefix-acknowledged-guest-consent-unavailable'
                || result === 'account-acknowledged-guest-consent-unavailable') {
                return { kind: 'guest-source-consent-unavailable' };
            }
            if (result === 'account-prefix-acknowledged-guest-diverged'
                || result === 'account-acknowledged-guest-diverged') {
                return { kind: 'account-batch-acknowledged-guest-diverged' };
            }
            if (result !== 'account-prefix-acknowledged-guest-intact'
                && result !== 'account-acknowledged-guest-intact') {
                return { kind: 'reconciliation-required' };
            }
            acknowledgedBatches++;
            report({ kind: 'batch-acknowledged', acknowledgedBatches });
            continue;
        }
        if (local.guestKindeD1Acknowledgement) {
            // An ACK is not cloud recoverability. Verify the ENTIRE current
            // prefix from the original escrow before continuing or returning.
            const observation = await inspectKindeGuestImportD1Readback(request);
            requireCurrent();
            if (observation.kind !== 'account-prefix-confirmed-guest-intact') {
                if (observation.kind === 'account-readback-confirmed-guest-intact') {
                    report({ kind: 'readback-confirmed', documentCount: observation.documentCount });
                }
                return observation.kind === 'account-ack-required'
                    ? { kind: 'reconciliation-required' } : observation;
            }
            report({ kind: 'prefix-confirmed', confirmedDocumentCount: observation.confirmedDocumentCount,
                remainingDocumentCount: observation.remainingDocumentCount });
            if (acknowledgedBatches >= maxBatches) return observation;
            const staged = await stageNextKindeGuestImportD1Batch(request);
            requireCurrent();
            if (staged.kind !== 'staged') return { kind: 'reconciliation-required' };
            report({ kind: 'batch-prepared' });
            continue;
        }
        if (local.pending.length === 0) return { kind: 'journal-absent-unconfirmed' };
        if (acknowledgedBatches >= maxBatches) return { kind: 'reconciliation-required' };
        // This is the ONLY caller that opts into the initial partial prefix;
        // the normal preflight/stager remains fail-closed for >8 documents.
        const staged = await stageKindeGuestImportD1Batch({
            ...request, allowPartialImport: true,
        });
        requireCurrent();
        if (staged.kind === 'staged') {
            report({ kind: 'batch-prepared' });
            continue;
        }
        if (staged.kind === 'receipt-recovery-required'
            || staged.kind === 'journal-absent-unconfirmed') return staged;
        return { kind: 'reconciliation-required' };
    }
    return { kind: 'reconciliation-required' };
}
