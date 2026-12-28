import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { useDialogStore } from '../../store/useDialogStore';
import { UserDataSchema } from '../../lib/schema';
import type { UserData } from '../../types';
import { getCachedCatalog } from '../../lib/catalog/catalogService';
import { resolveEffectiveExercises, resolveEffectiveFoods } from '../../lib/catalog/deltaResolver';
import { getResolvedDefaultUserData } from './defaultUserData';
import { activateGuestSession, captureSession, isCurrentSession, type SessionSnapshot, GUEST_REVOCATION_KEY, GUEST_SESSION_KEY } from '../../lib/sync/session';
import { withGuestLifecycleLock } from '../../lib/sync/guestLifecycleLock';
import { readBrowserValueStrict, removeBrowserValue, writeBrowserValue } from '../../lib/sync/browserStorage';
import { ensureLocalVaultReady } from '../../lib/sync/secureArchiveUnlockFlow';
import { isVaultUnlocked } from '../../lib/sync/secureArchiveSession';
import { assertNoPendingKindeGuestTransferForLifecycle, GuestKindeTransferFrozenError } from '../../lib/sync/guestKindeTransferMutationFence';
import { GUEST_KEY } from '../../lib/sync/sessionKeys';
import { hasUnlinkedGuestDiary, isGuestDiaryOpenedElsewhere, reopenUnlinkedGuestDiary } from '../../lib/auth/unlinkedGuestDiary';

export { GUEST_KEY } from '../../lib/sync/sessionKeys';

/** The same guard used at both asynchronous guest bootstrap boundaries. */
export function isGuestVaultReadinessCurrent(
    session: SessionSnapshot,
    vaultReady: (owner: string) => boolean = isVaultUnlocked,
): boolean {
    return session.owner === 'guest' && isCurrentSession(session) && vaultReady('guest');
}

const reloadPage = () => { window.location.reload(); };

type GuestLoginDependencies = {
    purgeGuest: () => Promise<unknown>;
    // Encrypted orphan inspection precedes every new guest generation.
    guardGuestActivation: () => Promise<void>;
    authRunRef: RefObject<number>;
    isGuestRef: RefObject<boolean>;
    setIsGuest: Dispatch<SetStateAction<boolean>>;
    setUserData: ReturnType<typeof useAppStore.getState>['setUserData'];
    reloadDocument?: () => void;
};

// The provider owns Auth state. This hook preserves the guest generation lock,
// archive cleanup and vault readiness before publishing guest data.
export function useGuestLogin({
    authRunRef, isGuestRef, setIsGuest, setUserData,
    purgeGuest, guardGuestActivation, reloadDocument = reloadPage,
}: GuestLoginDependencies) {
    const loginAsGuest = useCallback(async (stillCurrent: () => boolean = () => true) => {
        const authRun = authRunRef.current;
        // Guest cleanup cancels store syncs and advances their epoch. That
        // expected reset must not invalidate a queued guest login, whereas
        // any session generation change must.
        const isOriginalAttemptCurrent = () => stillCurrent() && authRunRef.current === authRun;
        const activation: { session: SessionSnapshot | null } = { session: null };
        // «Continua senza account» over a diary already here means that diary,
        // never a new one on top of it.
        try {
            if (!isGuestRef.current && await isGuestDiaryOpenedElsewhere()) {
                if (isOriginalAttemptCurrent()) reloadDocument();
                return;
            }
            if (await hasUnlinkedGuestDiary()) {
                if (!isOriginalAttemptCurrent()) return;
                try {
                    await reopenUnlinkedGuestDiary(isOriginalAttemptCurrent);
                } catch {
                    if (isOriginalAttemptCurrent()) void useDialogStore.getState().showAlert(
                        'Su questo dispositivo c’è già un diario senza account, ma non è stato possibile aprirlo. Non è stato cancellato nulla. Chiudi le altre schede di TheLogBook e riprova. Se succede ancora, chiedi assistenza e non cancellare i dati del browser.');
                    return;
                }
                reloadDocument();
                return;
            }
        } catch { /* An unfinished transfer or unreadable storage: the guarded path below explains it. */ }
        try {
            // Serialize the entire cleanup-to-activation transition across tabs.
            // An older logout must never delete a new guest generation.
            await withGuestLifecycleLock(async () => {
                if (!isOriginalAttemptCurrent()) return;
                // An unfinished guest→account transfer owns this exact
                // generation. Never mint a fresh guest ID over its escrow.
                assertNoPendingKindeGuestTransferForLifecycle();
                await guardGuestActivation();
                if (readBrowserValueStrict(GUEST_REVOCATION_KEY) !== null) {
                    await purgeGuest();
                    if (!isOriginalAttemptCurrent()) return;
                    // This realm might still hold the revoked guest's snapshot.
                    // Do not seed the new generation with data from that session.
                    useAppStore.getState().resetStore();
                }
                const bytes = crypto.getRandomValues(new Uint8Array(16));
                const id = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
                writeBrowserValue(GUEST_SESSION_KEY, id);
                writeBrowserValue(GUEST_KEY, 'true');
                removeBrowserValue(GUEST_REVOCATION_KEY);
                activateGuestSession(id);
                // Capture under the lock: Auth may change before its Promise
                // resumes, so the caller cannot capture a newer epoch as its own.
                activation.session = captureSession();
                useDialogStore.getState().cancelAll();
            });
        } catch (error) {
            if (!isOriginalAttemptCurrent() && (!activation.session || !isCurrentSession(activation.session))) return;
            // The sign-in screen has no save banner: only a dialog is seen there.
            void useDialogStore.getState().showAlert(error instanceof GuestKindeTransferFrozenError
                ? 'Hai iniziato a creare un account e non hai finito. Concludi o annulla quella registrazione prima di aprire un nuovo diario.'
                : 'Non è stato possibile aprire il diario senza account. Chiudi le altre schede di TheLogBook e riprova.');
            return;
        }
        // Guest activation and vault provisioning are separate awaits. A
        // logout, account switch or other tab may revoke this generation
        // before the vault is ready. Never promote a stale guest into Zustand.
        if (!activation.session || activation.session.owner !== 'guest' || !isCurrentSession(activation.session)) return;
        let guestSession = activation.session;
        // The initiating Kinde/host action can expire while vault or catalog
        // readiness awaits, even if the guest generation itself remains active.
        const canPublishGuest = () => isOriginalAttemptCurrent()
            && isGuestVaultReadinessCurrent(guestSession);
        await ensureLocalVaultReady('guest');
        // A cancelled readiness Promise may resolve without an unlocked vault.
        if (!canPublishGuest()) return;
        const previous = useAppStore.getState();
        // An ownerless/foreign snapshot must not seed a new guest generation.
        if ((previous.userData !== null || previous.localWorkout !== null) && previous.dataOwner !== 'guest') {
            previous.resetStore();
            // The reset also advances the epoch of this same, just verified guest.
            guestSession = captureSession();
        }
        const currentData = useAppStore.getState().userData;
        let nextData: UserData | null = null;
        if (!currentData) {
            const catalog = await getCachedCatalog();
            nextData = UserDataSchema.parse(getResolvedDefaultUserData(catalog)) as unknown as UserData;
        } else {
            const hasCatalogExercises = Array.isArray(currentData.library) && currentData.library.some(e => e.isDefault === true);
            const hasCatalogFoods = Array.isArray(currentData.customFoods) && currentData.customFoods.some(f => f.isCustom === false);
            if (!hasCatalogExercises || !hasCatalogFoods) {
                const catalog = await getCachedCatalog();
                const resolvedLibrary = !hasCatalogExercises
                    ? resolveEffectiveExercises(catalog.exercises, currentData.library || [], currentData.catalogOverrides)
                    : currentData.library;
                const resolvedFoods = !hasCatalogFoods
                    ? resolveEffectiveFoods(catalog.foods, currentData.customFoods || [], currentData.catalogOverrides)
                    : currentData.customFoods;
                nextData = {
                    ...currentData,
                    library: resolvedLibrary,
                    customFoods: resolvedFoods,
                };
            }
        }
        // The catalog may have awaited while another account was activated.
        // Publish the guest flag and its data only after the same final check.
        if (!canPublishGuest()) return;
        isGuestRef.current = true;
        setIsGuest(true);
        if (nextData) setUserData(nextData);
    }, [authRunRef, isGuestRef, setIsGuest, setUserData, purgeGuest, guardGuestActivation, reloadDocument]);

    return loginAsGuest;
}
