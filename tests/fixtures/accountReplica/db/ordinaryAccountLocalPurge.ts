import { isLocalPurgePending } from '../../../../src/lib/sync/localPurgeFence';
import { purgeOwnerLocalData } from '../../../../src/lib/db/ownerLocalPurge';
import { assertPurgeIdentitySafe } from '../../../../src/lib/db/ownerPurgeIdentityFence';
import { purgeGuestLocalData } from '../../../../src/lib/db/guestLocalPurge';
import { readBrowserValueStrict } from '../../../../src/lib/sync/browserStorage';
import { storageOwner } from '../../../../src/lib/sync/session';
import { isAccountDeletionPending } from '../../../../src/lib/sync/accountGate';

class HealthConsentTransitionPendingError extends Error {
    constructor() {
        super('La revoca o la nuova accettazione dei dati salute non è ancora riconciliata. Per non perdere la richiesta, completa la verifica prima di uscire.');
        this.name = 'HealthConsentTransitionPendingError';
    }
}

export function assertOrdinaryPurgeAllowed(owner: string): void {
    // A sign-out or an ordinary purge must not erase the only durable copy
    // of a withdrawal not yet confirmed by the trusted server.
    const consent = readBrowserValueStrict(`logbook:v2:${owner}:health-consent-withdrawal`);
    if (consent !== null && consent !== 'withdrawn') {
        throw new HealthConsentTransitionPendingError();
    }
    if (owner.startsWith('user:') && isAccountDeletionPending(owner)) {
        throw new Error('Cancellazione account in sospeso: i dati locali devono restare disponibili per il recupero.');
    }
}

/** A new server consent epoch never authorizes discarding an older offline journal. */
export async function assertNoOutdatedConsentJournal(owner: string): Promise<void> {
    if (!owner.startsWith('user:')) return;
    const generation = readBrowserValueStrict(`logbook:v2:${owner}:health-consent-generation`);
    const withdrawal = readBrowserValueStrict(`logbook:v2:${owner}:health-consent-withdrawal`);
    if (generation === null && withdrawal !== 'withdrawn') return;
    if (generation !== null && (!/^[1-9]\d*$/.test(generation) || !Number.isSafeInteger(Number(generation)))) {
        throw new HealthConsentTransitionPendingError();
    }
    const { readLocal } = await import('../../../../src/lib/sync/localRepository');
    const envelope = await readLocal(owner);
    if (envelope?.pending.length && (withdrawal === 'withdrawn'
        || (generation !== null && (envelope.consentRevision ?? 0) !== Number(generation)))) {
        throw new HealthConsentTransitionPendingError();
    }
}

export async function purgeAllLocalUserData(owner = storageOwner()) {
    if (owner === 'guest') return purgeGuestLocalData();
    // Recovery of a previously started purge must never require an archive
    // that may already be partially deleted.
    if (isLocalPurgePending(owner)) {
        return purgeOwnerLocalData(owner, true, {
            preflight: async () => {},
            afterFence: async () => { assertPurgeIdentitySafe(owner, true); },
            assertStillSafe: () => assertPurgeIdentitySafe(owner, true),
        });
    }
    return purgeOwnerLocalData(owner, false, {
        preflight: async () => {
            assertPurgeIdentitySafe(owner, false);
            assertOrdinaryPurgeAllowed(owner);
            await assertNoOutdatedConsentJournal(owner);
            if (owner.startsWith('user:')) {
                const { readLocal } = await import('../../../../src/lib/sync/localRepository');
                const envelope = await readLocal(owner);
                if (envelope?.cloudIntegrityFence) throw new CloudIntegrityBlockedError();
                if (envelope?.pending.length) throw new UnsyncedLogoutError();
            }
            assertOrdinaryPurgeAllowed(owner);
        },
        afterFence: async () => { assertPurgeIdentitySafe(owner, false); },
        assertStillSafe: () => assertPurgeIdentitySafe(owner, false),
    });
}

/** A clean-looking UI cannot prove that its durable offline journal is empty. */
export class CloudIntegrityBlockedError extends Error {
    constructor() {
        super('Logout sospeso: snapshot cloud non verificato. La copia locale è preservata finché non viene completato un checkpoint sicuro.');
        this.name = 'CloudIntegrityBlockedError';
    }
}

export class UnsyncedLogoutError extends Error {
    constructor() {
        super('Logout sospeso: alcune modifiche sono ancora salvate solo sul dispositivo. Attendi la sincronizzazione o scegli esplicitamente di perderle.');
        this.name = 'UnsyncedLogoutError';
    }
}

