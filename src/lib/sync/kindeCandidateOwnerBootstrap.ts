import equal from 'fast-deep-equal';
import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    readKindeCandidateAccess, type KindeCandidateAccess,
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
    drainPendingJournal = false, retainDeviceVault = true,
}: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
    drainPendingJournal?: boolean;
    retainDeviceVault?: boolean;
}): Promise<BootstrapResult> {
    const principal = { ...expected };
    const owner = userOwner(principal.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => fence.stillCurrent()
        && isKindeAccountLocalFitnessClear(owner, principal.healthConsentRevision);
    const requireCurrent = () => { if (!current()) throw new KindeCandidateBoundaryError(); };
    requireCurrent();
    const request = { send, stillCurrent: current, browserCookies };
    const first = await readKindeCandidateAccess(request);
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
        const pinnedRequest = { send, stillCurrent: scoped, browserCookies };
        const afterProvision = await readKindeCandidateAccess(pinnedRequest);
        verifyAccess(afterProvision, principal, first.legalConsent);

        const hydrate = () => hydrateKindeCandidateArchive({
            expected: principal, stillCurrent: scoped, send, browserCookies,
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
        if ((recovering || transferring) && (replicaOutcome === 'adopted' || replicaOutcome === 'already-active')) {
            hydrated = await hydrate();
        }
        const final = await readKindeCandidateAccess(pinnedRequest);
        verifyAccess(final, principal, first.legalConsent);
        if (!scoped()) throw new KindeCandidateBoundaryError();
        const checkpointRevision = hydrated?.checkpointRevision ?? null;
        const replicaReady = checkpointRevision !== null
            && (replicaOutcome === 'adopted' || replicaOutcome === 'already-active');
        if (drainPendingJournal && replicaReady) {
            // Only a verified checkpoint and active replica may drain a local
            // edit. Keep this bootstrap's vault grant until the same session
            // has reconciled the receipt and returned from the journal bridge.
            const journalOutcome = await deliverKindeCandidateJournal(pinnedRequest);
            if (!scoped()) throw new KindeCandidateBoundaryError();
            if (journalOutcome === 'retry-staged' || journalOutcome === 'reconciliation-required') {
                return { kind: 'delivery-pending', deliveryOutcome: journalOutcome };
            }
            // An ACK covers only the submitted causal batch, not edits that
            // arrived while the response was in flight. Read IndexedDB again
            // under the same vault/session grant before reporting completion.
            const afterDelivery = await readLocal(owner);
            if (!scoped() || !afterDelivery
                || afterDelivery.consentRevision !== principal.healthConsentRevision
                || !equal(afterDelivery.data.legalConsent, first.legalConsent)
                || afterDelivery.cloudIntegrityFence || afterDelivery.cloudflareReplicaClaim
                || afterDelivery.cloudflareReplicaRetirement) {
                throw new KindeCandidateBoundaryError();
            }
            if (afterDelivery.cloudflareDelivery || afterDelivery.pending.length > 0) {
                return {
                    kind: 'journal-pending', checkpointRevision, replicaOutcome,
                    journalOutcome, pendingCount: afterDelivery.pending.length,
                };
            }
            ready = true;
            return {
                kind: 'candidate-observed', checkpointRevision, replicaOutcome,
                journalOutcome, journalDrained: true,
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
