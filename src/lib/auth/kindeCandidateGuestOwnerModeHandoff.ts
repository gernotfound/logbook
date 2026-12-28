import equal from 'fast-deep-equal';
import { get } from 'idb-keyval';
import { useAppStore } from '../../store/useAppStore';
import { writeBrowserValue } from '../sync/browserStorage';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import {
    assertGuestKindeSourceCiphertextUnchanged, isGuestKindeTransferHealthConsentClear,
} from '../sync/guestKindeSourceCiphertext';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { readLocal } from '../sync/localArchiveBootstrap';
import { userOwner } from '../sync/owner';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { getArchiveRecord } from '../sync/secureArchiveRepository';
import { lockVault } from '../sync/secureArchiveSession';
import {
    captureSession, invalidateSession, isActiveGuestSession, isCurrentSession,
} from '../sync/session';
import { readTabSnapshotState } from '../sync/tabSnapshotCausality';
import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    readKindeCandidateAccess,
} from './kindeCandidateClient';
import { accountLocallySafe } from './kindeCandidateGuestTransferAccountEscrow';
import { inspectKindeGuestOwnerSwitchPreflight } from './kindeCandidateGuestOwnerSwitchPreflight';
import { inspectKindeGuestTransferReservation } from './kindeCandidateGuestTransferIntent';
import { assertGuestTransferSessionWitness } from './kindeCandidateGuestTransferPreflight';

/**
 * Leave guest mode after a fresh Kinde/consent/escrow
 * observation, then repeat every destructive-adjacent boundary while holding
 * the guest lifecycle lock. Never purge the guest, revoke its generation, copy
 * business into an account or treat a preflight result as authorization.
 *
 * The account escrow was already independently encrypted before this call.
 * The single localStorage guest-mode write is the recovery pivot: a crash
 * before it leaves the guest active, a crash after it leaves the escrow for
 * account-side D1 import. The original guest ciphertext and generation remain
 * available but frozen; kindeCandidateGuestModeRecovery restores that view
 * after lost Kinde access.
 */
export async function selectKindeGuestAccountModeCandidate({
    stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<Readonly<{
    kind: 'account-mode-selected-guest-preserved';
    reloadRequired: true;
    uid: string;
    intentId: string;
}>> {
    const session = captureSession();
    const guestCurrent = () => stillCurrent() && session.owner === 'guest'
        && isCurrentSession(session) && isActiveGuestSession()
        && isGuestKindeTransferHealthConsentClear();
    if (!guestCurrent()) throw new KindeCandidateBoundaryError();

    // This is only diagnostic; the decision is re-attested inside the lock.
    const pre = await inspectKindeGuestOwnerSwitchPreflight({
        stillCurrent: guestCurrent, send, browserCookies,
    });
    if (!guestCurrent()) throw new KindeCandidateBoundaryError();
    const fence = captureKindeCandidateSessionFence({
        stillCurrent: guestCurrent, browserCookies,
    });
    const first = await readKindeCandidateAccess({
        stillCurrent: fence.stillCurrent, send, browserCookies,
    });
    if (!fence.stillCurrent() || first.kind !== 'consent-confirmed'
        || first.principal.uid !== pre.targetUid) {
        throw new KindeCandidateBoundaryError();
    }
    const owner = userOwner(first.principal.uid);
    const safe = () => fence.stillCurrent()
        && accountLocallySafe(owner, first.principal.healthConsentRevision);
    if (!safe()) throw new KindeCandidateBoundaryError();

    const grant = await createAndMigrateVault(owner, safe);
    const scoped = () => safe() && grant.isCurrent();
    try {
        return await withGuestLifecycleLock(async () => {
            if (!scoped()) throw new KindeCandidateBoundaryError();
            const reservation = inspectKindeGuestTransferReservation();
            if (reservation.kind !== 'own-tab' || reservation.expired
                || reservation.intent.mode !== 'register'
                || reservation.intent.id !== pre.intentId) {
                throw new KindeCandidateBoundaryError();
            }
            const source = await readLocal('guest');
            const marker = source?.guestKindeHandoff;
            if (!scoped() || !source || !marker
                || !equal(source.guestKindeHandoff, marker)
                || marker.stagedRevision !== source.revision
                || marker.intentId !== reservation.intent.id
                || marker.targetUid !== first.principal.uid
                || marker.fenceEpoch !== first.principal.fenceEpoch
                || marker.consentRevision !== first.principal.healthConsentRevision
                || marker.sourceDigest !== pre.sourceDigest
                || !equal(reservation.intent.source, {
                    guestGeneration: marker.guestGeneration,
                    sourceRevision: marker.sourceRevision,
                    vaultEpoch: marker.vaultEpoch,
                    guestConsentMarker: marker.guestConsentMarker,
                })) {
                throw new KindeCandidateBoundaryError();
            }
            // An account envelope, even one whose business looks empty, is never
            // adopted here. The only one allowed is what this same transfer left
            // when it was interrupted: the import resumes and proves it.
            const accountArchive = await get<unknown>('logbook:v2:' + owner);
            if (accountArchive !== undefined) {
                const [{ inspectOnlineGuestLocalAdmission }, { parseArchive }] = await Promise.all([
                    import('../sync/onlineGuestImport'), import('../sync/onlineSessionLocal'),
                ]);
                if (await inspectOnlineGuestLocalAdmission({
                    owner, current: scoped, fenceEpoch: first.principal.fenceEpoch,
                    consentRevision: first.principal.healthConsentRevision,
                }) !== 'escrow-present') throw new KindeCandidateBoundaryError();
                // The import marks its archive in a second write: before that it is still empty.
                const opened = parseArchive(await getArchiveRecord<unknown>(owner), owner);
                if (!opened.guestImport && (opened.pending || opened.documents.length > 0
                    || opened.serverRevision !== 1)) throw new KindeCandidateBoundaryError();
            }
            const escrow = await readGuestKindeAccountEscrow(owner);
            const guestData = structuredClone(source.data);
            delete guestData.legalConsent;
            if (!scoped() || !escrow || escrow.uid !== first.principal.uid
                || !equal(escrow.handoff, marker)
                || !equal(escrow.data, JSON.parse(JSON.stringify(guestData)))) {
                throw new KindeCandidateBoundaryError();
            }
            await assertGuestKindeSourceCiphertextUnchanged(
                escrow.guestCiphertextDigest, scoped,
            );
            await assertGuestTransferSessionWitness(
                reservation.intent, first.principal, fence, send,
            );
            const last = await readKindeCandidateAccess({
                stillCurrent: scoped, send, browserCookies,
            });
            if (!scoped() || last.kind !== 'consent-confirmed'
                || !equal(last.principal, first.principal)
                || !equal(last.legalConsent, first.legalConsent)
                || (await get<unknown>('logbook:v2:' + owner)) !== accountArchive) {
                throw new KindeCandidateBoundaryError();
            }
            await assertGuestKindeSourceCiphertextUnchanged(
                escrow.guestCiphertextDigest, scoped,
            );

            // Keep the reservation and RAM witnesses after the last await:
            // a queued edit or storage event may run during the IDB/hash
            // checks. No asynchronous work may separate this check and pivot.
            const latest = inspectKindeGuestTransferReservation();
            const inMemory = useAppStore.getState();
            const tab = readTabSnapshotState(session);
            if (!scoped() || latest.kind !== 'own-tab' || latest.expired
                || !equal(latest.intent, reservation.intent)
                || inMemory.localPersistenceBlocked || inMemory.syncing
                || inMemory.dataOwner !== 'guest' || !inMemory.userData
                || inMemory.localWorkout !== null
                || !tab || tab.dirty || !equal(tab.base, inMemory.userData)) {
                throw new KindeCandidateBoundaryError();
            }

            // The guest archive, handoff, escrow, local journal and device
            // keys are intentionally untouched. Browser mode changes once;
            // subsequent account-side work MUST revalidate Kinde and D1.
            writeBrowserValue('logbook_is_guest', 'false');
            invalidateSession();
            lockVault('guest');
            useAppStore.getState().resetStore();
            return {
                kind: 'account-mode-selected-guest-preserved',
                reloadRequired: true,
                uid: first.principal.uid,
                intentId: reservation.intent.id,
            };
        });
    } finally {
        grant.release();
    }
}
