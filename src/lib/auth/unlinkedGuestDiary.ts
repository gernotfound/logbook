import { get } from 'idb-keyval';
import { useAppStore } from '../../store/useAppStore';
import { readBrowserValueStrict, removeBrowserValue, writeBrowserValue } from '../sync/browserStorage';
import { assertNoPendingKindeGuestTransferForLifecycle } from '../sync/guestKindeTransferMutationFence';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { readLocal } from '../sync/localArchiveBootstrap';
import { validateLocalEnvelope, type LocalEnvelope } from '../sync/localEnvelopeValidation';
import { SEALED_LOCAL_PREFIX } from '../sync/secureArchiveCipher';
import { reconcileGuestVaultControl } from '../sync/secureArchiveMigration';
import { readArchiveRecordApart } from '../sync/secureArchiveRepository';
import { lockVault, unlockVaultForOwner } from '../sync/secureArchiveSession';
import {
    activateGuestSession, captureSession, GUEST_REVOCATION_KEY, GUEST_SESSION_KEY,
    invalidateSession, isActiveGuestSession, isCurrentSession,
} from '../sync/session';

const GUEST_ARCHIVE = 'logbook:v2:guest';
const GUEST_MODE = 'logbook_is_guest';
const GUEST_ID = /^[0-9a-f]{32}$/;

/** The person confirmed leaving the guest diary, but its removal did not finish. */
export const isGuestDeletionRequested = () => readBrowserValueStrict(GUEST_REVOCATION_KEY) !== null;

/** Nobody uses it, no account transfer owns it and nobody asked to delete it. */
function isGuestUnlinked(): boolean {
    assertNoPendingKindeGuestTransferForLifecycle();
    return readBrowserValueStrict(GUEST_MODE) !== 'true' && !isGuestDeletionRequested();
}

export async function hasUnlinkedGuestDiary(): Promise<boolean> {
    return isGuestUnlinked() && await get<unknown>(GUEST_ARCHIVE) !== undefined;
}

/** Another tab already made it the diary in use: a page that shows no guest
 * only has to reload. `isActiveGuestSession` cannot tell, because a page that
 * never was a guest adopts the identifier the other tab just wrote. */
export async function isGuestDiaryOpenedElsewhere(): Promise<boolean> {
    return readBrowserValueStrict(GUEST_MODE) === 'true' && !isGuestDeletionRequested()
        && GUEST_ID.test(readBrowserValueStrict(GUEST_SESSION_KEY) ?? '')
        && useAppStore.getState().userData === null && await get<unknown>(GUEST_ARCHIVE) !== undefined;
}

/** A marked archive belongs to a transfer whose reservation was lost. */
function requireOrdinaryGuest(local: LocalEnvelope | undefined): void {
    if (!local || local.guestKindeHandoff) throw new Error('Diario ospite assente o legato a un trasferimento.');
}

/**
 * Makes the diary left on this device the one in use again, unchanged and
 * editable. The caller must reload: only the ordinary guest start shows it.
 * Nothing is moved to an account. If any check fails the previous mode returns.
 */
export async function reopenUnlinkedGuestDiary(stillCurrent: () => boolean = () => true): Promise<void> {
    await withGuestLifecycleLock(async () => {
        const ramIsEmpty = () => {
            const state = useAppStore.getState();
            return state.userData === null && state.localWorkout === null
                && !state.localPersistenceBlocked && !state.syncing;
        };
        const raw = await get<unknown>(GUEST_ARCHIVE);
        if (!stillCurrent() || !isGuestUnlinked() || !ramIsEmpty()
            || typeof raw !== 'string' || !raw.startsWith(SEALED_LOCAL_PREFIX)) {
            throw new Error('Diario ospite non riapribile: archivio preservato.');
        }
        const previousMode = readBrowserValueStrict(GUEST_MODE);
        const previousId = readBrowserValueStrict(GUEST_SESSION_KEY);
        // The non-secret identifier may be what was lost. The sealed archive
        // and its device key, checked below, are what prove this diary.
        const id = previousId && GUEST_ID.test(previousId) ? previousId
            : Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
        try {
            await reconcileGuestVaultControl();
            const unlinked = () => stillCurrent() && isGuestUnlinked();
            // Proven before the mode changes: a crash after that write must
            // always restart into a diary that opens and can be left.
            requireOrdinaryGuest(validateLocalEnvelope(await readArchiveRecordApart('guest', unlinked), 'guest'));
            if (!unlinked()) throw new Error('Sessione cambiata durante la riapertura.');
            writeBrowserValue(GUEST_SESSION_KEY, id);
            writeBrowserValue(GUEST_MODE, 'true');
            activateGuestSession(id);
            const session = captureSession();
            const current = () => stillCurrent() && isCurrentSession(session) && isActiveGuestSession();
            const grant = await unlockVaultForOwner('guest', current);
            requireOrdinaryGuest(await readLocal('guest'));
            const unchanged = await get<unknown>(GUEST_ARCHIVE) === raw;
            assertNoPendingKindeGuestTransferForLifecycle();
            if (!unchanged || !current() || !grant.isCurrent() || !ramIsEmpty()) {
                throw new Error('Diario ospite cambiato durante la riapertura.');
            }
        } catch (error) {
            const restore = (key: string, value: string | null) => {
                if (value === null) removeBrowserValue(key); else writeBrowserValue(key, value);
            };
            try {
                restore(GUEST_MODE, previousMode);
                restore(GUEST_SESSION_KEY, previousId);
            } finally {
                invalidateSession();
                lockVault('guest');
            }
            throw error;
        }
    });
}
