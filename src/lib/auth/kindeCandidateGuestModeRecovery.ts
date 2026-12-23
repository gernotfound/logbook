import equal from 'fast-deep-equal';
import { get, getMany } from 'idb-keyval';
import { useAppStore } from '../../store/useAppStore';
import { findPendingAccountDeletion } from '../sync/accountGate';
import { readBrowserValueStrict, writeBrowserValue } from '../sync/browserStorage';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { isGuestKindeTransferHealthConsentClear } from '../sync/guestKindeSourceCiphertext';
import { guestKindeAccountEscrowStorageKey } from '../sync/guestKindeAccountEscrowRecord';
import type { GuestKindeHandoffRecord } from '../sync/guestKindeHandoffRecord';
import { userOwner } from '../sync/owner';
import { readLocal } from '../sync/localArchiveBootstrap';
import { SEALED_LOCAL_PREFIX } from '../sync/secureArchiveCipher';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { lockVault, readVaultControl, unlockVaultForOwner } from '../sync/secureArchiveSession';
import {
    activateGuestSession, captureSession, GUEST_REVOCATION_KEY,
    GUEST_SESSION_KEY, invalidateSession, isActiveGuestSession, isCurrentSession,
} from '../sync/session';
import { computeKindeGuestHandoffSourceDigest } from './kindeCandidateGuestTransferHandoff';
import { readKindeGuestTransferIntentForModeRecovery,
    type KindeGuestTransferIntent } from './kindeCandidateGuestTransferIntent';
import { captureKindeCandidateSessionFence, KindeCandidateBoundaryError } from './kindeCandidateClient';
import type { proveKindeOnlineDivergentGuest } from './kindeOnlineFitnessReadiness';

const GUEST = 'logbook:v2:guest';
const MAX_GUEST_CIPHERTEXT_LENGTH = 64 * 1024 * 1024;

type GuestModeRecovery = Readonly<{
    kind: 'original-guest-mode-restored-reload-required';
    generation: string;
    intentId: string;
}>;

type DivergentGuestProof = {
    handoff: GuestKindeHandoffRecord;
    accountKey: string;
    accountBytes: string;
    escrowKey: string;
    escrowBytes: string;
};

type PrepareDivergentGuest = (
    intent: KindeGuestTransferIntent, guestBytes: string, current: () => boolean,
) => Promise<DivergentGuestProof>;

/**
 * Candidate ONLY: recover the ORIGINAL guest view after an interrupted mode
 * change, even without a Kinde cookie. The original guest session generation,
 * health consent, vault and authenticated handoff marker must all survive.
 *
 * The reservation MUST remain present: it freezes synchronous device drafts
 * while the immutable guest handoff freezes IndexedDB business writes.
 * Recovery never clears either marker, sends data to D1, or claims account
 * consent. Guest mode remains read-only until an explicit, separately verified
 * cancellation or account import resolution.
 */
export async function reopenOriginalKindeGuestViewCandidate({
    stillCurrent = () => true,
}: { stillCurrent?: () => boolean } = {}): Promise<GuestModeRecovery> {
    return reopenGuestView(stillCurrent);
}

/** Attests the exact receipt and complete encrypted server head without
 * touching either archive. */
export async function reopenKindeOnlineGuestViewForReconciliation(
    options: Omit<Parameters<typeof proveKindeOnlineDivergentGuest>[0], 'intentId'>,
): Promise<GuestModeRecovery> {
    const fence = captureKindeCandidateSessionFence(options);
    return reopenGuestView(fence.stillCurrent, async (intent, _guestBytes, modeCurrent) => {
        const owner = userOwner(options.expected.uid);
        const accountKey = 'logbook:v2:' + owner;
        const escrowKey = guestKindeAccountEscrowStorageKey(owner);
        const [accountBytes, escrowBytes] = await getMany<unknown>([accountKey, escrowKey]);
        if (!modeCurrent() || typeof accountBytes !== 'string'
            || typeof escrowBytes !== 'string') throw new KindeCandidateBoundaryError();
        const { proveKindeOnlineDivergentGuest: prove } = await import('./kindeOnlineFitnessReadiness');
        const handoff = await prove({ ...options, intentId: intent.id, stillCurrent: modeCurrent });
        return { handoff, accountKey, accountBytes, escrowKey, escrowBytes };
    });
}

async function reopenGuestView(
    stillCurrent: () => boolean, prepareDivergent?: PrepareDivergentGuest,
): Promise<GuestModeRecovery> {
    return withGuestLifecycleLock(async () => {
        const accountModeCurrent = () => stillCurrent()
            && readBrowserValueStrict('logbook_is_guest') === 'false'
            && readBrowserValueStrict(GUEST_REVOCATION_KEY) === null
            && isGuestKindeTransferHealthConsentClear()
            && findPendingAccountDeletion() === null;
        const ramIsEmpty = () => {
            const state = useAppStore.getState();
            return state.userData === null && state.localWorkout === null
                && !state.localPersistenceBlocked && !state.syncing;
        };
        if (!accountModeCurrent()) {
            throw new Error('Ripresa ospite non verificabile: archivi preservati.');
        }
        const generation = readBrowserValueStrict(GUEST_SESSION_KEY);
        const intent = readKindeGuestTransferIntentForModeRecovery();
        if (!intent || intent.mode !== 'register'
            || intent.source.guestGeneration !== generation
            || intent.source.guestConsentMarker !== readBrowserValueStrict(
                'logbook:v2:guest:health-consent-withdrawal',
            )) {
            throw new Error('Prenotazione originale non verificabile: archivi preservati.');
        }
        const raw = await get<unknown>(GUEST);
        if (!accountModeCurrent() || !generation || !/^[0-9a-f]{32}$/.test(generation)
            || readBrowserValueStrict(GUEST_SESSION_KEY) !== generation
            || !equal(readKindeGuestTransferIntentForModeRecovery(), intent)
            || typeof raw !== 'string' || !raw.startsWith(SEALED_LOCAL_PREFIX)
            || raw.length > MAX_GUEST_CIPHERTEXT_LENGTH
            || !ramIsEmpty()) {
            throw new Error('Archivio o sessione ospite non verificabili: nessun ripristino.');
        }

        const divergent = prepareDivergent
            ? await prepareDivergent(intent, raw, accountModeCurrent) : null;
        const sameArchives = async () => {
            if (!divergent) return (await get<unknown>(GUEST)) === raw;
            const latest = await getMany<unknown>([GUEST, divergent.accountKey, divergent.escrowKey]);
            return equal(latest, [raw, divergent.accountBytes, divergent.escrowBytes]);
        };
        if (divergent && (!(await sameArchives()) || !accountModeCurrent() || !ramIsEmpty()
            || readBrowserValueStrict(GUEST_SESSION_KEY) !== generation
            || !equal(readKindeGuestTransferIntentForModeRecovery(), intent))) {
            throw new KindeCandidateBoundaryError();
        }

        // If this single-key write completes and the process crashes, main.tsx
        // will authenticate the original guest key before showing any health
        // data; no new generation is created. If verification fails here,
        // restore the previous mode without touching either ciphertext.
        writeBrowserValue('logbook_is_guest', 'true');
        let grant: Awaited<ReturnType<typeof createAndMigrateVault>> | null = null;
        try {
            // Session capture reads browser storage and can fail after the
            // mode write. It must be covered by the same rollback boundary.
            activateGuestSession(generation);
            const session = captureSession();
            const current = () => stillCurrent() && session.owner === 'guest'
                && session.guestSessionId === generation
                && isCurrentSession(session) && isActiveGuestSession()
                && isGuestKindeTransferHealthConsentClear()
                && findPendingAccountDeletion() === null
                && equal(readKindeGuestTransferIntentForModeRecovery(), intent);
            if (!current()) throw new Error('Generazione ospite non più attiva.');
            grant = divergent ? await unlockVaultForOwner('guest', current)
                : await createAndMigrateVault('guest', current);
            if (!current() || !grant.isCurrent()) {
                throw new Error('Chiave ospite non più attiva.');
            }
            const control = readVaultControl('guest');
            const local = await readLocal('guest');
            const marker = local?.guestKindeHandoff;
            if (!current() || !grant.isCurrent() || !control
                || control.phase !== 'active' || !local || !marker
                || marker.guestGeneration !== generation
                || marker.vaultEpoch !== control.epoch
                || marker.guestConsentMarker !== (session.consentMarker ?? null)
                || (divergent
                    ? local.revision <= marker.stagedRevision || !equal(marker, divergent.handoff)
                    : marker.stagedRevision !== local.revision)
                || marker.intentId !== intent.id
                || marker.sourceRevision !== intent.source.sourceRevision
                || marker.vaultEpoch !== intent.source.vaultEpoch
                || marker.guestConsentMarker !== intent.source.guestConsentMarker) {
                throw new Error('Trasferimento ospite non autenticabile.');
            }

            // An advanced archive is authenticated against the original
            // handoff and stable ciphertext, not the digest of old business.
            const intactOriginal = divergent !== null || await computeKindeGuestHandoffSourceDigest(
                local, marker.sourceRevision,
            ) === marker.sourceDigest;
            const last = await readLocal('guest');
            const archivesStillMatch = await sameArchives();
            if (!current() || !grant.isCurrent() || !intactOriginal
                || !equal(last, local) || !archivesStillMatch
                || !equal(control, readVaultControl('guest'))
                || !equal(readKindeGuestTransferIntentForModeRecovery(), intent)
                // Never clear data loaded or edited while the async vault
                // checks were in flight, even if both ciphertexts survived.
                || !ramIsEmpty()) {
                throw new Error('Dati ospite cambiati durante il recupero.');
            }
            useAppStore.getState().resetStore({ force: true });
            return {
                kind: 'original-guest-mode-restored-reload-required',
                generation,
                intentId: marker.intentId,
            };
        } catch (error) {
            let rollbackError: unknown = null;
            try { writeBrowserValue('logbook_is_guest', 'false'); }
            catch (rollback) { rollbackError = rollback; }
            invalidateSession();
            lockVault('guest');
            if (rollbackError) {
                throw new AggregateError([error, rollbackError],
                    'Ripresa ospite incompleta: nessun archivio eliminato.');
            }
            throw error;
        } finally {
            grant?.release();
        }
    });
}
