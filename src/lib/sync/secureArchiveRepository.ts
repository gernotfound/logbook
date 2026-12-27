import { get, update } from 'idb-keyval';
import equal from 'fast-deep-equal';
import { LocalCiphertextError, openLocalJson, sealLocalJson, SEALED_LOCAL_PREFIX } from './secureArchiveCipher';
import { readVaultControl, requireUnlockedLocalKey, LocalVaultLockedError } from './secureArchiveSession';
import { unlockLocalKeyVault } from './secureArchiveKeys';
import { assertNoLocalPurge } from './localPurgeFence';
import { GuestKindeTransferFrozenError } from './guestKindeTransferMutationFence';
import { archiveProofDigest } from './archiveProofDigest';
export { GuestKindeTransferFrozenError } from './guestKindeTransferMutationFence';

/** The IndexedDB record is no longer the ciphertext opened earlier in this
 * operation. Callers must fail closed and re-read; they must not reuse RAM. */
export class LocalArchiveChangedError extends Error {
    readonly code = 'local-archive-changed';
    constructor() {
        super('L’archivio locale è cambiato. I dati originali sono conservati.');
        this.name = 'LocalArchiveChangedError';
    }
}

/**
 * The ONE LocalEnvelope IndexedDB gateway, used by local repository modules.
 * Ordinary reads and writes require the active, unlocked owner vault.
 * The bootstrap provisions or resumes that vault before accessing this gateway.
 */
async function readArchiveBytes(owner: string) {
    const storageKey = 'logbook:v2:' + owner;
    assertNoLocalPurge(owner);
    const control = readVaultControl(owner);
    if (!control || control.phase !== 'active') throw new LocalVaultLockedError();
    const sessionKey = requireUnlockedLocalKey(owner);
    const stored = await get<unknown>(storageKey);
    // A cross-tab change during the asynchronous IndexedDB read invalidates it.
    if (requireUnlockedLocalKey(owner) !== sessionKey) throw new LocalVaultLockedError();
    if (stored === undefined) return undefined;
    if (typeof stored !== 'string' || !stored.startsWith(SEALED_LOCAL_PREFIX)) throw new LocalCiphertextError();
    return { storageKey, control, sessionKey, stored };
}

export async function getArchiveRecord<T>(owner: string): Promise<T | undefined> {
    const opened = await openArchiveRecord<T>(owner);
    return opened?.value;
}

/** Decrypt once and keep the authenticated ciphertext so a later step in the
 * same operation can prove the IndexedDB record is still that envelope. */
export async function openArchiveRecord<T>(owner: string): Promise<{ value: T; ciphertext: string } | undefined> {
    const read = await readArchiveBytes(owner);
    if (!read) return undefined;
    if (requireUnlockedLocalKey(owner) !== read.sessionKey) throw new LocalVaultLockedError();
    return {
        value: openLocalJson(read.sessionKey, owner, read.storageKey, read.stored) as T,
        ciphertext: read.stored,
    };
}

/** Read the sealed bytes without decrypting. Used only to prove that a
 * previously opened envelope is still the current IndexedDB record. */
export async function readArchiveCiphertext(owner: string): Promise<string | undefined> {
    const read = await readArchiveBytes(owner);
    if (!read) return undefined;
    if (requireUnlockedLocalKey(owner) !== read.sessionKey) throw new LocalVaultLockedError();
    return read.stored;
}

/** Read-only copy opened with its own short-lived key. It never touches the
 * shared capability of the tab, so it can run beside an account opening. */
export async function readArchiveRecordApart(owner: string, permitted: () => boolean): Promise<unknown> {
    const storageKey = 'logbook:v2:' + owner;
    const control = readVaultControl(owner);
    const requireCurrent = () => {
        assertNoLocalPurge(owner);
        if (!permitted() || control?.phase !== 'active' || !equal(readVaultControl(owner), control)) throw new LocalVaultLockedError();
    };
    requireCurrent();
    const key = await unlockLocalKeyVault(control!.wrappedKey, owner);
    try {
        const stored = await get<unknown>(storageKey);
        requireCurrent();
        if (stored === undefined) return undefined;
        if (typeof stored !== 'string' || !stored.startsWith(SEALED_LOCAL_PREFIX)) throw new LocalCiphertextError();
        return openLocalJson(key, owner, storageKey, stored);
    } finally { key.fill(0); }
}

/** Digest the same authenticated ciphertext that supplied the envelope. */
export async function observeArchiveRecord(owner: string) {
    const read = await readArchiveBytes(owner);
    if (!read) return undefined;
    if (requireUnlockedLocalKey(owner) !== read.sessionKey) throw new LocalVaultLockedError();
    const value = openLocalJson(read.sessionKey, owner, read.storageKey, read.stored);
    const ciphertextDigest = await archiveProofDigest(new TextEncoder().encode(read.stored));
    if (await get<unknown>(read.storageKey) !== read.stored
        || requireUnlockedLocalKey(owner) !== read.sessionKey
        || !equal(readVaultControl(owner), read.control)) throw new LocalVaultLockedError();
    return { value, ciphertextDigest, vault: read.control };
}

/**
 * This callback runs inside an IndexedDB transaction: non-native thenables
 * must not become persisted data when a caller accidentally returns async work.
 */
function transformSynchronously<T>(
    current: T | undefined, exists: boolean, transform: (current: T | undefined) => T | undefined,
): T | undefined {
    const next = transform(current);
    if (next !== null && (typeof next === 'object' || typeof next === 'function')
        && typeof (next as { then?: unknown }).then === 'function') {
        throw new Error('Operazione locale asincrona vietata nel commit atomico');
    }
    if (exists && next === undefined) {
        throw new Error('Una transizione locale non può eliminare tacitamente l’archivio');
    }
    return next;
}

/**
 * Once the guest handoff is persisted in the encrypted envelope, every normal
 * business/metadata writer must stop at the same IndexedDB key transaction.
 * A separate tab racing the handoff will therefore either commit BEFORE the
 * source witness (making staging fail) or observe the witness and be rejected.
 *
 * The only permitted mutation is the explicit handoff retirement, with the
 * rest of the authenticated envelope byte-equivalent and revision advanced
 * exactly once, with the original intent explicitly supplied by the
 * cancellation boundary. Consent withdrawal remains independently writable as a
 * same-origin marker and revokes import even when this envelope is frozen.
 * This boundary does NOT cover synchronous device-storage drafts.
 */
function assertGuestHandoffWriteBarrier(
    original: unknown, next: unknown, retirementIntentId?: string,
): void {
    if (!original || typeof original !== 'object' || Array.isArray(original)
        || !Object.hasOwn(original, 'guestKindeHandoff')
        || (original as Record<string, unknown>).guestKindeHandoff === undefined) {
        if (retirementIntentId !== undefined) throw new GuestKindeTransferFrozenError();
        return;
    }
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
        throw new GuestKindeTransferFrozenError();
    }
    const before = original as Record<string, unknown>;
    const after = next as Record<string, unknown>;
    const { guestKindeHandoff: beforeHandoff, revision: beforeRevision, ...beforeRest } = before;
    const { guestKindeHandoff: afterHandoff, revision: afterRevision, ...afterRest } = after;
    const beforeIntentId = beforeHandoff && typeof beforeHandoff === 'object'
        && !Array.isArray(beforeHandoff)
        ? (beforeHandoff as Record<string, unknown>).intentId : null;
    if (typeof retirementIntentId !== 'string' || !/^[0-9a-f]{32}$/.test(retirementIntentId)
        || beforeIntentId !== retirementIntentId
        || afterHandoff !== undefined || !Number.isSafeInteger(beforeRevision)
        || Number(beforeRevision) < 0 || !Number.isSafeInteger(afterRevision)
        || Number(afterRevision) !== Number(beforeRevision) + 1
        || !equal(beforeRest, afterRest)) {
        throw new GuestKindeTransferFrozenError();
    }
}

/** The change callback remains *synchronous* inside idb-keyval.update.
 * When `expectedCiphertext` and `opened` are both supplied, a matching
 * record reuses that already authenticated value, by reference, instead of
 * decrypting again: the callback must build a new envelope, never edit it.
 * Any other bytes fail closed without adopting the new record. */
export async function updateArchiveRecord<T>(
    owner: string, transform: (current: T | undefined) => T | undefined,
    options: { guestHandoffRetirementIntentId?: string; expectedCiphertext?: string; opened?: T } = {},
): Promise<void> {
    await writeArchiveRecord(owner, transform, options);
}

/** Same atomic write as `updateArchiveRecord`, returning the ciphertext now
 * stored so a locked account operation can keep using the opened envelope.
 * `verified` answers with the value the caller already authenticated under
 * this same key for exactly those bytes; without one the record is decrypted. */
export async function writeArchiveRecord<T>(
    owner: string, transform: (current: T | undefined) => T | undefined,
    options: { guestHandoffRetirementIntentId?: string; expectedCiphertext?: string; opened?: T;
        verified?: (ciphertext: string) => T | undefined } = {},
): Promise<string | undefined> {
    const storageKey = 'logbook:v2:' + owner;
    assertNoLocalPurge(owner);
    const control = readVaultControl(owner);
    if (!control || control.phase !== 'active') throw new LocalVaultLockedError();
    const sessionKey = requireUnlockedLocalKey(owner);
    if (options.opened !== undefined && options.expectedCiphertext === undefined) {
        throw new Error('Il riuso dell’archivio aperto richiede il ciphertext già autenticato');
    }
    // idb-keyval.update always calls put(), even when the callback returns
    // undefined. Reject only an absent-record no-op before put(), then
    // recognize that sentinel as success; the transaction has not written.
    const absentNoOp = Symbol('absent-archive-no-op');
    let stored: string | undefined;
    try {
        await update<unknown>(storageKey, raw => {
            if (requireUnlockedLocalKey(owner) !== sessionKey) throw new LocalVaultLockedError();
            if (raw !== undefined && (typeof raw !== 'string' || !raw.startsWith(SEALED_LOCAL_PREFIX))) {
                throw new LocalCiphertextError();
            }
            if (options.expectedCiphertext !== undefined && raw !== options.expectedCiphertext) {
                throw new LocalArchiveChangedError();
            }
            const reused = options.opened !== undefined && raw === options.expectedCiphertext
                ? options.opened
                : raw === undefined ? undefined : options.verified?.(raw);
            const current = reused !== undefined
                ? reused
                : raw === undefined ? undefined : openLocalJson(sessionKey, owner, storageKey, raw) as T;
            // Keep the original marker and business fields independent of a
            // callback that mutates its input before returning a fresh object.
            const originalGuest = owner === 'guest' && current && typeof current === 'object'
                && !Array.isArray(current) && Object.hasOwn(current, 'guestKindeHandoff')
                && (current as Record<string, unknown>).guestKindeHandoff !== undefined
                ? structuredClone(current) : current;
            const next = transformSynchronously(current, raw !== undefined, transform);
            // Returning the same input is an unchanged ciphertext no-op.
            if (owner === 'guest' && (next !== current || options.guestHandoffRetirementIntentId !== undefined)) {
                assertGuestHandoffWriteBarrier(originalGuest, next, options.guestHandoffRetirementIntentId);
            }
            if (requireUnlockedLocalKey(owner) !== sessionKey) throw new LocalVaultLockedError();
            if (next === current) {
                if (raw === undefined) throw absentNoOp;
                stored = raw;
                return raw;
            }
            stored = next === undefined ? undefined : sealLocalJson(sessionKey, owner, storageKey, next);
            return stored;
        });
    } catch (error) {
        if (error !== absentNoOp) throw error;
    }
    return stored;
}
