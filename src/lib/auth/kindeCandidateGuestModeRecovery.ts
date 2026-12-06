import equal from 'fast-deep-equal';
import { get } from 'idb-keyval';
import { useAppStore } from '../../store/useAppStore';
import { findPendingAccountDeletion } from '../sync/accountGate';
import { readBrowserValueStrict, writeBrowserValue } from '../sync/browserStorage';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { isGuestKindeTransferHealthConsentClear } from '../sync/guestKindeSourceCiphertext';
import { readLocal } from '../sync/localArchiveBootstrap';
import { SEALED_LOCAL_PREFIX } from '../sync/secureArchiveCipher';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { lockVault, readVaultControl } from '../sync/secureArchiveSession';
import {
    activateGuestSession, captureSession, GUEST_REVOCATION_KEY,
    GUEST_SESSION_KEY, invalidateSession, isActiveGuestSession, isCurrentSession,
} from '../sync/session';
import { computeKindeGuestHandoffSourceDigest } from './kindeCandidateGuestTransferHandoff';
import { readKindeGuestTransferIntentForModeRecovery } from './kindeCandidateGuestTransferIntent';

const GUEST = 'logbook:v2:guest';
const MAX_GUEST_CIPHERTEXT_LENGTH = 64 * 1024 * 1024;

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
}: { stillCurrent?: () => boolean } = {}): Promise<Readonly<{
    kind: 'original-guest-mode-restored-reload-required';
    generation: string;
    intentId: string;
}>> {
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
            grant = await createAndMigrateVault('guest', current);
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
                || marker.stagedRevision !== local.revision
                || marker.intentId !== intent.id
                || marker.sourceRevision !== intent.source.sourceRevision
                || marker.vaultEpoch !== intent.source.vaultEpoch
                || marker.guestConsentMarker !== intent.source.guestConsentMarker) {
                throw new Error('Trasferimento ospite non autenticabile.');
            }
            const digest = await computeKindeGuestHandoffSourceDigest(
                local, marker.sourceRevision,
            );
            const last = await readLocal('guest');
            const finalRaw = await get<unknown>(GUEST);
            if (!current() || !grant.isCurrent() || digest !== marker.sourceDigest
                || !equal(last, local) || finalRaw !== raw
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
