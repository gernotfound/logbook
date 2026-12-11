import { captureKindeCandidateSessionFence, KindeCandidateBoundaryError, readKindeCandidateAccess } from './kindeCandidateClient';
import { isActiveConsentRevision, parseLocalConsentGeneration, parseLocalWithdrawal } from './kindeConsentRevision';
import { userOwner } from '../sync/owner';
import { readBrowserValueStrict, removeBrowserValue, writeBrowserValue } from '../sync/browserStorage';
import { isAccountDeletionPending } from '../sync/accountGate';
import { isLocalPurgeIncomplete, readLocalPurgeScope } from '../sync/localPurgeFence';
import { purgeOwnerLocalData } from '../db/ownerLocalPurge';
import { assertPurgeIdentitySafe } from '../db/ownerPurgeIdentityFence';

type Principal = { uid: string; fenceEpoch: number; healthConsentRevision: number };

/** The user explicitly retires the device's previous health archive.
 * The server has independently proved the newer consent and prior erasure.
 * Never adopt or replay a journal from a lower consent generation.
 */
export async function prepareKindeCandidateRenewedDevice({
    confirmsRemoval, expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    confirmsRemoval: boolean;
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<void> {
    const revision = expected.healthConsentRevision;
    if (confirmsRemoval !== true || !isActiveConsentRevision(revision) || revision <= 1
        || !/^k_[A-Za-z0-9_-]{43}$/.test(expected.uid)
        || !Number.isSafeInteger(expected.fenceEpoch) || expected.fenceEpoch < 1
        || typeof navigator === 'undefined' || !navigator.locks?.request) throw new KindeCandidateBoundaryError();
    const owner = userOwner(expected.uid);
    const generationKey = `logbook:v2:${owner}:health-consent-generation`;
    const withdrawalKey = `logbook:v2:${owner}:health-consent-withdrawal`;
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const safeIdentity = () => {
        if (!fence.stillCurrent() || isAccountDeletionPending(owner)
            || (readBrowserValueStrict('logbook_is_guest') ?? 'false') !== 'false') {
            throw new KindeCandidateBoundaryError();
        }
        assertPurgeIdentitySafe(owner, true);
    };
    await navigator.locks.request('thelogbook:health-withdrawal:' + owner,
        { mode: 'exclusive', ifAvailable: true }, async lock => {
        if (!lock) throw new KindeCandidateBoundaryError();
        safeIdentity();
        const generation = readBrowserValueStrict(generationKey);
        const withdrawal = readBrowserValueStrict(withdrawalKey);
        const prior = parseLocalConsentGeneration(generation);
        const marker = parseLocalWithdrawal(withdrawal);
        // Only a completed purge may resume the narrow crash window after
        // publication of the successor generation but before marker removal.
        const completing = prior === revision && marker !== null
            && marker.revision < revision && readLocalPurgeScope(owner) === 'health'
            && !isLocalPurgeIncomplete(owner);
        if (prior === revision && withdrawal === null) {
            if (isLocalPurgeIncomplete(owner)) throw new KindeCandidateBoundaryError();
            return;
        }
        if ((!completing && prior >= revision) || (marker && marker.revision >= revision)) {
            throw new KindeCandidateBoundaryError();
        }
        const check = () => {
            safeIdentity();
            if (readBrowserValueStrict(generationKey) !== generation
                || readBrowserValueStrict(withdrawalKey) !== withdrawal) throw new KindeCandidateBoundaryError();
        };
        await purgeOwnerLocalData(owner, false, {
            preflight: async () => {
                check();
                const access = await readKindeCandidateAccess({ send, browserCookies, stillCurrent: fence.stillCurrent });
                check();
                if (access.kind !== 'consent-confirmed' || access.principal.uid !== expected.uid
                    || access.principal.fenceEpoch !== expected.fenceEpoch
                    || access.principal.healthConsentRevision !== revision) throw new KindeCandidateBoundaryError();
            },
            afterFence: async () => { check(); },
            assertStillSafe: check,
            afterComplete: () => {
                check();
                // The old fitness realms fail before the withdrawal marker is
                // removed. Keep the purge fence until the new vault is durable.
                writeBrowserValue(generationKey, String(revision));
                if (readBrowserValueStrict(generationKey) !== String(revision)) throw new KindeCandidateBoundaryError();
                removeBrowserValue(withdrawalKey);
                if (readBrowserValueStrict(withdrawalKey) !== null) throw new KindeCandidateBoundaryError();
            },
        }, 'health');
    });
}
