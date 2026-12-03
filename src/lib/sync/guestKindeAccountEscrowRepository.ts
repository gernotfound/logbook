import equal from 'fast-deep-equal';
import { get, update } from 'idb-keyval';
import { openLocalJson, sealLocalJson, SEALED_LOCAL_PREFIX, LocalCiphertextError } from './secureArchiveCipher';
import { requireUnlockedLocalKey, LocalVaultLockedError } from './secureArchiveSession';
import { assertNoLocalPurge } from './localPurgeFence';
import {
    guestKindeAccountEscrowStorageKey, parseGuestKindeAccountEscrowRecord,
    type GuestKindeAccountEscrowRecord,
} from './guestKindeAccountEscrowRecord';

function decrypt(
    ciphertext: unknown, key: Uint8Array, owner: string, storageKey: string,
): GuestKindeAccountEscrowRecord {
    if (typeof ciphertext !== 'string' || !ciphertext.startsWith(SEALED_LOCAL_PREFIX)) {
        throw new LocalCiphertextError();
    }
    return parseGuestKindeAccountEscrowRecord(
        openLocalJson(key, owner, storageKey, ciphertext), owner,
    );
}

/** Read-only owner-key AEAD. Caller must independently fence current Kinde
 * identity, consent, session and owner before and after this await. */
export async function readGuestKindeAccountEscrow(
    owner: string,
): Promise<GuestKindeAccountEscrowRecord | null> {
    const storageKey = guestKindeAccountEscrowStorageKey(owner);
    assertNoLocalPurge(owner);
    const key = requireUnlockedLocalKey(owner);
    const raw = await get<unknown>(storageKey);
    if (requireUnlockedLocalKey(owner) !== key) throw new LocalVaultLockedError();
    return raw === undefined ? null : decrypt(raw, key, owner, storageKey);
}

/**
 * Idempotent create-only escrow, encrypted with the destination owner DEK.
 * Never overwrite even an old, different attempt: the original ciphertext
 * may be the sole recoverable copy after a lost response / browser crash.
 * This is a separate single-key IndexedDB commit, not a transfer transaction.
 */
export async function stageGuestKindeAccountEscrow(
    owner: string, candidate: GuestKindeAccountEscrowRecord, stillCurrent: () => boolean,
): Promise<GuestKindeAccountEscrowRecord> {
    if (!stillCurrent()) throw new Error('Sessione Kinde cambiata: escrow non scritto.');
    const storageKey = guestKindeAccountEscrowStorageKey(owner);
    const validated = parseGuestKindeAccountEscrowRecord(candidate, owner);
    assertNoLocalPurge(owner);
    const key = requireUnlockedLocalKey(owner);
    let accepted: GuestKindeAccountEscrowRecord | null = null;
    await update<unknown>(storageKey, raw => {
        if (!stillCurrent() || requireUnlockedLocalKey(owner) !== key) {
            throw new LocalVaultLockedError();
        }
        if (raw !== undefined) {
            const prior = decrypt(raw, key, owner, storageKey);
            // The timestamp of a retried attempt is not part of its identity:
            // a lost ACK must return the original ciphertext, not overwrite it.
            if (!equal({ ...prior, writtenAt: validated.writtenAt }, validated)) {
                throw new Error('Escrow Kinde già esistente: originale conservato per il recupero.');
            }
            accepted = prior;
            return raw;
        }
        const sealed = sealLocalJson(key, owner, storageKey, validated);
        if (!stillCurrent() || requireUnlockedLocalKey(owner) !== key) {
            throw new LocalVaultLockedError();
        }
        accepted = validated;
        return sealed;
    });
    if (!stillCurrent() || !accepted) {
        throw new Error('Sessione cambiata dopo la scrittura escrow: originale conservato.');
    }
    return accepted;
}
