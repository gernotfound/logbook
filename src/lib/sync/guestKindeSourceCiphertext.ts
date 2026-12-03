import { get } from 'idb-keyval';
import { LocalCiphertextError, SEALED_LOCAL_PREFIX } from './secureArchiveCipher';

const GUEST_ARCHIVE = 'logbook:v2:guest';
const MAX_CIPHERTEXT_LENGTH = 64 * 1024 * 1024;

/**
 * An opaque, account-vault authenticated witness to the exact guest archive
 * ciphertext AFTER the guest handoff marker was committed. A digest mismatch
 * cannot authorize import or purge; it does not mean the old guest is empty.
 * No guest key is opened when an account later rechecks the fingerprint.
 */
export async function readGuestKindeSourceCiphertextDigest(): Promise<string> {
    const raw = await get<unknown>(GUEST_ARCHIVE);
    if (typeof raw !== 'string' || !raw.startsWith(SEALED_LOCAL_PREFIX)
        || raw.length > MAX_CIPHERTEXT_LENGTH) throw new LocalCiphertextError();
    const hash = new Uint8Array(await crypto.subtle.digest(
        'SHA-256', new TextEncoder().encode(raw),
    ));
    return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function assertGuestKindeSourceCiphertextUnchanged(
    expected: string, current: () => boolean,
): Promise<void> {
    if (!current() || !/^[0-9a-f]{64}$/.test(expected)) {
        throw new Error('Sorgente guest non verificabile: copie cifrate preservate.');
    }
    const observed = await readGuestKindeSourceCiphertextDigest();
    if (!current() || observed !== expected) {
        throw new Error('Sorgente guest cambiata: importazione bloccata, entrambe le copie preservate.');
    }
}
