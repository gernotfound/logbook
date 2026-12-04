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
import { clearAuthenticatedOwnerHint } from '../../lib/sync/authOwnerHint';
import { ensureLocalVaultReady } from '../../lib/sync/secureArchiveUnlockFlow';
import { isVaultUnlocked } from '../../lib/sync/secureArchiveSession';
import { assertNoPendingKindeGuestTransferForLifecycle, GuestKindeTransferFrozenError } from '../../lib/sync/guestKindeTransferMutationFence';
import { GUEST_KEY } from '../../lib/sync/sessionKeys';

export { GUEST_KEY } from '../../lib/sync/sessionKeys';

/** The same guard used at both asynchronous guest bootstrap boundaries. */
export function isGuestVaultReadinessCurrent(
    session: SessionSnapshot,
    vaultReady: (owner: string) => boolean = isVaultUnlocked,
): boolean {
    return session.owner === 'guest' && isCurrentSession(session) && vaultReady('guest');
}

type GuestMigrationStatus = 'idle' | 'pending' | 'failed';
type GuestLoginDependencies = {
    // The host provider supplies its opaque session object (never just a UID).
    // Equality after async locks rejects an account swap, including A→B→A.
    readAuthIdentity: () => unknown;
    purgeGuest: () => Promise<unknown>;
    // Kinde-first enforces encrypted orphan inspection before a new guest
    // generation. Legacy Auth must not require an unlocked vault before its
    // first activation; both modes still reject a pending reservation.
    guardGuestActivation?: () => Promise<void>;
    authRunRef: RefObject<number>;
    isGuestRef: RefObject<boolean>;
    setIsGuest: Dispatch<SetStateAction<boolean>>;
    setGuestMigrationStatus: Dispatch<SetStateAction<GuestMigrationStatus>>;
    setUserData: ReturnType<typeof useAppStore.getState>['setUserData'];
    setSaveError: ReturnType<typeof useAppStore.getState>['setSaveError'];
};

// The provider owns Auth state. This hook preserves the guest generation lock,
// archive cleanup and vault readiness before publishing guest data.
export function useGuestLogin({
    authRunRef, isGuestRef, setIsGuest, setGuestMigrationStatus, setUserData, setSaveError,
    readAuthIdentity, purgeGuest, guardGuestActivation,
}: GuestLoginDependencies) {
    const loginAsGuest = useCallback(async (stillCurrent: () => boolean = () => true) => {
        const originalUser = readAuthIdentity();
        const authRun = authRunRef.current;
        // Guest cleanup cancels store syncs and advances their epoch. That
        // expected reset must not invalidate a queued guest login, whereas
        // any Auth generation change (including null -> account -> null) must.
        const isOriginalAttemptCurrent = () => stillCurrent()
            && readAuthIdentity() === originalUser && authRunRef.current === authRun;
        const activation: { session: SessionSnapshot | null } = { session: null };
        try {
            // Serialize the entire cleanup-to-activation transition across tabs.
            // An older logout must never delete a new guest generation.
            await withGuestLifecycleLock(async () => {
                if (!isOriginalAttemptCurrent()) return;
                // An unfinished guest→account transfer owns this exact
                // generation. Never mint a fresh guest ID over its escrow.
                assertNoPendingKindeGuestTransferForLifecycle();
                if (guardGuestActivation) await guardGuestActivation();
                clearAuthenticatedOwnerHint();
                if (readBrowserValueStrict(GUEST_REVOCATION_KEY) !== null) {
                    await purgeGuest();
                    if (!isOriginalAttemptCurrent()) return;
                    // This realm might still hold the revoked guest's snapshot.
                    // Do not seed the new generation with data from that session.
                    useAppStore.getState().resetStore({ force: true });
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
            setSaveError(error instanceof GuestKindeTransferFrozenError
                ? 'Trasferimento ospite in sospeso: completa o annulla in sicurezza il tentativo originale prima di creare una nuova sessione locale.'
                : 'Impossibile avviare la modalità locale: pulizia o coordinamento delle sessioni non disponibile. I dati esistenti restano protetti.');
            return;
        }
        // Guest activation and vault provisioning are separate awaits. A
        // logout, account switch or other tab may revoke this generation
        // before the vault is ready. Never promote a stale guest into Zustand.
        if (!activation.session || activation.session.owner !== 'guest' || !isCurrentSession(activation.session)) return;
        const guestSession = activation.session;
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
            previous.resetStore({ force: true });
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
        setGuestMigrationStatus('idle');
        if (nextData) setUserData(nextData);
    }, [authRunRef, isGuestRef, setIsGuest, setGuestMigrationStatus, setSaveError, setUserData, readAuthIdentity, purgeGuest, guardGuestActivation]);

    return loginAsGuest;
}
