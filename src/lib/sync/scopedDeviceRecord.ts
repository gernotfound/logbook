import { readBrowserValueStrict, removeBrowserValue, writeBrowserValue } from './browserStorage';
import { deviceKey, protectedDeviceKey } from './deviceStorageKeys';
import { assertNoLocalPurge } from './localPurgeFence';
import { LocalCiphertextError, openLocalText, sealLocalText } from './secureArchiveCipher';
import { unlockLocalKeyVault } from './secureArchiveKeys';
import { LocalVaultLockedError, readVaultControl } from './secureArchiveSession';

type DeviceRecord = { raw: string | null; plaintext: string | null };

/** One exact copy of this device, to be dropped only at the request of its owner. */
export type UnreadableDeviceCopy = Readonly<{ name: string; raw: string }>;

/**
 * This copy will never open again: altered, malformed or typed under an earlier
 * consent. A busy lock, a locked vault or lost access are never reported so.
 */
export class UnreadableDeviceRecordError extends LocalCiphertextError {
    constructor(readonly copy: UnreadableDeviceCopy) { super(); }
}

/** `decode` must depend on the copy and its consent alone, never on the diary. */
export function decodeDeviceRecord<T>(copy: UnreadableDeviceCopy, decode: () => T): T {
    try { return decode(); }
    catch { throw new UnreadableDeviceRecordError(copy); }
}

/** One owner record, available only during one verified editor lease. */
export function openScopedDeviceRecord(owner: string, name: string, permitsLease: () => boolean, waitSignal?: AbortSignal) {
    const sealedKey = protectedDeviceKey(name, owner);
    const locks = navigator.locks;
    return new Promise<{
        read: () => DeviceRecord;
        replace: (expectedRaw: string | null, plaintext: string | null) => string | null;
        /** Also a copy that no longer decrypts. Only at the request of its owner, and only that one when `expectedRaw` is given. */
        remove: (expectedRaw?: string) => void;
        /** Settles once another opening can take the lock. */
        close: () => Promise<void>;
    }>((resolve, reject) => {
        if (!locks?.request || !permitsLease()) throw new LocalVaultLockedError();
        const request: Promise<void> = locks.request(sealedKey, {
            mode: 'exclusive', ...(waitSignal ? { signal: waitSignal } : { ifAvailable: true }),
        }, async lock => {
            if (!lock) throw new Error('La bozza è aperta in un’altra scheda.');
            assertNoLocalPurge(owner);
            const vault = readVaultControl(owner);
            if (!permitsLease() || !vault || vault.phase !== 'active') throw new LocalVaultLockedError();
            const witness = JSON.stringify(vault);
            // This key never enters the global ordinary archive capability map.
            const key = await unlockLocalKeyVault(vault.wrappedKey, owner);
            let closed = false;
            let release!: () => void;
            const held = new Promise<void>(done => { release = done; });
            const close = () => {
                closed = true;
                key.fill(0);
                release();
                return request.catch(() => {});
            };
            const requireCurrent = () => {
                try {
                    assertNoLocalPurge(owner);
                    if (!closed && permitsLease() && JSON.stringify(readVaultControl(owner)) === witness) return;
                } catch { /* An unreadable vault or purge marker invalidates this key. */ }
                void close();
                throw new LocalVaultLockedError();
            };
            const read = () => {
                requireCurrent();
                if (readBrowserValueStrict(deviceKey(name, owner)) !== null) throw new LocalCiphertextError();
                const raw = readBrowserValueStrict(sealedKey);
                let plaintext: string | null = null;
                try { if (raw !== null) plaintext = openLocalText(key, owner, sealedKey, raw); }
                catch (error) {
                    // A key released meanwhile proves nothing about the copy.
                    requireCurrent();
                    if (raw === null || !(error instanceof LocalCiphertextError)) throw error;
                    throw new UnreadableDeviceRecordError({ name, raw });
                }
                requireCurrent();
                return { raw, plaintext };
            };
            try {
                requireCurrent();
                resolve({
                    read, close,
                    remove: expectedRaw => {
                        requireCurrent();
                        if (expectedRaw !== undefined && readBrowserValueStrict(sealedKey) !== expectedRaw) {
                            throw new Error('Bozza cambiata: copia più recente conservata.');
                        }
                        removeBrowserValue(sealedKey);
                    },
                    replace: (expectedRaw, plaintext) => {
                        if (read().raw !== expectedRaw) throw new Error('Bozza cambiata: copia più recente conservata.');
                        const raw = plaintext === null ? null : sealLocalText(key, owner, sealedKey, plaintext);
                        requireCurrent();
                        if (raw === null) removeBrowserValue(sealedKey);
                        else writeBrowserValue(sealedKey, raw);
                        if (read().raw !== raw) throw new Error('Impossibile confermare il salvataggio della bozza.');
                        return raw;
                    },
                });
                await held;
            } finally {
                void close();
            }
        });
        request.catch(reject);
    });
}
