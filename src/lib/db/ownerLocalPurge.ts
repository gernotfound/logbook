import { del, get } from 'idb-keyval';
import { lockVault } from '../sync/secureArchiveSession';
import {
    beginLocalPurge, cancelUnstartedLocalPurge, isLocalPurgeIncomplete,
    isLocalPurgePending, markLocalPurgeComplete,
} from '../sync/localPurgeFence';
import { deviceVaultKeyId } from '../sync/secureArchiveKeys';
import { vaultControlMirrorId } from '../sync/secureArchiveControlRecovery';
import { stableStorageKeyInventory } from '../sync/stableStorageKeyInventory';
import { readBrowserValueStrict } from '../sync/browserStorage';
import { GUEST_SESSION_KEY } from '../sync/sessionKeys';
import { guestKindeAccountEscrowStorageKey } from '../sync/guestKindeAccountEscrowRecord';

// This boundary owns the write fence and the physical device purge only.
// Caller-specific account/consent authorization and trusted completion proof
// remain outside this device-only eraser, including when Firebase is absent.
const LOCAL_PURGE_MAX_PASSES = 6;

// Fresh start: obsolete pre-launch global business/Background Sync keys
// are neither read nor adopted by an owner purge. Auth retains its own
// active, separately authorized guest→account handoff.
const GUEST_AUTH_INTENT = 'guest_migration_intent_v1';

function collectLocalPurgeKeys(owner: string): Set<string> {
    const keys = new Set<string>();
    // Redirects belong to Auth and are never deleted by owner archive purge.
    if (owner === 'guest') {
        keys.add('logbook_is_guest');
        keys.add(GUEST_SESSION_KEY);
        keys.add(GUEST_AUTH_INTENT);
    }

    const prefix = 'logbook:v2:' + owner + ':';
    for (const storageKey of stableStorageKeyInventory('Inventario localStorage modificato durante la pulizia.')) {
        if (storageKey.startsWith(prefix) && !storageKey.endsWith(':account-deletion')
            && !storageKey.endsWith(':secure-vault-control')) {
            keys.add(storageKey);
        }
    }
    return keys;
}

function remainingLocalPurgeKeys(owner: string): Set<string> {
    const candidates = collectLocalPurgeKeys(owner);
    const remaining = new Set<string>();
    for (const storageKey of candidates) {
        if (localStorage.getItem(storageKey) !== null) remaining.add(storageKey);
    }
    return remaining;
}

type PurgeGate = {
    preflight: () => Promise<void>;
    afterFence: () => Promise<void>;
    /** Recheck after every asynchronous deletion before touching shared data. */
    assertStillSafe?: () => void;
};

function purgeOwnerStorageKeys(
    owner: string, initialGuestIntent: string | null, gate?: PurgeGate,
): void {
    const failures: unknown[] = [];
    let remaining = new Set<string>();
    try {
        for (let pass = 0; pass < LOCAL_PURGE_MAX_PASSES; pass++) {
            gate?.assertStillSafe?.();
            const keys = collectLocalPurgeKeys(owner);
            for (const storageKey of keys) {
                gate?.assertStillSafe?.();

                if (storageKey === GUEST_AUTH_INTENT
                    && readBrowserValueStrict(GUEST_AUTH_INTENT) !== initialGuestIntent) {
                    throw new Error('Intento Auth guest cambiato durante la pulizia.');
                }
                try {
                    localStorage.removeItem(storageKey);
                } catch (error) {
                    failures.push(error);
                }
            }
            remaining = remainingLocalPurgeKeys(owner);
            if (remaining.size === 0) break;
        }

        remaining = remainingLocalPurgeKeys(owner);
        if (remaining.size > 0) {
            failures.push(new Error(`Pulizia locale incompleta: restano ${remaining.size} chiavi del proprietario.`));
        }
    } catch (error) {
        failures.push(error);
    }

    if (failures.length) {
        throw new AggregateError(failures, 'Pulizia locale incompleta. Alcuni dati sono ancora presenti su questo dispositivo.');
    }
}

async function purgeOwnerVaultCredentials(owner: string, gate?: PurgeGate): Promise<void> {
    // Both the non-extractable device key and the wrapping metadata are owner
    // scoped. NEVER remove the device key until the encrypted business envelope
    // and every localStorage snapshot were verifiably removed.
    const controlKey = 'logbook:v2:' + owner + ':secure-vault-control';
    const keyId = deviceVaultKeyId(owner);
    const mirrorId = vaultControlMirrorId(owner);
    try {
        gate?.assertStillSafe?.();
        await del(mirrorId);
        if ((await get(mirrorId)) !== undefined) throw new Error('La copia di recupero del controllo locale non è stata eliminata.');
        gate?.assertStillSafe?.();
        await del(keyId);
        if ((await get(keyId)) !== undefined) throw new Error('La chiave locale del dispositivo non è stata eliminata.');
        gate?.assertStillSafe?.();
        localStorage.removeItem(controlKey);
        if (localStorage.getItem(controlKey) !== null) throw new Error('I metadati crittografici locali non sono stati eliminati.');
    } catch (error) {
        throw new AggregateError([error], 'Pulizia archivio protetto non completata.');
    }
}

export async function purgeOwnerLocalData(owner: string, resumeOnly = false, gate?: PurgeGate) {
    if (typeof navigator === 'undefined' || !navigator.locks?.request) {
        throw new Error('Coordinamento sicuro multi-scheda non disponibile: pulizia locale sospesa.');
    }
    return navigator.locks.request('thelogbook:secure-archive:' + owner, { mode: 'exclusive' }, async () => {
        // A second tab must not purge newly activated guest data after the
        // previous generation's deletion was already completed.
        if (isLocalPurgePending(owner) && !isLocalPurgeIncomplete(owner)) {
            // A retired owner needs no further purge. Before invoking an
            // afterFence callback that may sign out Auth, reject a different
            // identity that became active since the original purge.
            gate?.assertStillSafe?.();
            if (gate) await gate.afterFence();
            return;
        }
        if (resumeOnly && !isLocalPurgeIncomplete(owner)) return;
        const previouslyIncomplete = isLocalPurgeIncomplete(owner);
        if (!previouslyIncomplete && gate) await gate.preflight();
        beginLocalPurge(owner);
        if (gate) {
            try {
                // The preflight can await journal/storage work. Recheck the
                // current identity before afterFence can invalidate Auth.
                gate.assertStillSafe?.();
                await gate.afterFence();
            } catch (error) {
                // No deletion occurred yet. Restore write access only if this
                // invocation created the fence; a previous interrupted purge
                // must remain fenced for recovery.
                if (!previouslyIncomplete) cancelUnstartedLocalPurge(owner);
                throw error;
            }
        }
        gate?.assertStillSafe?.();
        // During a guest reset, preserve an Auth attempt started concurrently.
        const initialGuestIntent = owner === 'guest' ? readBrowserValueStrict(GUEST_AUTH_INTENT) : null;
        lockVault(owner);
        const failures: unknown[] = [];
        // Only delete the authenticated owner-scoped IndexedDB envelope.
        // No pre-launch global IDB key belongs to the current owner.
        const ownerKey = 'logbook:v2:' + owner;
        gate?.assertStillSafe?.();
        try {
            await del(ownerKey);
            if ((await get<unknown>(ownerKey)) !== undefined) {
                failures.push(new Error('Verifica cancellazione IndexedDB fallita: ' + ownerKey));
            }
        } catch (error) { failures.push(error); }
        if (failures.length) {
            throw new AggregateError(failures, 'Pulizia locale incompleta (IndexedDB). Chiave cifrata e copie residue conservate per il recupero.');
        }
        gate?.assertStillSafe?.();
        // This extra owner-scoped IDB ciphertext is intentionally outside the
        // main envelope. It MUST be removed and read back before deleting the
        // owner's wrapped key, or the owner purge would strand recoverable
        // health data in an inaccessible orphan record.
        if (/^user:k_[A-Za-z0-9_-]{43}$/.test(owner)) {
            const escrowKey = guestKindeAccountEscrowStorageKey(owner);
            gate?.assertStillSafe?.();
            try {
                await del(escrowKey);
                if ((await get<unknown>(escrowKey)) !== undefined) {
                    failures.push(new Error('Escrow guest Kinde non eliminato: ' + escrowKey));
                }
            } catch (error) { failures.push(error); }
            if (failures.length) {
                throw new AggregateError(failures,
                    'Escrow account non eliminato: chiave device conservata per il recupero.');
            }
        }
        gate?.assertStillSafe?.();

        purgeOwnerStorageKeys(owner, initialGuestIntent, gate);
        gate?.assertStillSafe?.();
        await purgeOwnerVaultCredentials(owner, gate);

        // Drop the resident DEK only once all encrypted and device records have
        // been verified removed. An incomplete deletion remains recoverable.
        lockVault(owner);
        // The owner fence is completed only after ciphertext and its device key
        // were verified deleted. New versions recover an interrupted owner purge.
        gate?.assertStillSafe?.();
        markLocalPurgeComplete(owner);
        // Keep the non-secret fence after removal. If the last suspended tab sees
        // no vault control, it must not fall back to plaintext legacy storage.
        // The next verified owner will release it only AFTER installing a new vault.
    });
}

