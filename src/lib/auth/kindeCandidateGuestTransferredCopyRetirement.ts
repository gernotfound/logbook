import { del, get } from 'idb-keyval';
import { inspectGuestKindeSourceCiphertextStatus } from '../sync/guestKindeSourceCiphertext';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { lockVault } from '../sync/secureArchiveSession';
import { deviceVaultKeyId } from '../sync/secureArchiveKeys';
import { vaultControlMirrorId } from '../sync/secureArchiveControlRecovery';
import { stableStorageKeyInventory } from '../sync/stableStorageKeyInventory';
import { GUEST_SESSION_KEY } from '../sync/sessionKeys';
import { assertNoGuestDeviceRecoveryCopies } from '../sync/guestKindeTransferMutationFence';
import {
    beginLocalPurge, isLocalPurgeIncomplete, markLocalPurgeComplete,
} from '../sync/localPurgeFence';
import { userOwner } from '../sync/owner';
import { KindeCandidateBoundaryError } from './kindeCandidateClient';
import { inspectKindeGuestTransferReservation } from './kindeCandidateGuestTransferIntent';

const GUEST = 'guest';
const GUEST_ARCHIVE = 'logbook:v2:guest';
const GUEST_PREFIX = 'logbook:v2:guest:';
const INTENT_KEY = 'logbook:v2:guest:kinde-transfer-intent';
const TAB_RECEIPT_KEY = 'logbook:kinde-guest-transfer-tab-intent';
const GUEST_MODE_KEY = 'logbook_is_guest';

/**
 * After a verified guest→account transfer, retire only the guest copy whose
 * ciphertext digest matches the transferred source. Account mode, escrow,
 * receipts and any newer guest bytes stay untouched. Incomplete retirement
 * keeps the purge fence so a later retry can finish without claiming success.
 * Ordinary guest logout purge is not reused: after the mode pivot the account
 * identity is active and `logbook_is_guest` must remain false.
 */
export async function retireTransferredGuestCopyAfterVerifiedImport({
    uid, expectedDigest, stillCurrent,
}: {
    uid: string;
    expectedDigest: string;
    stillCurrent: () => boolean;
}): Promise<'guest-copy-retired' | 'guest-copy-already-absent'> {
    if (!stillCurrent() || !/^k_[A-Za-z0-9_-]{43}$/.test(uid)
        || !/^[0-9a-f]{64}$/.test(expectedDigest)) {
        throw new KindeCandidateBoundaryError();
    }
    const owner = userOwner(uid);
    return withGuestLifecycleLock(async (): Promise<'guest-copy-retired' | 'guest-copy-already-absent'> => {
        if (!stillCurrent()) throw new KindeCandidateBoundaryError();
        const escrow = await readGuestKindeAccountEscrow(owner);
        if (!stillCurrent() || !escrow || escrow.uid !== uid
            || escrow.guestCiphertextDigest !== expectedDigest) {
            throw new KindeCandidateBoundaryError();
        }
        assertNoGuestDeviceRecoveryCopies();
        const status = await inspectGuestKindeSourceCiphertextStatus(
            expectedDigest, stillCurrent,
        );
        if (status === 'changed-requires-new-choice') {
            throw new Error('Sorgente guest cambiata: la copia più recente resta sul dispositivo.');
        }
        if (status === 'absent' && !isLocalPurgeIncomplete(GUEST)
            && await get<unknown>(GUEST_ARCHIVE) === undefined) {
            if (localStorage.getItem(GUEST_MODE_KEY) === 'true') {
                throw new Error('Modalità ospite ancora attiva: copia non ritirata.');
            }
            clearRetiredGuestReservation();
            return 'guest-copy-already-absent';
        }
        if (typeof navigator === 'undefined' || !navigator.locks?.request) {
            throw new Error('Coordinamento sicuro multi-scheda non disponibile: pulizia locale sospesa.');
        }
        return navigator.locks.request('thelogbook:secure-archive:' + GUEST, { mode: 'exclusive' }, async (): Promise<'guest-copy-retired'> => {
            if (!stillCurrent()) throw new KindeCandidateBoundaryError();
            assertNoGuestDeviceRecoveryCopies();
            const latest = await inspectGuestKindeSourceCiphertextStatus(expectedDigest, stillCurrent);
            if (latest === 'changed-requires-new-choice') {
                throw new Error('Sorgente guest cambiata: la copia più recente resta sul dispositivo.');
            }
            if (localStorage.getItem(GUEST_MODE_KEY) === 'true') {
                throw new Error('Modalità ospite ancora attiva: copia non ritirata.');
            }
            beginLocalPurge(GUEST);
            await deleteTransferredGuestBytes(stillCurrent);
            markLocalPurgeComplete(GUEST);
            clearRetiredGuestReservation();
            return 'guest-copy-retired';
        });
    });
}

/**
 * Finish a crash-interrupted retirement. Ordinary guest logout purge is not
 * reused: the transfer intent is still present, account mode must stay
 * selected, and a newer guest archive must remain untouched.
 */
export async function resumeInterruptedTransferredGuestCopyRetirement(
    stillCurrent: () => boolean = () => true,
): Promise<void> {
    if (!stillCurrent()) throw new KindeCandidateBoundaryError();
    if (localStorage.getItem(GUEST_MODE_KEY) === 'true') {
        throw new Error('Modalità ospite ancora attiva: copia non ritirata.');
    }
    if (!isLocalPurgeIncomplete(GUEST)) {
        if (await get<unknown>(GUEST_ARCHIVE) === undefined) {
            clearRetiredGuestReservation();
            return;
        }
        throw new Error('Ritiro della copia ospite incompleto: recupero necessario.');
    }
    if (typeof navigator === 'undefined' || !navigator.locks?.request) {
        throw new Error('Coordinamento sicuro multi-scheda non disponibile: pulizia locale sospesa.');
    }
    await navigator.locks.request('thelogbook:secure-archive:' + GUEST, { mode: 'exclusive' }, async () => {
        if (!stillCurrent()) throw new KindeCandidateBoundaryError();
        assertNoGuestDeviceRecoveryCopies();
        const raw = await get<unknown>(GUEST_ARCHIVE);
        if (raw !== undefined) {
            // A surviving archive still needs the original digest. That proof
            // lives in the account escrow, so a locked account vault fails closed.
            throw new Error('Ritiro della copia ospite incompleto: recupero necessario.');
        }
        await deleteTransferredGuestBytes(stillCurrent);
        markLocalPurgeComplete(GUEST);
        clearRetiredGuestReservation();
    });
}

async function deleteTransferredGuestBytes(stillCurrent: () => boolean): Promise<void> {
    lockVault(GUEST);
    await del(GUEST_ARCHIVE);
    if (await get<unknown>(GUEST_ARCHIVE) !== undefined) {
        throw new Error('Copia ospite trasferita non eliminata: originali preservati.');
    }
    if (!stillCurrent()) throw new KindeCandidateBoundaryError();
    for (const storageKey of stableStorageKeyInventory(
        'Inventario localStorage modificato durante il ritiro della copia ospite.',
    )) {
        if (storageKey === GUEST_MODE_KEY) continue;
        if (storageKey.startsWith(GUEST_PREFIX) || storageKey === GUEST_SESSION_KEY) {
            localStorage.removeItem(storageKey);
        }
    }
    await del(vaultControlMirrorId(GUEST));
    await del(deviceVaultKeyId(GUEST));
    localStorage.removeItem('logbook:v2:guest:secure-vault-control');
    if (await get<unknown>(GUEST_ARCHIVE) !== undefined
        || await get(deviceVaultKeyId(GUEST)) !== undefined
        || localStorage.getItem(GUEST_MODE_KEY) === 'true') {
        throw new Error('Ritiro della copia ospite incompleto: recupero necessario.');
    }
}

function clearRetiredGuestReservation(): void {
    const reservation = inspectKindeGuestTransferReservation();
    if (reservation.kind === 'absent') {
        sessionStorage.removeItem(TAB_RECEIPT_KEY);
        return;
    }
    localStorage.removeItem(INTENT_KEY);
    sessionStorage.removeItem(TAB_RECEIPT_KEY);
}
