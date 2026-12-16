import { get } from 'idb-keyval';
import { assertWellFormedLocalCiphertext, LocalCiphertextError } from './secureArchiveCipher';
import { readBrowserValueStrict } from './browserStorage';
import { assertNoGuestDeviceRecoveryCopies } from './guestKindeTransferMutationFence';

const GUEST_ARCHIVE = 'logbook:v2:guest';
const MAX_CIPHERTEXT_LENGTH = 64 * 1024 * 1024;
const GUEST_WITHDRAWAL = 'logbook:v2:guest:health-consent-withdrawal';

export function isGuestKindeTransferHealthConsentClear(): boolean {
    try { return readBrowserValueStrict(GUEST_WITHDRAWAL) === null; }
    catch { return false; }
}

/**
 * An opaque, account-vault authenticated witness to the exact guest archive
 * ciphertext AFTER the guest handoff marker was committed. A digest mismatch
 * cannot authorize import or purge; it does not mean the old guest is empty.
 * No guest key is opened when an account later rechecks the fingerprint.
 */
export async function readGuestKindeSourceCiphertextDigest(): Promise<string> {
    assertNoGuestDeviceRecoveryCopies();
    const raw = await get<unknown>(GUEST_ARCHIVE);
    if (typeof raw !== 'string' || raw.length > MAX_CIPHERTEXT_LENGTH) {
        throw new LocalCiphertextError();
    }
    // A changed but malformed payload is NOT a valid late business edit.
    // The guest key is not available here, so framing is not AEAD proof.
    assertWellFormedLocalCiphertext(raw);
    const hash = new Uint8Array(await crypto.subtle.digest(
        'SHA-256', new TextEncoder().encode(raw),
    ));
    // WebCrypto yields to other tabs. Do not attest a hash of ciphertext
    // that was replaced while hashing; a stable read is not a write lock.
    if (await get<unknown>(GUEST_ARCHIVE) !== raw) {
        throw new Error('Sorgente guest cambiata durante la verifica: copie cifrate preservate.');
    }
    assertNoGuestDeviceRecoveryCopies();
    return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Account-side observation of the original guest: only a stable formatted
 * ciphertext mismatch is eligible for explicit re-choice, never a new write.
 * No AEAD authentication, import or cloud proof can follow from this result.
 */
export async function inspectGuestKindeSourceCiphertextStatus(
    expected: string, current: () => boolean,
): Promise<'intact' | 'changed-requires-new-choice'> {
    if (!current() || !/^[0-9a-f]{64}$/.test(expected)
        || !isGuestKindeTransferHealthConsentClear()) {
        throw new Error('Sorgente guest non verificabile: copie cifrate preservate.');
    }
    const before = await readGuestKindeSourceCiphertextDigest();
    if (!current() || !isGuestKindeTransferHealthConsentClear()) {
        throw new Error('Consenso o sessione ospite non verificabile: originali preservati.');
    }
    const after = await readGuestKindeSourceCiphertextDigest();
    if (!current() || !isGuestKindeTransferHealthConsentClear() || before !== after) {
        throw new Error('Sorgente guest instabile durante il controllo: originali preservati.');
    }
    return before === expected ? 'intact' : 'changed-requires-new-choice';
}

export class GuestKindeSourceChangedError extends Error {
    constructor() {
        super('Sorgente guest cambiata: importazione bloccata, entrambe le copie preservate.');
        this.name = 'GuestKindeSourceChangedError';
    }
}

export async function assertGuestKindeSourceCiphertextUnchanged(
    expected: string, current: () => boolean,
): Promise<void> {
    if (!current() || !/^[0-9a-f]{64}$/.test(expected)) {
        throw new Error('Sorgente guest non verificabile: copie cifrate preservate.');
    }
    if (!isGuestKindeTransferHealthConsentClear()) {
        throw new Error('Consenso salute ospite revocato o non leggibile: trasferimento bloccato.');
    }
    const observed = await readGuestKindeSourceCiphertextDigest();
    if (!current()) throw new Error('Sessione ospite non verificabile: trasferimento bloccato.');
    if (!isGuestKindeTransferHealthConsentClear()) {
        throw new Error('Consenso salute ospite revocato o non leggibile: trasferimento bloccato.');
    }
    if (observed !== expected) throw new GuestKindeSourceChangedError();
}
