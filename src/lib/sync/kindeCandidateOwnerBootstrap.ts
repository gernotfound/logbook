import equal from 'fast-deep-equal';
import type { KindeArchiveProof } from './kindeArchiveContinuity';
import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    readPinnedKindeFitnessAccess, type KindeCandidateAccess,
} from '../auth/kindeCandidateClient';
import { hydrateKindeCandidateArchive } from './kindeCandidateArchiveHydration';
import { deliverKindeCandidateJournal } from './kindeCandidateJournalBridge';
import { claimKindeCandidateReplica } from './kindeCandidateReplicaClaimBridge';
import { isKindeAccountLocalFitnessClear } from './kindeOwnerLocalFitnessFence';
import { readLocal } from './localArchiveBootstrap';
import { userOwner } from './owner';
import { createAndMigrateVault } from './secureArchiveMigration';
import { hasIntactRetiredReplicaHandoff } from './retiredReplicaHandoff';

type Confirmed = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>;
type Principal = Confirmed['principal'];
type BootstrapResult =
    | { kind: 'candidate-observed'; checkpointRevision: number | null;
        replicaOutcome: Awaited<ReturnType<typeof claimKindeCandidateReplica>>;
        journalOutcome?: 'idle' | 'acknowledged'; journalDrained?: true }
    | { kind: 'journal-pending'; checkpointRevision: number;
        replicaOutcome: 'adopted' | 'already-active';
        journalOutcome: 'idle' | 'acknowledged'; pendingCount: number }
    | { kind: 'delivery-pending'; deliveryOutcome: 'retry-staged' | 'reconciliation-required' };

function verifyAccess(access: KindeCandidateAccess, expected: Principal, legal?: Confirmed['legalConsent']): asserts access is Confirmed {
    if (access.kind !== 'consent-confirmed'
        || access.principal.uid !== expected.uid
        || access.principal.fenceEpoch !== expected.fenceEpoch
        || access.principal.healthConsentRevision !== expected.healthConsentRevision
        || (legal && !equal(access.legalConsent, legal))) throw new KindeCandidateBoundaryError();
}

/**
 * Candidate-only owner bootstrap: trusted consent -> recoverable device vault
 * -> authenticated AEAD hydration and durable D1 replica claim. A later
 * account runtime must independently gate fitness and owner installation;
 * no result here authorizes business writes, journal ACKs or rights erasure.
 * No guest archive is adopted, modified or cleared.
 */
export async function prepareKindeCandidateOwner({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
    drainPendingJournal = false, retainDeviceVault = true, onContinuityProof,
}: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
    drainPendingJournal?: boolean;
    retainDeviceVault?: boolean;
    onContinuityProof?: (proof: KindeArchiveProof) => void;
}): Promise<BootstrapResult> {
    const principal = { ...expected };
    const owner = userOwner(principal.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => fence.stillCurrent()
        && isKindeAccountLocalFitnessClear(owner, principal.healthConsentRevision);
    const requireCurrent = () => { if (!current()) throw new KindeCandidateBoundaryError(); };
    requireCurrent();
    const request = { expected: principal, send, stillCurrent: current, browserCookies };
    const first = await readPinnedKindeFitnessAccess(request);
    verifyAccess(first, principal);
    requireCurrent();

    // Provision only after a trusted first consent. A crash may leave a
    // migrating control; the owner-scoped Web Lock and mirror recover the
    // same non-extractable device key instead of replacing its ciphertext.
    const unlock = await createAndMigrateVault(owner, current);
    const scoped = () => current() && unlock.isCurrent();
    let ready = false;
    try {
        if (!scoped()) throw new KindeCandidateBoundaryError();
        const pinnedRequest = { ...request, stillCurrent: scoped };
        const afterProvision = await readPinnedKindeFitnessAccess(pinnedRequest);
        verifyAccess(afterProvision, principal, first.legalConsent);

        const hydrate = () => hydrateKindeCandidateArchive({
            expected: principal, stillCurrent: scoped, send, browserCookies, onContinuityProof,
        });
        const previous = await readLocal(owner);
        if (!scoped()) throw new KindeCandidateBoundaryError();
        // No generic bootstrap mode may hydrate, claim a replica or drain a
        // journal from an unfinished guest import. Its own recovery path
        // owns those transitions, even when drainPendingJournal is false.
        if (previous?.guestKindeImport && !previous.guestKindeCompletion) {
            throw new KindeCandidateBoundaryError();
        }
        if (previous?.cloudflareDelivery) {
            if (previous.consentRevision !== principal.healthConsentRevision
                || !equal(previous.data.legalConsent, first.legalConsent)) throw new KindeCandidateBoundaryError();
            // The checkpoint cannot replace a baseline while a delivery might
            // already have committed. Reconcile its receipt before scanning and
            // leave any later journal entries for the normal sync path.
            const recoveryRequest = { ...pinnedRequest, recoverStagedFor: principal };
            let deliveryOutcome = await deliverKindeCandidateJournal(recoveryRequest);
            if (!scoped()) throw new KindeCandidateBoundaryError();
            // Only a verified non-commit permits restaging. An explicit drain
            // may try that replacement once without creating a new user intent.
            if (drainPendingJournal && deliveryOutcome === 'retry-staged') {
                deliveryOutcome = await deliverKindeCandidateJournal(recoveryRequest);
                if (!scoped()) throw new KindeCandidateBoundaryError();
            }
            if (deliveryOutcome === 'retry-staged' || deliveryOutcome === 'reconciliation-required') {
                return { kind: 'delivery-pending', deliveryOutcome };
            }
        }
        // Hydration correctly refuses to overwrite a baseline while a claim is
        // staged. Recover that exact request before attempting another scan.
        const recovering = Boolean(previous?.cloudflareReplicaClaim);
        // Hydrating the retired actor before its signed handoff would replay
        // its historical operations against a different cloud frontier.
        const transferring = Boolean(previous && hasIntactRetiredReplicaHandoff(previous));
        let hydrated = recovering || transferring ? null : await hydrate();
        const local = hydrated?.envelope ?? previous;
        if (!scoped() || !local || local.consentRevision !== principal.healthConsentRevision
            || !equal(local.data.legalConsent, first.legalConsent)) throw new KindeCandidateBoundaryError();

        const replicaOutcome = await claimKindeCandidateReplica({
            expected: principal, stillCurrent: scoped, send, browserCookies,
        });
        if (!scoped()) throw new KindeCandidateBoundaryError();
        if (((recovering || transferring) && (replicaOutcome === 'adopted' || replicaOutcome === 'already-active'))
            || (onContinuityProof && replicaOutcome === 'adopted')) {
            // A claim changes both the primary revision and local ciphertext.
            // Only a new authenticated hydration of the adopted replica can
            // establish continuity; never relabel the pre-claim scan.
            hydrated = await hydrate();
        }
        const final = await readPinnedKindeFitnessAccess(pinnedRequest);
        verifyAccess(final, principal, first.legalConsent);
        if (!scoped()) throw new KindeCandidateBoundaryError();
        const checkpointRevision = hydrated?.checkpointRevision ?? null;
        const replicaReady = checkpointRevision !== null
            && (replicaOutcome === 'adopted' || replicaOutcome === 'already-active');
        if (drainPendingJournal && replicaReady) {
            const initialJournal = await readLocal(owner);
            if (!scoped() || !initialJournal || initialJournal.consentRevision !== principal.healthConsentRevision
                || !equal(initialJournal.data.legalConsent, first.legalConsent)
                || initialJournal.cloudIntegrityFence || initialJournal.cloudflareReplicaClaim
                || initialJournal.cloudflareReplicaRetirement || !initialJournal.replica) {
                throw new KindeCandidateBoundaryError();
            }
            // One D1 commit covers at most eight documents. Drain only the
            // pre-existing causal suffix in a bounded foreground pass; a new
            // edit after a receipt belongs to a later, fresh readiness check.
            const initialPending = initialJournal.pending;
            // The final trusted access and this validated IndexedDB read already
            // prove an empty journal. Another Kinde roundtrip cannot attest an
            // absent delivery and can deny a clean owner on quota/network error.
            if (initialPending.length === 0 && !initialJournal.cloudflareDelivery) {
                ready = true;
                return {
                    kind: 'candidate-observed', checkpointRevision, replicaOutcome,
                    journalOutcome: 'idle', journalDrained: true,
                };
            }
            const initialActorSeq = initialJournal.actorSeq;
            let pendingCount = initialPending.length;
            let journalOutcome: 'idle' | 'acknowledged' = 'idle';
            const maxBatches = 16;
            for (let batch = 0; batch < maxBatches; batch += 1) {
                const outcome = await deliverKindeCandidateJournal(pinnedRequest);
                if (!scoped()) throw new KindeCandidateBoundaryError();
                if (outcome === 'retry-staged' || outcome === 'reconciliation-required') {
                    return { kind: 'delivery-pending', deliveryOutcome: outcome };
                }
                journalOutcome = outcome;
                // Receipt ACK, hydration and a concurrent tab may all update
                // the vault. Re-read it after every batch, never trust the
                // number of successful HTTP responses as proof of completion.
                const afterDelivery = await readLocal(owner);
                if (!scoped() || !afterDelivery
                    || afterDelivery.consentRevision !== principal.healthConsentRevision
                    || !equal(afterDelivery.data.legalConsent, first.legalConsent)
                    || afterDelivery.cloudIntegrityFence || afterDelivery.cloudflareReplicaClaim
                    || afterDelivery.cloudflareReplicaRetirement) {
                    throw new KindeCandidateBoundaryError();
                }
                if (!afterDelivery.cloudflareDelivery && afterDelivery.pending.length === 0) {
                    let finalCheckpointRevision = checkpointRevision;
                    if (onContinuityProof) {
                        // The receipt advanced the frontier; capture evidence
                        // from the canonical post-ACK checkpoint, not from the
                        // earlier scan or the receipt alone.
                        const refreshed = await hydrate();
                        if (!scoped()) throw new KindeCandidateBoundaryError();
                        finalCheckpointRevision = refreshed.checkpointRevision;
                        if (refreshed.envelope.pending.length || refreshed.envelope.cloudflareDelivery) {
                            return { kind: 'journal-pending', checkpointRevision: finalCheckpointRevision, replicaOutcome,
                                journalOutcome, pendingCount: refreshed.envelope.pending.length };
                        }
                    }
                    ready = true;
                    return {
                        kind: 'candidate-observed', checkpointRevision: finalCheckpointRevision, replicaOutcome,
                        journalOutcome, journalDrained: true,
                    };
                }
                const remaining = afterDelivery.pending.length;
                // A failed/ambiguous delivery, an identity change or a new
                // local write must not trigger an unbounded replay loop.
                if (afterDelivery.cloudflareDelivery || outcome === 'idle'
                    || remaining >= pendingCount || afterDelivery.actorSeq !== initialActorSeq
                    || !equal(afterDelivery.replica, initialJournal.replica)
                    || !equal(afterDelivery.pending, initialPending.slice(initialPending.length - remaining))) {
                    return {
                        kind: 'journal-pending', checkpointRevision, replicaOutcome,
                        journalOutcome, pendingCount: remaining,
                    };
                }
                pendingCount = remaining;
            }
            const remaining = await readLocal(owner);
            if (!scoped() || !remaining || remaining.consentRevision !== principal.healthConsentRevision) {
                throw new KindeCandidateBoundaryError();
            }
            return {
                kind: 'journal-pending', checkpointRevision, replicaOutcome,
                journalOutcome, pendingCount: remaining.pending.length,
            };
        }
        ready = replicaReady;
        return { kind: 'candidate-observed', checkpointRevision, replicaOutcome };
    } finally {
        // Persisted ciphertext and staged intents survive a failed attempt.
        // A pre-activation React probe must not leave a device key unlocked,
        // even after a complete checkpoint. Release only this attempt's grant.
        if (!ready || !retainDeviceVault) unlock.release();
    }
}
