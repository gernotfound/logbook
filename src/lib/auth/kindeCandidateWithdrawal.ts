import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    parseKindeConsentProof, readKindeCandidateJson,
} from './kindeCandidateClient';
import { readKindeCandidateIdentity } from './kindeCandidateIdentity';
import { readBrowserValueStrict, writeBrowserValue } from '../sync/browserStorage';
import { userOwner } from '../sync/owner';
import { isAccountDeletionPending } from '../sync/accountGate';
import { purgeOwnerLocalData } from '../db/ownerLocalPurge';
import { assertPurgeIdentitySafe } from '../db/ownerPurgeIdentityFence';

type Principal = { uid: string; fenceEpoch: number; healthConsentRevision: 1 };
type TrustedWithdrawalState = 'active' | 'withdrawn' | 'erasure-complete';
type WithdrawalProof = { kind: 'withdrawal-recorded'; deletionStatus: 'pending' | 'processing' };

export type KindeCandidateWithdrawalMarker = 'none' | 'staged' | 'pending' | 'withdrawn' | 'invalid';

/**
 * Owner-scoped local negative evidence. An unknown or unreadable value must
 * never become "no revocation" merely because the UI cannot parse it.
 * Only trusted status evidence may promote staged or pending to withdrawn.
 */
export function readKindeCandidateWithdrawalMarker(uid: string): KindeCandidateWithdrawalMarker {
    if (typeof uid !== 'string' || !/^k_[A-Za-z0-9_-]{43}$/.test(uid)) return 'invalid';
    try {
        const marker = readBrowserValueStrict(`logbook:v2:${userOwner(uid)}:health-consent-withdrawal`);
        if (marker === null) return 'none';
        if (marker === 'staged:1') return 'staged';
        if (marker === 'pending:1') return 'pending';
        if (marker === 'withdrawn') return 'withdrawn';
    } catch { /* An unreadable local marker still blocks the destructive action. */ }
    return 'invalid';
}


function validReceipt(value: unknown, expected: Principal): value is {
    status: 'withdrawn'; revision: 1; fenceEpoch: number; deletionStatus: 'pending' | 'processing';
} {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const response = value as Record<string, unknown>;
    return Object.keys(response).sort().join(',') === 'deletionStatus,fenceEpoch,revision,status'
        && response.status === 'withdrawn' && response.revision === 1
        && response.fenceEpoch === expected.fenceEpoch
        && (response.deletionStatus === 'pending' || response.deletionStatus === 'processing');
}

function originalConsentingPrincipal(expected: Readonly<Principal>): boolean {
    return expected?.healthConsentRevision === 1
        && typeof expected.uid === 'string' && /^k_[A-Za-z0-9_-]{43}$/.test(expected.uid)
        && Number.isSafeInteger(expected.fenceEpoch) && expected.fenceEpoch >= 1;
}

async function readWithdrawalIdentityRevision(
    expected: Principal, send: typeof fetch, current: () => boolean,
    browserCookies: () => string, allowTerminal = false,
): Promise<number> {
    const identity = await readKindeCandidateIdentity({
        send, stillCurrent: current, browserCookies,
    });
    if (!current() || identity.kind === 'signed-out'
        || identity.principal.uid !== expected.uid
        || identity.principal.fenceEpoch !== expected.fenceEpoch
        || (identity.principal.healthConsentRevision !== 1
            && !(allowTerminal && identity.principal.healthConsentRevision === 2))) {
        throw new KindeCandidateBoundaryError();
    }
    return identity.principal.healthConsentRevision;
}

/**
 * Rights and revocation remain available if email verification was lost AFTER
 * the original acceptance. The fitness reader intentionally rejects that
 * identity, so use a separate, strictly bounded session/consent observation.
 * This never authorizes sync, an ADK or an authenticated fitness owner.
 */
async function readWithdrawalState(
    expected: Principal, send: typeof fetch, current: () => boolean,
    browserCookies: () => string, csrf: string, allowTerminal = false,
): Promise<TrustedWithdrawalState> {
    const confirmIdentity = () => readWithdrawalIdentityRevision(
        expected, send, current, browserCookies, allowTerminal,
    );
    const identityRevision = await confirmIdentity();
    let response: Response;
    try {
        response = await send('/v1/consent/status', {
            method: 'POST', credentials: 'same-origin', mode: 'same-origin',
            cache: 'no-store', redirect: 'error',
            headers: { Accept: 'application/json', 'X-CSRF-Token': csrf },
            signal: AbortSignal.timeout(5000),
        });
    } catch { throw new KindeCandidateBoundaryError(); }
    if (!current() || response.status !== 200 || response.redirected
        || ['error', 'opaque', 'opaqueredirect'].includes(response.type)) {
        throw new KindeCandidateBoundaryError(response.status);
    }
    const data = await readKindeCandidateJson(response);
    if (!current() || !data || typeof data !== 'object' || Array.isArray(data)) {
        throw new KindeCandidateBoundaryError();
    }
    const state = data as Record<string, unknown>;
    const keys = Object.keys(state).sort().join(',');
    if (state.uid !== expected.uid
        || typeof state.revision !== 'number' || !Number.isSafeInteger(state.revision)
        || typeof state.fenceEpoch !== 'number' || !Number.isSafeInteger(state.fenceEpoch)) {
        throw new KindeCandidateBoundaryError();
    }
    let result: TrustedWithdrawalState;
    if (state.status === 'active') {
        if (identityRevision !== 1 || state.fenceEpoch !== expected.fenceEpoch
            || !parseKindeConsentProof(state)) {
            throw new KindeCandidateBoundaryError();
        }
        result = 'active';
    } else if (state.status === 'withdrawn') {
        // A completed erasure may have advanced the subject, but not the
        // Auth principal. The Worker has verified its immutable SQL proof.
        const original = state.revision === 1 && state.fenceEpoch === expected.fenceEpoch;
        const terminal = state.revision === 2 && state.fenceEpoch === expected.fenceEpoch + 1;
        if (keys !== 'fenceEpoch,revision,status,uid' || (!original && !terminal)
            || (original && identityRevision !== 1)
            || (terminal && (!allowTerminal || identityRevision !== 2))) {
            throw new KindeCandidateBoundaryError();
        }
        result = terminal ? 'erasure-complete' : 'withdrawn';
    } else {
        throw new KindeCandidateBoundaryError();
    }
    // Identity and SQL must describe the same consent generation on both sides
    // of the read; accepting a revision-2 consent status never grants fitness.
    if (await confirmIdentity() !== identityRevision || !current()) throw new KindeCandidateBoundaryError();
    return result;
}

/**
 * Candidate-only revocation. The caller must offer export before invoking it.
 * A staged marker fences fitness before any network preflight. It proves no
 * withdrawal POST has been attempted, unlike pending:1 (ambiguous after a
 * failed/unknown send). A pending intent can resume only through a distinct,
 * freshly confirmed action against the same owner and original revision.
 * Neither a lost reply nor a session change reopens fitness.
 * A verified receipt proves a queued erasure, never its completion or purge.
 */
export async function withdrawKindeCandidateHealthConsent({
    confirmsErasure, resumePending = false, expected, stillCurrent, send = fetch,
    browserCookies = () => document.cookie,
}: {
    confirmsErasure: boolean;
    resumePending?: boolean;
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<WithdrawalProof> {
    if (confirmsErasure !== true || !originalConsentingPrincipal(expected)) {
        throw new KindeCandidateBoundaryError();
    }
    const owner = userOwner(expected.uid);
    const marker = `logbook:v2:${owner}:health-consent-withdrawal`;
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => {
        try {
            return fence.stillCurrent()
                && (readBrowserValueStrict('logbook_is_guest') ?? 'false') === 'false';
        } catch { return false; }
    };
    const check = () => { if (!current()) throw new KindeCandidateBoundaryError(); };
    check();
    // Without an origin-scoped Web Lock, a same-origin tab can race a second
    // consent POST. Preserve the negative decision locally but do not send.
    if (typeof navigator === 'undefined' || typeof navigator.locks?.request !== 'function') {
        const previous = readBrowserValueStrict(marker);
        if (!resumePending) {
            if (previous !== null && previous !== 'staged:1') throw new KindeCandidateBoundaryError();
            if (previous === null) writeBrowserValue(marker, 'staged:1');
        }
        check();
        throw new KindeCandidateBoundaryError();
    }
    // A competing confirmation must fail immediately, not queue and become
    // an unintended first POST after the active preflight fails offline.
    // The acquired lock covers preflight/POST/readback across same-origin tabs.
    try {
        return await navigator.locks.request('thelogbook:health-withdrawal:' + owner,
            { mode: 'exclusive', ifAvailable: true }, async lock => {
        if (!lock) throw new KindeCandidateBoundaryError();
        // Persist the user's negative decision before any network dependency.
        const previous = readBrowserValueStrict(marker);
        if (resumePending) {
            if (previous !== 'pending:1') throw new KindeCandidateBoundaryError();
            // The first request may have blocked Recovery before the primary
            // job was inserted. Consent status can then fail closed, but the
            // withdrawal endpoint can reconcile the exact original revision.
            // A fresh explicit confirmation and the current identity (not a
            // cached consent or a mere network error) are required.
            await readWithdrawalIdentityRevision(expected, send, current, browserCookies);
        } else {
            if (previous !== null && previous !== 'staged:1') throw new KindeCandidateBoundaryError();
            if (previous === null) writeBrowserValue(marker, 'staged:1');
            check();
            if (readBrowserValueStrict(marker) !== 'staged:1') throw new KindeCandidateBoundaryError();
            const status = await readWithdrawalState(
                expected, send, current, browserCookies, fence.csrfToken,
            );
            check();
            if (status !== 'active' || readBrowserValueStrict(marker) !== 'staged:1') {
                throw new KindeCandidateBoundaryError();
            }
            // Transition to ambiguous BEFORE invoking fetch.
            writeBrowserValue(marker, 'pending:1');
        }
        check();
        if (readBrowserValueStrict(marker) !== 'pending:1') throw new KindeCandidateBoundaryError();

        let response: Response;
        try {
            response = await send('/v1/consent/withdraw', {
                method: 'POST', credentials: 'same-origin', mode: 'same-origin',
                cache: 'no-store', redirect: 'error',
                headers: {
                    Accept: 'application/json', 'Content-Type': 'application/json',
                    'X-CSRF-Token': fence.csrfToken,
                },
                body: JSON.stringify({
                    action: 'withdraw', expectedRevision: 1, confirmsErasure: true,
                }),
                signal: AbortSignal.timeout(5000),
            });
        } catch {
            // The job could be committed despite the transport error. Do not
            // fabricate a success, clear the marker or automatically replay.
            throw new KindeCandidateBoundaryError();
        }
        check();
        if (response.redirected || ['error', 'opaque', 'opaqueredirect'].includes(response.type)
            || response.status !== 200) {
            throw new KindeCandidateBoundaryError(response.status);
        }
        const receipt = await readKindeCandidateJson(response);
        check();
        if (!validReceipt(receipt, expected)) throw new KindeCandidateBoundaryError();

        const observed = await readWithdrawalState(
            expected, send, current, browserCookies, fence.csrfToken,
        );
        check();
        if (observed !== 'withdrawn' || readBrowserValueStrict(marker) !== 'pending:1') {
            throw new KindeCandidateBoundaryError();
        }
        writeBrowserValue(marker, 'withdrawn');
        check();
        if (readBrowserValueStrict(marker) !== 'withdrawn') throw new KindeCandidateBoundaryError();
        return { kind: 'withdrawal-recorded', deletionStatus: receipt.deletionStatus };
        });
    } catch (error) {
        // A rejected lock request may never run its callback. Do not lose the
        // confirmed local decision when it failed before staging or network.
        if (!resumePending && current() && readBrowserValueStrict(marker) === null) {
            writeBrowserValue(marker, 'staged:1');
        }
        throw error;
    }
}


/**
 * Read-only recovery for an offline staged decision or a lost withdrawal
 * response. Pending cannot prove whether the destructive POST committed;
 * neither marker is cleared by an ACTIVE SQL observation.
 * Only a revalidated SQL withdrawn state may advance the durable local fence.
 */
export async function reconcileKindeCandidateWithdrawal({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<{ kind: 'withdrawal-proven' } | { kind: 'still-unconfirmed' }> {
    if (!originalConsentingPrincipal(expected)) throw new KindeCandidateBoundaryError();
    const owner = userOwner(expected.uid);
    const marker = `logbook:v2:${owner}:health-consent-withdrawal`;
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => {
        try {
            return fence.stillCurrent()
                && (readBrowserValueStrict('logbook_is_guest') ?? 'false') === 'false';
        } catch { return false; }
    };
    const check = () => { if (!current()) throw new KindeCandidateBoundaryError(); };
    check();
    const before = readBrowserValueStrict(marker);
    if (before !== 'staged:1' && before !== 'pending:1' && before !== 'withdrawn') {
        throw new KindeCandidateBoundaryError();
    }

    // The server's status endpoint authenticates UID, session, consent epoch
    // and primary D1 evidence. Recovery never sends a second withdrawal POST.
    const status = await readWithdrawalState(
        expected, send, current, browserCookies, fence.csrfToken, true,
    );
    check();
    const after = readBrowserValueStrict(marker);
    if (after !== before && !((before === 'pending:1' || before === 'staged:1')
        && after === 'withdrawn')) {
        throw new KindeCandidateBoundaryError();
    }
    if (status === 'active') {
        // A request may still be in flight; preserving the local denial is
        // safer than turning a stale ACTIVE read into permission to sync.
        if (after !== 'pending:1' && after !== 'staged:1') throw new KindeCandidateBoundaryError();
        return { kind: 'still-unconfirmed' };
    }
    if (after === 'staged:1' || after === 'pending:1') {
        writeBrowserValue(marker, 'withdrawn');
        check();
        if (readBrowserValueStrict(marker) !== 'withdrawn') {
            throw new KindeCandidateBoundaryError();
        }
    }
    return { kind: 'withdrawal-proven' };
}

/** Verify terminal health erasure again under the archive lock before removing this device's data. */
export async function finalizeKindeCandidateHealthLocalErasure({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<void> {
    if (!originalConsentingPrincipal(expected)) throw new KindeCandidateBoundaryError();
    const owner = userOwner(expected.uid);
    const marker = `logbook:v2:${owner}:health-consent-withdrawal`;
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const checkIdentity = () => {
        if (!fence.stillCurrent() || isAccountDeletionPending(owner)
            || (readBrowserValueStrict('logbook_is_guest') ?? 'false') !== 'false') {
            throw new KindeCandidateBoundaryError();
        }
        assertPurgeIdentitySafe(owner, true);
    };
    const assertStillSafe = () => {
        checkIdentity();
        if (readBrowserValueStrict(marker) !== 'withdrawn') throw new KindeCandidateBoundaryError();
    };
    await purgeOwnerLocalData(owner, false, {
        preflight: async () => {
            checkIdentity();
            const before = readKindeCandidateWithdrawalMarker(expected.uid);
            if (before === 'invalid') throw new KindeCandidateBoundaryError();
            const status = await readWithdrawalState(
                expected, send, fence.stillCurrent, browserCookies, fence.csrfToken, true,
            );
            checkIdentity();
            const after = readKindeCandidateWithdrawalMarker(expected.uid);
            if (status !== 'erasure-complete' || (after !== before && after !== 'withdrawn')) {
                throw new KindeCandidateBoundaryError();
            }
            if (after !== 'withdrawn') writeBrowserValue(marker, 'withdrawn');
            assertStillSafe();
        },
        afterFence: async () => { assertStillSafe(); },
        assertStillSafe,
    }, 'health');
    assertStillSafe();
}
