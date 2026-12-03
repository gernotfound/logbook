import equal from 'fast-deep-equal';
import type { UserData } from '../../types';
import { readLocal } from '../sync/localArchiveBootstrap';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { readBrowserValueStrict } from '../sync/browserStorage';
import { readDeviceValueStrict } from '../sync/deviceStorage';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { assertNoGuestDeviceRecoveryCopies } from '../sync/guestKindeTransferMutationFence';
import { isReloadSessionCurrent, prepareForReload } from '../sync/reloadBarrier';
import { captureSession, GUEST_SESSION_KEY, isActiveGuestSession, isCurrentSession } from '../sync/session';
import { readVaultControl, requireUnlockedLocalKey } from '../sync/secureArchiveSession';

/**
 * Read-only candidate source for an EXPLICIT future guest→Kinde transfer.
 * This is not a transfer receipt or an account grant. The caller must pin and
 * recheck the original guest generation/revision during its eventual atomic
 * account write, then obtain a real D1 receipt before considering any cleanup.
 */
export type KindeGuestTransferSource = {
    kind: 'source-observed';
    witness: {
        guestGeneration: string;
        sourceRevision: number;
        vaultEpoch: string;
        guestConsentMarker: string | null;
    };
    // Guest legal consent is deliberately excluded. Kinde requires a distinct
    // trusted acceptance and never inherits permission from this snapshot.
    data: UserData;
};

/**
 * A data-only guest snapshot cannot safely drop unresolved recovery
 * material: it is separate from the visible UserData and may contain
 * unacknowledged historical edits or privacy decisions. The future writer
 * must add an explicit, lossless migration contract before admitting it.
 */
export function assertKindeGuestTransferEnvelopeReady(local: LocalEnvelope): void {
    // A withdrawn or unreadable guest health-consent marker cannot be
    // reinterpreted as permission to move health records to another owner.
    if (readBrowserValueStrict('logbook:v2:guest:health-consent-withdrawal') !== null) {
        throw new Error('Consenso salute ospite revocato: trasferimento vietato, copie preservate.');
    }
    assertNoGuestDeviceRecoveryCopies();
    if (readDeviceValueStrict('workout', 'guest') !== null || local.data.activeWorkout
        || local.pending.length > 0 || local.replica !== null
        || local.cloudflareDelivery || local.cloudflareReplicaClaim
        || local.cloudflareReplicaRetirement || local.cloudflareReplicaCancellation
        || local.cloudIntegrityFence
        || (local.archivedConsentJournals?.length ?? 0) > 0
        || local.retiredReplicaConflictCapsule
        || (local.retiredReplicaConflictDecisions?.length ?? 0) > 0
        || local.retiredReplicaTransferDraft
        || local.guestKindeHandoff
        || local.lastClosedWorkoutId
        || (local.closedWorkoutIds?.length ?? 0) > 0
        || local.lastWorkoutDeviceIntent
        || local.data.pendingConflicts?.nutritionPlanning
        || Object.keys(local.syncMetaByDocument).length > 0) {
        throw new Error('Archivio ospite con dati o recuperi ancora da gestire: nessun trasferimento.');
    }
}

export async function inspectKindeGuestTransferSource(
    stillCurrent: () => boolean = () => true,
): Promise<KindeGuestTransferSource> {
    const session = captureSession();
    const current = () => {
        try {
            return stillCurrent() && session.owner === 'guest'
                && typeof session.guestSessionId === 'string' && session.guestSessionId.length > 0
                && isActiveGuestSession() && isCurrentSession(session);
        } catch { return false; }
    };
    if (!current()) throw new Error('Generazione ospite non verificata: archivio preservato.');

    // Reconcile every open editor and the synchronous workout device witness
    // before observing a source for an OAuth navigation.
    const reloaded = await prepareForReload();
    if (!current() || !isReloadSessionCurrent(reloaded)
        || reloaded.owner !== session.owner || reloaded.guestSessionId !== session.guestSessionId) {
        throw new Error('Archivio ospite cambiato durante la preparazione: nessun trasferimento.');
    }

    return withGuestLifecycleLock<KindeGuestTransferSource>(async () => {
        if (!current()) throw new Error('Generazione ospite sostituita.');
        const key = requireUnlockedLocalKey('guest');
        const vault = readVaultControl('guest');
        if (!vault || vault.phase !== 'active') throw new Error('Archivio ospite non disponibile.');
        const first = await readLocal('guest');
        if (!current() || requireUnlockedLocalKey('guest') !== key || !first) {
            throw new Error('Archivio ospite non verificabile: dati conservati.');
        }
        // The account writer cannot silently reinterpret an unfinished device
        // workout or an unacknowledged causal intent as an ordinary business row.
        assertKindeGuestTransferEnvelopeReady(first);
        const data = structuredClone(first.data);
        delete data.legalConsent;
        const second = await readLocal('guest');
        assertNoGuestDeviceRecoveryCopies();
        if (!current() || requireUnlockedLocalKey('guest') !== key
            || !equal(first, second) || !equal(vault, readVaultControl('guest'))) {
            throw new Error('Archivio ospite modificato durante la lettura: riprovare.');
        }
        return {
            kind: 'source-observed',
            witness: {
                guestGeneration: session.guestSessionId!,
                sourceRevision: first.revision,
                vaultEpoch: vault.epoch,
                guestConsentMarker: session.consentMarker ?? null,
            },
            data,
        };
    });
}

/**
 * Post-navigation preflight. The witness alone is not a permission or a
 * successful import: the account transaction must revalidate this source
 * again before its own write and retain the guest data until D1 confirms.
 */
export async function assertKindeGuestTransferSourceStillIntact(
    source: KindeGuestTransferSource,
    stillCurrent: () => boolean = () => true,
): Promise<void> {
    const current = () => {
        try {
            return stillCurrent() && source.kind === 'source-observed'
                && isActiveGuestSession()
                && readBrowserValueStrict(GUEST_SESSION_KEY) === source.witness.guestGeneration
                && readBrowserValueStrict('logbook:v2:guest:health-consent-withdrawal')
                    === source.witness.guestConsentMarker;
        } catch { return false; }
    };
    if (!current()) throw new Error('Generazione sorgente ospite non più attiva.');
    await withGuestLifecycleLock(async () => {
        if (!current()) throw new Error('Generazione ospite cambiata.');
        const key = requireUnlockedLocalKey('guest');
        const vault = readVaultControl('guest');
        if (!vault || vault.phase !== 'active' || vault.epoch !== source.witness.vaultEpoch) {
            throw new Error('Archivio ospite cambiato: nessuna importazione.');
        }
        const original = await readLocal('guest');
        if (!current() || requireUnlockedLocalKey('guest') !== key
            || !original || original.revision !== source.witness.sourceRevision) {
            throw new Error('Archivio sorgente modificato o non trasferibile.');
        }
        assertKindeGuestTransferEnvelopeReady(original);
        const business = structuredClone(original.data);
        delete business.legalConsent;
        if (!equal(business, source.data) || !current()
            || !equal(vault, readVaultControl('guest'))) {
            throw new Error('Contenuti ospite cambiati: nessuna importazione.');
        }
    });
}
