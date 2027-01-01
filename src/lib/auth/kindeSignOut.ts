import { get } from 'idb-keyval';
import { purgeOwnerLocalData } from '../db/ownerLocalPurge';
import { assertPurgeIdentitySafe } from '../db/ownerPurgeIdentityFence';
import { readBrowserValueStrict, removeBrowserValue, writeBrowserValue } from '../sync/browserStorage';
import { deviceKey, protectedDeviceKey, SIGN_OUT_PRESERVED_COPY } from '../sync/deviceStorageKeys';
import { guestKindeAccountEscrowStorageKey } from '../sync/guestKindeAccountEscrowRecord';
import { assertNoPendingKindeGuestTransferForLifecycle } from '../sync/guestKindeTransferMutationFence';
import { isLocalPurgeIncomplete, isLocalPurgePending, readLocalPurgeScope } from '../sync/localPurgeFence';
import { canonical, digest, parseArchive } from '../sync/onlineSessionLocal';
import { userOwner } from '../sync/owner';
import { readArchiveRecordApart } from '../sync/secureArchiveRepository';
import { KindeCandidateBoundaryError } from './kindeCandidateClient';
import { WORKOUT_SLOT } from './kindeCandidateWorkoutDraft';
import {
    KINDE_SIGN_OUT_REQUEST, readKindeSignOutRequest, withKindeSignOutLock, type SignOutRequest,
} from './kindeSignOutRequest';
import { deviceKeys } from './kindeWorkoutGrant';

class SignOutCopyChanged extends Error {}

export async function accountCopyProof(uid: string, stillCurrent: () => boolean) {
    const owner = userOwner(uid);
    const archive = await get<unknown>('logbook:v2:' + owner);
    const draftPrefix = protectedDeviceKey('draft', owner);
    const drafts = deviceKeys().filter(key => key.startsWith(draftPrefix))
        .sort((left, right) => left < right ? -1 : left > right ? 1 : 0)
        .map(key => [key, readBrowserValueStrict(key)]);
    const proof = await digest(canonical([archive ?? null, drafts]));
    if (!stillCurrent()) throw new KindeCandidateBoundaryError();
    return proof;
}

/** The consent generation and a withdrawal still to be confirmed stay behind:
 * they hold no diary data, and losing them would lose the person's decision. */
async function removeAccountCopy(request: SignOutRequest, stillCurrent: () => boolean): Promise<void> {
    const { uid } = request;
    const owner = userOwner(uid);
    const identitySafe = () => assertPurgeIdentitySafe(owner, true);
    let proof = request.copyProof;
    let checked = request.checked === true && isLocalPurgePending(owner);
    // The encrypted copies of an unfinished guest transfer are its only proof.
    const mayBegin = () => {
        identitySafe();
        assertNoPendingKindeGuestTransferForLifecycle();
        if (!stillCurrent()) throw new KindeCandidateBoundaryError();
    };
    await purgeOwnerLocalData(owner, false, {
        preflight: async () => {
            mayBegin();
            if (!checked && !proof) {
                // A request from the previous release has no approval for unsaved data.
                proof = await accountCopyProof(uid, stillCurrent);
                const { transferring, workout, unsaved } = await inspectAccountCopy(uid, stillCurrent);
                if (transferring || workout || unsaved) throw new SignOutCopyChanged();
            }
        },
        afterFence: async () => {
            mayBegin();
            if (!checked) {
                if (!proof || proof !== await accountCopyProof(uid, stillCurrent)) throw new SignOutCopyChanged();
                // Record approval only after freezing writers and checking the
                // exact copy, so partial deletion can resume after interruption.
                const checkedRaw = request.raw.replace(/:checked$/, '') + (request.copyProof ? '' : ':' + proof) + ':checked';
                writeBrowserValue(KINDE_SIGN_OUT_REQUEST, checkedRaw);
                if (readBrowserValueStrict(KINDE_SIGN_OUT_REQUEST) !== checkedRaw) throw new KindeCandidateBoundaryError();
                checked = true;
            }
        },
        assertStillSafe: identitySafe,
        // An account deletion already running here keeps its wider scope.
    }, readLocalPurgeScope(owner) ?? 'health');
}

async function finishAccountSignOut(request: SignOutRequest, stillCurrent: () => boolean, preserveOnChange: boolean): Promise<boolean> {
    try { await removeAccountCopy(request, stillCurrent); }
    catch (error) {
        if (!(error instanceof SignOutCopyChanged)) throw error;
        const owner = userOwner(request.uid);
        const archive = preserveOnChange ? await readArchiveRecordApart(owner, stillCurrent).catch(() => undefined) : undefined;
        if (archive !== undefined && stillCurrent()) {
            const { sessionWitness } = parseArchive(archive, owner);
            writeBrowserValue(deviceKey(SIGN_OUT_PRESERVED_COPY, owner), sessionWitness);
        }
        if (!stillCurrent()) throw new KindeCandidateBoundaryError();
        removeBrowserValue(KINDE_SIGN_OUT_REQUEST);
        return false;
    }
    removeBrowserValue(KINDE_SIGN_OUT_REQUEST);
    return true;
}

/** Ends the session, then removes the copy. False when the session is over but
 * the copy is still here. A changed copy has to be kept without automatic retry. */
export async function signOutAndRemoveAccountCopy({ uid, copyProof, stillCurrent, revoke }: {
    uid: string; copyProof: string; stillCurrent: () => boolean; revoke: () => Promise<void>;
}): Promise<boolean> {
    return withKindeSignOutLock({ mode: 'exclusive' }, async () => {
        if (!stillCurrent()) throw new KindeCandidateBoundaryError();
        const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
        const raw = `${uid}:${nonce}:${copyProof}`;
        writeBrowserValue(KINDE_SIGN_OUT_REQUEST, raw);
        await revoke();
        try { return await finishAccountSignOut({ uid, raw, copyProof }, stillCurrent, true); }
        catch { return false; }
    });
}

/** Closes a request with the verified answer about who is signed in. If that
 * account is still in, the exit never happened and nothing is removed. */
export async function settleKindeSignOut(request: SignOutRequest, signedInUid: string | null, stillCurrent: () => boolean,
    preserveOnChange = true): Promise<'removed' | 'kept'> {
    return withKindeSignOutLock({ mode: 'exclusive' }, async () => {
        if (!stillCurrent() || readKindeSignOutRequest()?.raw !== request.raw) return 'kept';
        // A removal already begun is finished in any case: half a copy opens nothing.
        const remove = signedInUid !== request.uid || isLocalPurgeIncomplete(userOwner(request.uid));
        if (remove) return await finishAccountSignOut(request, stillCurrent, preserveOnChange) ? 'removed' : 'kept';
        removeBrowserValue(KINDE_SIGN_OUT_REQUEST);
        return 'kept';
    });
}

type AccountCopyState = { transferring: boolean; workout: boolean; unsaved: boolean };

/** What only this device holds. A copy that cannot be read counts as unsaved. */
export async function inspectAccountCopy(uid: string, stillCurrent: () => boolean): Promise<AccountCopyState> {
    const owner = userOwner(uid);
    let intent = false;
    try { assertNoPendingKindeGuestTransferForLifecycle(); } catch { intent = true; }
    let transferring = intent;
    if (isLocalPurgePending(owner)) return { transferring, workout: false, unsaved: false };
    const drafts = deviceKeys().filter(key => key.startsWith(protectedDeviceKey('draft', owner)));
    const workoutKey = protectedDeviceKey(WORKOUT_SLOT, owner);
    let unsaved = drafts.some(key => key !== workoutKey);
    try {
        const stored = await get<unknown>('logbook:v2:' + owner) !== undefined;
        const escrow = await get<unknown>(guestKindeAccountEscrowStorageKey(owner)) !== undefined;
        // Until the archive says the import is over, the escrow is the guest diary.
        transferring ||= escrow;
        if (stored) {
            const archive = parseArchive(await readArchiveRecordApart(owner, stillCurrent), owner);
            unsaved ||= archive.pending !== undefined || archive.unsent !== undefined;
            if (archive.guestImport) transferring = archive.guestImport.state === 'staged' || intent;
        }
    } catch { unsaved = true; }
    return { transferring, workout: drafts.includes(workoutKey), unsaved };
}
