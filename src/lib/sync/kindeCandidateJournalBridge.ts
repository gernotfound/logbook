import { captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    readKindeCandidateAccess, readPinnedKindeFitnessAccess, type KindeCandidateAccess } from '../auth/kindeCandidateClient';
import { isKindeAccountLocalFitnessClear } from './kindeOwnerLocalFitnessFence';
import { readBrowserValueStrict } from './browserStorage';
import { readLocal } from './localArchiveBootstrap';
import { userOwner } from './owner';
import { acquireCloudflareAccountKeyCandidate } from './cloudflareAccountKeyCandidate';
import { deliverCloudflareJournalCandidate } from './cloudflareJournalCandidate';
import { createCloudflareReplicaTransport } from './cloudReplicaTransport';
import { requireUnlockedLocalKey } from './secureArchiveSession';

type JournalOutcome = Awaited<ReturnType<typeof deliverCloudflareJournalCandidate>>;
type ConsentingPrincipal = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>['principal'];
/**
 * Pre-activation Kinde → consent → ADK → durable D1 journal bridge.
 *
 * The caller must supply a realm/session-generation guard; this boundary also
 * pins the random D1 CSRF cookie and refuses a simultaneous guest archive.
 * Neither the Worker response nor a UID alone authorizes an owner switch.
 * Existing durable delivery code alone decides when a receipt permits ACK.
 *
 * This module is NOT wired to the Firebase AuthProvider or public routes.
 * It never provisions an account vault, adopts a replica or clears local data.
 */
export async function deliverKindeCandidateJournal({
    stillCurrent, send = fetch, browserCookies = () => document.cookie, expected, recoverStagedFor,
}: {
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
    expected?: Readonly<ConsentingPrincipal>;
    recoverStagedFor?: Readonly<ConsentingPrincipal>;
}): Promise<JournalOutcome> {
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => {
        try {
            if (!fence.stillCurrent()) return false;
            const guestFlag = readBrowserValueStrict('logbook_is_guest');
            return guestFlag === null || guestFlag === 'false';
        } catch { return false; }
    };
    if (!current()) throw new KindeCandidateBoundaryError();

    // A live, signed first-consent check is necessary even when there is
    // already an encrypted local delivery intent.
    const request = { send, stillCurrent: current, browserCookies };
    const principal = recoverStagedFor ?? expected;
    const access = principal
        ? await readPinnedKindeFitnessAccess({ ...request, expected: principal })
        : await readKindeCandidateAccess(request);
    if (access.kind !== 'consent-confirmed' || !current()) {
        throw new KindeCandidateBoundaryError();
    }
    const { uid, fenceEpoch, healthConsentRevision } = access.principal;
    const stagedOnly = recoverStagedFor !== undefined;
    if (recoverStagedFor && (recoverStagedFor.uid !== uid
        || recoverStagedFor.fenceEpoch !== fenceEpoch
        || recoverStagedFor.healthConsentRevision !== healthConsentRevision)) {
        throw new KindeCandidateBoundaryError();
    }
    const owner = userOwner(uid);
    const fitnessCurrent = () => current() && isKindeAccountLocalFitnessClear(owner, healthConsentRevision);
    if (!fitnessCurrent()) throw new KindeCandidateBoundaryError();
    const deviceKey = requireUnlockedLocalKey(owner);
    // A genuine D1 receipt can arrive after the vault has been reopened
    // without a cookie change. Only a fresh delivery may use that receipt.
    const scoped = () => {
        try { return fitnessCurrent() && requireUnlockedLocalKey(owner) === deviceKey; }
        catch { return false; }
    };
    const local = await readLocal(owner);
    if (!scoped() || !local || local.consentRevision !== healthConsentRevision || local.cloudIntegrityFence
        || local.cloudflareReplicaClaim || local.cloudflareReplicaRetirement) {
        throw new KindeCandidateBoundaryError();
    }
    // No key request, storage mutation or fake cloud-success state for an
    // empty local journal. Hydration and replica claim have separate gates.
    if (!local.cloudflareDelivery && (stagedOnly || local.pending.length === 0)) return 'idle';

    const key = await acquireCloudflareAccountKeyCandidate({
        expected: { uid, fenceEpoch, consentRevision: healthConsentRevision },
        purpose: 'sync', stillCurrent: scoped, csrfToken: () => fence.csrfToken, send,
    });
    try {
        if (!scoped()) throw new KindeCandidateBoundaryError();
        const result = await deliverCloudflareJournalCandidate(
            owner, key, createCloudflareReplicaTransport(send), fence.csrfToken, scoped,
            {
                consentRevision: healthConsentRevision, fenceEpoch,
                trustedLegalConsent: access.legalConsent,
                ...(stagedOnly ? { stagedOnly } : {}),
            },
        );
        if (!scoped()) throw new KindeCandidateBoundaryError();
        return result;
    } finally {
        // The ADK is an operation-scoped capability; never retain it in
        // IndexedDB, React or a module singleton, including on lost ACK.
        key.fill(0);
    }
}
