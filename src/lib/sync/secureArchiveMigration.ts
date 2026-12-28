import { get } from 'idb-keyval';
import { readBrowserValueStrict } from './browserStorage';
import { normalizeStorageOwner } from './owner';
import { deviceKey, protectedDeviceKey, WORKOUT_GRANT_NAME } from './deviceStorageKeys';
import { openLocalJson, openLocalText, SEALED_LOCAL_PREFIX, LocalCiphertextError } from './secureArchiveCipher';
import { createLocalKeyVault, unlockLocalKeyVault } from './secureArchiveKeys';
import { publishVaultControl, reconcileVaultControl } from './secureArchiveControlRecovery';
import {
    readVaultControl, unlockVaultForOwner, LocalVaultLockedError,
    verifyMigrationCapability, type PersistedVaultControl,
} from './secureArchiveSession';
import { validateLocalEnvelope } from './localEnvelopeValidation';
import { withGuestLifecycleLock } from './guestLifecycleLock';
import { OWNER_UI_PREFERENCES } from '../uiPreferenceKeys';
import { assertNoLocalPurge, isLocalPurgeIncomplete, isLocalPurgePending, releaseLocalPurgeFence, LocalPurgePendingError } from './localPurgeFence';
import { stableStorageKeyInventory } from './stableStorageKeyInventory';
import { guestKindeAccountEscrowStorageKey, parseGuestKindeAccountEscrowRecord } from './guestKindeAccountEscrowRecord';

const SAFE_PLAINTEXT_NAMES = new Set([
    'health-consent-withdrawal', 'health-consent-generation', 'health-consent-last-active',
    'secure-vault-control',
    'storage_marker', WORKOUT_GRANT_NAME,
    ...OWNER_UI_PREFERENCES.map(preference => 'ui:' + preference),
]);

/** Reject pre-launch unsealed device copies without adopting or deleting their bytes. */
function isSensitiveDeviceName(name: string): boolean {
    return name === 'workout'
        || name === 'timer' || name === 'draft_exercise'
        || name === 'draft_routine' || name === 'history-editor-context'
        || (name.startsWith('draft:') && name.length > 'draft:'.length);
}

function ownerStorageNames(owner: string): string[] {
    const prefix = 'logbook:v2:' + owner + ':';
    return [...stableStorageKeyInventory('Inventario localStorage modificato durante la migrazione.')]
        .filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length));
}

function assertKnownDeviceNames(owner: string): string[] {
    const names = ownerStorageNames(owner);
    for (const name of names) {
        if (SAFE_PLAINTEXT_NAMES.has(name)) continue;
        if (isSensitiveDeviceName(name)) throw new LocalCiphertextError();
        if (name.startsWith('sealed:') && isSensitiveDeviceName(name.slice('sealed:'.length))) continue;
        throw new Error('Archivio locale contiene chiavi sconosciute. Migrazione sospesa senza cancellare dati.');
    }
    return [...new Set(names.filter(name => name.startsWith('sealed:')).map(name => name.slice(7)))].sort();
}

function assertMigrationAvailable(owner: string, control: PersistedVaultControl, key: Uint8Array): void {
    assertNoLocalPurge(owner);
    verifyMigrationCapability(owner, control, key);
}

async function migrateIndexedDb(owner: string, control: PersistedVaultControl, key: Uint8Array): Promise<void> {
    const storageKey = 'logbook:v2:' + owner;
    assertMigrationAvailable(owner, control, key);
    const current = await get<unknown>(storageKey);
    assertMigrationAvailable(owner, control, key);
    if (current !== undefined) {
        if (typeof current !== 'string' || !current.startsWith(SEALED_LOCAL_PREFIX)) throw new LocalCiphertextError();
        validateLocalEnvelope(openLocalJson(key, owner, storageKey, current), owner);
    }
    // A prior crash can leave this independent owner-DEK ciphertext even if
    // the main envelope is absent. Treat malformed bytes as recovery evidence,
    // never an empty owner. The active phase can then be completed safely.
    if (/^user:k_[A-Za-z0-9_-]{43}$/.test(owner)) {
        const escrowKey = guestKindeAccountEscrowStorageKey(owner);
        const escrow = await get<unknown>(escrowKey);
        assertMigrationAvailable(owner, control, key);
        if (escrow !== undefined) {
            if (typeof escrow !== 'string' || !escrow.startsWith(SEALED_LOCAL_PREFIX)) {
                throw new LocalCiphertextError();
            }
            parseGuestKindeAccountEscrowRecord(openLocalJson(key, owner, escrowKey, escrow), owner);
        }
    }
}

/** Validate existing current-format ciphertext during crash-resumable activation. */
function verifyDevice(owner: string, control: PersistedVaultControl, key: Uint8Array, name: string): void {
    assertMigrationAvailable(owner, control, key);
    // A plaintext record from a pre-launch build must never be converted or
    // deleted. A new owner vault is provisioned only for clean current data.
    if (readBrowserValueStrict(deviceKey(name, owner)) !== null) throw new LocalCiphertextError();
    const secureName = protectedDeviceKey(name, owner);
    const sealed = readBrowserValueStrict(secureName);
    if (sealed !== null) openLocalText(key, owner, secureName, sealed);
}

async function migrateAndFinalize(owner: string, control: PersistedVaultControl, dataKey: Uint8Array): Promise<void> {
    assertMigrationAvailable(owner, control, dataKey);
    assertKnownDeviceNames(owner);
    await migrateIndexedDb(owner, control, dataKey);
    for (const name of assertKnownDeviceNames(owner)) verifyDevice(owner, control, dataKey, name);
    assertMigrationAvailable(owner, control, dataKey);
    for (const name of assertKnownDeviceNames(owner)) {
        if (readBrowserValueStrict(deviceKey(name, owner)) !== null) {
            throw new Error('Una vecchia scheda sta scrivendo ancora dati in chiaro. Completa il recupero prima di proseguire.');
        }
        const sealed = readBrowserValueStrict(protectedDeviceKey(name, owner));
        if (sealed !== null) openLocalText(dataKey, owner, protectedDeviceKey(name, owner), sealed);
    }
    const stored = await get<unknown>('logbook:v2:' + owner);
    if (stored !== undefined) {
        if (typeof stored !== 'string') throw new LocalCiphertextError();
        validateLocalEnvelope(openLocalJson(dataKey, owner, 'logbook:v2:' + owner, stored), owner);
    }
    // The escrow may have appeared while device copies were being checked.
    // Revalidate all ciphertext before activating the wrapped DEK.
    if (/^user:k_[A-Za-z0-9_-]{43}$/.test(owner)) {
        const escrowKey = guestKindeAccountEscrowStorageKey(owner);
        const escrow = await get<unknown>(escrowKey);
        if (escrow !== undefined) {
            if (typeof escrow !== 'string' || !escrow.startsWith(SEALED_LOCAL_PREFIX)) {
                throw new LocalCiphertextError();
            }
            parseGuestKindeAccountEscrowRecord(openLocalJson(dataKey, owner, escrowKey, escrow), owner);
        }
    }
    assertMigrationAvailable(owner, control, dataKey);
    await publishVaultControl(owner, { ...control, phase: 'active' });
    if (readVaultControl(owner)?.phase !== 'active') throw new Error('Attivazione archivio locale non verificata.');
}

function withSecureMigrationLock<T>(owner: string, operation: () => Promise<T>): Promise<T> {
    if (typeof navigator === 'undefined' || !navigator.locks?.request) {
        throw new Error('Coordinamento sicuro multi-scheda non disponibile.');
    }
    const execute = () => navigator.locks.request(
        'thelogbook:secure-archive:' + owner, { mode: 'exclusive' }, operation,
    );
    return owner === 'guest' ? withGuestLifecycleLock(execute) : execute();
}

/** Restores a control lost by one of its two copies, never a new key. For a
 * caller that already holds the guest lifecycle lock, which is not reentrant. */
export function reconcileGuestVaultControl(): Promise<void> {
    return navigator.locks.request('thelogbook:secure-archive:guest', { mode: 'exclusive' },
        () => reconcileVaultControl('guest'));
}

/**
 * Called automatically after current account/guest ownership is established.
 * A failed step leaves existing ciphertext untouched and a durable MIGRATING
 * marker; the next start resumes with the same non-extractable device key.
 */
export async function createAndMigrateVault(requestedOwner: string, isCurrent: () => boolean = () => true) {
    const owner = normalizeStorageOwner(requestedOwner);
    return withSecureMigrationLock(owner, async () => {
        // Another tab may have provisioned this owner after the caller checked
        // for missing metadata, but before it acquired the exclusive Web Lock.
        // Reuse its existing device key/DEK; never create a competing archive.
        const finishingPriorPurge = isLocalPurgePending(owner);
        if (finishingPriorPurge && isLocalPurgeIncomplete(owner)) throw new LocalPurgePendingError();
        if (finishingPriorPurge) {
            // The retained fence can be released ONLY with an empty archive.
            // A crash after persisting the new mirror but before localStorage
            // must reuse that same generation, rather than minting a new DEK.
            const escrow = /^user:k_[A-Za-z0-9_-]{43}$/.test(owner)
                ? await get<unknown>(guestKindeAccountEscrowStorageKey(owner)) : undefined;
            if (await get<unknown>('logbook:v2:' + owner) !== undefined
                || escrow !== undefined || assertKnownDeviceNames(owner).length > 0) {
                throw new LocalPurgePendingError();
            }
        }
        await reconcileVaultControl(owner, finishingPriorPurge);
        const existing = readVaultControl(owner);
        if (finishingPriorPurge && existing?.phase === 'active') throw new LocalPurgePendingError();
        if (!existing && !finishingPriorPurge) {
            // A lost localStorage control is not permission to install a new
            // DEK over an existing authenticated ciphertext. Preserve bytes.
            const raw = await get<unknown>('logbook:v2:' + owner);
            const escrow = /^user:k_[A-Za-z0-9_-]{43}$/.test(owner)
                ? await get<unknown>(guestKindeAccountEscrowStorageKey(owner)) : undefined;
            if (raw !== undefined || escrow !== undefined
                || ownerStorageNames(owner).some(name => name.startsWith('sealed:'))) {
                throw new LocalVaultLockedError();
            }
            // Reject device plaintext BEFORE persisting a new device key/control.
            // Unknown metadata is also not a clean fresh-start owner namespace.
            assertKnownDeviceNames(owner);
        }
        if (existing?.phase === 'active') {
            return unlockVaultForOwner(owner, isCurrent);
        }
        if (existing?.phase === 'migrating') {
            // Crash between publishing the replacement control and releasing
            // the retired fence: the empty new vault is recoverable in place.
            if (finishingPriorPurge) releaseLocalPurgeFence(owner);
            const dataKey = await unlockLocalKeyVault(existing.wrappedKey, owner);
            try {
                await migrateAndFinalize(owner, existing, dataKey);
                return await unlockVaultForOwner(owner, isCurrent);
            } finally { dataKey.fill(0); }
        }
        const { vault, dataKey } = await createLocalKeyVault(owner);
        const epoch = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
        const control: PersistedVaultControl = {
            format: 'thelogbook-local-vault-control', version: 2,
            owner, phase: 'migrating', epoch, wrappedKey: vault,
        };
        // Durable marker FIRST; no plain or encrypted business data is touched
        // unless recovery credentials are present for crash resume.
        try {
            await publishVaultControl(owner, control, finishingPriorPurge);
            // Retain the fence during provisioning. Only a durable new migrating
            // control can exclude concurrent writers during the handover.
            if (finishingPriorPurge) releaseLocalPurgeFence(owner);
            await migrateAndFinalize(owner, control, dataKey);
            return await unlockVaultForOwner(owner, isCurrent);
        } finally { dataKey.fill(0); }
    });
}
