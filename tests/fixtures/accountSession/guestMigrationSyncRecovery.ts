import { readBrowserValueStrict, removeBrowserValue, writeBrowserJson } from '../../../src/lib/sync/browserStorage';
import { GUEST_SESSION_KEY } from '../../../src/lib/sync/sessionKeys';
import { userOwner } from '../../../src/lib/sync/owner';

// Both the UID and the precise guest generation belong to this handoff.
// The random attempt id prevents a stale retry for the same UID from
// clearing a newer handoff after an asynchronous journal flush.
export type GuestMigrationSyncWitness = {
    version: 1;
    uid: string;
    guestSessionId: string;
    id: string;
};

export const guestMigrationSyncRecoveryKey = (uid: string): string =>
    `logbook:v2:${userOwner(uid)}:guest-migration-sync-recovery`;

export function readGuestMigrationSyncWitness(uid: string): GuestMigrationSyncWitness | null {
    const raw = readBrowserValueStrict(guestMigrationSyncRecoveryKey(uid));
    if (raw === null) return null;
    let value: Partial<GuestMigrationSyncWitness>;
    try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Formato prova non valido.');
        }
        value = parsed as Partial<GuestMigrationSyncWitness>;
    } catch {
        throw new Error('Prova di recupero migrazione account non valida.');
    }
    if (value.version !== 1 || value.uid !== uid
        || typeof value.id !== 'string' || !value.id
        || typeof value.guestSessionId !== 'string' || !value.guestSessionId.trim()) {
        throw new Error('Prova di recupero migrazione account non valida.');
    }
    return value as GuestMigrationSyncWitness;
}

export function readGuestMigrationSyncRecovery(uid: string): boolean {
    return readGuestMigrationSyncWitness(uid) !== null;
}

export function markGuestMigrationSyncRecovery(uid: string): string {
    const key = guestMigrationSyncRecoveryKey(uid);
    const sessionId = readBrowserValueStrict(GUEST_SESSION_KEY);
    // A recovery marker without a guest generation cannot fence a later guest
    // session, so it must not authorize the owner handoff after a restart.
    if (!sessionId || !sessionId.trim()) {
        throw new Error('Generazione guest mancante per la prova di migrazione account.');
    }
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const id = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    writeBrowserJson(key, {
        version: 1, uid, guestSessionId: sessionId, id,
    } satisfies GuestMigrationSyncWitness);
    return id;
}

// Call only while holding the guest lifecycle lock; the expected id must
// be captured before any asynchronous replication. An unknown/new witness
// cannot be consumed by a previous retry, even for the same account.
export function clearGuestMigrationSyncRecovery(uid: string, expectedId: string): void {
    const current = readGuestMigrationSyncWitness(uid);
    if (!current) return;
    if (current.id !== expectedId) {
        throw new Error('La prova di recupero è stata sostituita da una migrazione successiva.');
    }
    removeBrowserValue(guestMigrationSyncRecoveryKey(uid));
}
