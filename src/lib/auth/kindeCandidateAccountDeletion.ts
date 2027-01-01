import {
    captureKindeCandidatePresenceFence, captureKindeCandidateSessionFence,
    KindeCandidateBoundaryError, readKindeCandidateJson,
} from './kindeCandidateClient';
import { readKindeCandidateIdentity } from './kindeCandidateIdentity';
import { readBrowserValueStrict, removeBrowserValue, writeBrowserJson } from '../sync/browserStorage';
import { userOwner } from '../sync/owner';

const KINDE_ISSUER = 'https://thelogbook.kinde.com';
const RECEIPT_REFERENCE = /^[a-f0-9]{16}$/;
const BINDING_HEADER = 'x-logbook-deletion-receipt-binding';
const BINDING = /^[a-f0-9]{64}$/;
const UID = /^k_[A-Za-z0-9_-]{43}$/;
const LOCAL_DELETION = 'logbook:kinde-account-deletion:v1';
const OAUTH_PROOF = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const DELETION_OAUTH_FIELDS = [
    'response_type', 'client_id', 'redirect_uri', 'scope', 'audience',
    'state', 'nonce', 'code_challenge', 'code_challenge_method', 'prompt', 'max_age',
] as const;

export type KindeDeletionReceipt =
    | { state: 'not-found' }
    | { state: 'recorded' | 'processing'; receipt: string }
    | { state: 'complete'; receipt: string; completedAtMs: number };

function objectFields(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new KindeCandidateBoundaryError();
    return value as Record<string, unknown>;
}

function sortedKeys(value: Record<string, unknown>): string {
    // Receipt payloads are compared by UTF-16 key order, not locale order.
    return Object.keys(value).sort((left, right) => left < right ? -1 : left > right ? 1 : 0).join(',');
}

export async function requestKindeCandidateAccountDeletion({
    stillCurrent, expectedCsrfToken, send = fetch, browserCookies = () => document.cookie,
}: {
    stillCurrent: () => boolean; expectedCsrfToken: string; send?: typeof fetch; browserCookies?: () => string;
}): Promise<{ authorizationUrl: string; receiptBinding: string }> {
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    if (fence.csrfToken !== expectedCsrfToken) throw new KindeCandidateBoundaryError();
    const signal = AbortSignal.timeout(5000);
    const response = await send('/api/auth/kinde/deletion/start', {
        method: 'POST', credentials: 'same-origin', mode: 'same-origin',
        cache: 'no-store', redirect: 'error', signal,
        headers: { Accept: 'application/json', 'X-CSRF-Token': fence.csrfToken },
    });
    if (response.status !== 200 || response.redirected) throw new KindeCandidateBoundaryError(response.status);
    const receiptBinding = response.headers.get(BINDING_HEADER);
    const fields = objectFields(await readKindeCandidateJson(response, signal));
    if (receiptBinding === null || !BINDING.test(receiptBinding) || !fence.stillCurrent() || signal.aborted || Object.keys(fields).length !== 1
        || typeof fields.authorizationUrl !== 'string' || fields.authorizationUrl.length > 4096) {
        throw new KindeCandidateBoundaryError();
    }

    let url: URL;
    try { url = new URL(fields.authorizationUrl); }
    catch { throw new KindeCandidateBoundaryError(); }
    const query = url.searchParams;
    // The trusted Worker issues exactly these fields after saving a one-use
    // deletion attempt. A link lacking state, nonce or PKCE is not that proof.
    if (url.origin !== KINDE_ISSUER || url.pathname !== '/oauth2/auth' || url.port
        || url.username || url.password || url.hash
        || [...query.keys()].length !== DELETION_OAUTH_FIELDS.length
        || DELETION_OAUTH_FIELDS.some(field => query.getAll(field).length !== 1)
        || query.get('response_type') !== 'code' || query.get('prompt') !== 'login'
        || query.get('max_age') !== '0' || query.get('code_challenge_method') !== 'S256'
        || query.get('redirect_uri') !== new URL('/api/auth/kinde/deletion/callback', window.location.origin).href
        || query.get('scope') !== 'openid email profile'
        || !OAUTH_PROOF.test(query.get('state') ?? '')
        || !OAUTH_PROOF.test(query.get('nonce') ?? '')
        || !OAUTH_PROOF.test(query.get('code_challenge') ?? '')
        || !query.get('client_id') || query.get('client_id')!.length < 8
        || query.get('client_id')!.length > 256 || /\s/.test(query.get('client_id')!)
        || !query.get('audience') || query.get('audience')!.length > 512
        || /\s/.test(query.get('audience')!)) {
        throw new KindeCandidateBoundaryError();
    }
    return { authorizationUrl: url.href, receiptBinding };
}

export async function readKindeCandidateDeletionReceipt(
    send: typeof fetch = fetch, receiptBinding?: string,
): Promise<KindeDeletionReceipt> {
    const signal = AbortSignal.timeout(5000);
    const response = await send('/api/auth/kinde/deletion/status', {
        method: 'GET', credentials: 'same-origin', mode: 'same-origin',
        cache: 'no-store', redirect: 'error', signal,
        headers: { Accept: 'application/json', ...(receiptBinding && { [BINDING_HEADER]: receiptBinding }) },
    });
    if (response.redirected || (response.status !== 200 && response.status !== 404)) {
        throw new KindeCandidateBoundaryError(response.status);
    }
    const fields = objectFields(await readKindeCandidateJson(response, signal));
    const keys = sortedKeys(fields);
    if (response.status === 404 && keys === 'error' && fields.error === 'deletion-receipt-not-found') {
        return { state: 'not-found' };
    }
    if (response.status !== 200 || typeof fields.receipt !== 'string' || !RECEIPT_REFERENCE.test(fields.receipt)) {
        throw new KindeCandidateBoundaryError();
    }
    if (keys === 'receipt,state' && (fields.state === 'recorded' || fields.state === 'processing')) {
        return { state: fields.state, receipt: fields.receipt };
    }
    if (keys === 'completedAtMs,receipt,state' && fields.state === 'complete'
        && typeof fields.completedAtMs === 'number' && Number.isSafeInteger(fields.completedAtMs) && fields.completedAtMs > 0) {
        if (receiptBinding !== undefined && (response.headers.get(BINDING_HEADER) !== receiptBinding
            || fields.receipt !== receiptBinding.slice(0, 16))) throw new KindeCandidateBoundaryError();
        return { state: 'complete', receipt: fields.receipt, completedAtMs: fields.completedAtMs };
    }
    throw new KindeCandidateBoundaryError();
}

type RememberedDeletion = { uid: string; receiptBinding: string };

function rememberedDeletions(raw: string): RememberedDeletion[] {
    const parsed: unknown = JSON.parse(raw);
    const marker = objectFields(parsed);
    const entries = Array.isArray(marker.receipts) ? marker.receipts
        : sortedKeys(marker) === 'receiptBinding,uid' ? [marker] : null;
    if (entries === null || (Array.isArray(marker.receipts) && Object.keys(marker).join(',') !== 'receipts')
        || entries.length < 1 || entries.length > 16) throw new KindeCandidateBoundaryError();
    const receipts = entries.map(entry => {
        const item = objectFields(entry);
        if (sortedKeys(item) !== 'receiptBinding,uid'
            || typeof item.uid !== 'string' || !UID.test(item.uid)
            || typeof item.receiptBinding !== 'string' || !BINDING.test(item.receiptBinding)) {
            throw new KindeCandidateBoundaryError();
        }
        return { uid: item.uid, receiptBinding: item.receiptBinding };
    });
    if (new Set(receipts.map(item => item.receiptBinding)).size !== receipts.length) {
        throw new KindeCandidateBoundaryError();
    }
    return receipts;
}

function writeRememberedDeletions(receipts: RememberedDeletion[]): void {
    if (receipts.length === 0) {
        removeBrowserValue(LOCAL_DELETION);
        return;
    }
    const marker = { receipts };
    writeBrowserJson(LOCAL_DELETION, marker);
    if (readBrowserValueStrict(LOCAL_DELETION) !== JSON.stringify(marker)) throw new KindeCandidateBoundaryError();
}

export async function rememberKindeCandidateDeletion(
    uid: string, receiptBinding: string, stillCurrent: () => boolean,
): Promise<void> {
    if (!UID.test(uid) || !BINDING.test(receiptBinding) || !navigator.locks?.request) {
        throw new KindeCandidateBoundaryError();
    }
    await navigator.locks.request(LOCAL_DELETION, () => {
        if (!stillCurrent()) throw new KindeCandidateBoundaryError();
        const raw = readBrowserValueStrict(LOCAL_DELETION);
        const previous = raw === null ? [] : rememberedDeletions(raw);
        const receipts = previous.some(item => item.receiptBinding === receiptBinding)
            ? previous : [...previous, { uid, receiptBinding }];
        if (receipts.length > 16) throw new KindeCandidateBoundaryError();
        writeRememberedDeletions(receipts);
    });
}

/** A deletion was requested from this browser and is not yet known as complete. */
export function hasRememberedKindeDeletion(): boolean {
    try { return readBrowserValueStrict(LOCAL_DELETION) !== null; }
    catch { return false; }
}

/** Only an exact terminal receipt from the original authenticated attempt
 * permits the signed-out app to finish removing the owner archive. */
export async function recoverKindeCandidateDeletion({
    stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    stillCurrent: () => boolean; send?: typeof fetch; browserCookies?: () => string;
}): Promise<{ receipt: KindeDeletionReceipt; localPurgePerformed: boolean }> {
    const raw = readBrowserValueStrict(LOCAL_DELETION);
    if (raw === null) return { receipt: await readKindeCandidateDeletionReceipt(send), localPurgePerformed: false };
    const remembered = rememberedDeletions(raw);
    if (!navigator.locks?.request) throw new KindeCandidateBoundaryError();
    const fence = captureKindeCandidatePresenceFence({ stillCurrent, browserCookies });
    const current = () => fence.stillCurrent() && readBrowserValueStrict(LOCAL_DELETION) === raw;
    // Logout and deletion leave the previous CSRF cookie in the browser.
    // A live session is refused by the signed-out identity read below.

    // Serialize the marker across tabs independently of the archive lock.
    // Keep it through failure so a partially fenced purge can be retried.
    return navigator.locks.request(LOCAL_DELETION, async () => {
        if (!current()) throw new KindeCandidateBoundaryError();
        const remaining: RememberedDeletion[] = [];
        let receipt: KindeDeletionReceipt = { state: 'not-found' };
        let localPurgePerformed = false;
        let identityChecked = false;
        for (const item of remembered) {
            const status = await readKindeCandidateDeletionReceipt(send, item.receiptBinding);
            if (!current()) throw new KindeCandidateBoundaryError();
            receipt = status;
            if (status.state !== 'complete') {
                remaining.push(item);
                continue;
            }
            if (!identityChecked) {
                const identity = await readKindeCandidateIdentity({ stillCurrent: current, send, browserCookies });
                if (identity.kind !== 'signed-out' || !current()) throw new KindeCandidateBoundaryError();
                identityChecked = true;
            }
            const { purgeCompletedAccountLocalData } = await import('../db/completedAccountLocalPurge');
            await purgeCompletedAccountLocalData(userOwner(item.uid), current);
            if (!current()) throw new KindeCandidateBoundaryError();
            localPurgePerformed = true;
        }
        if (!current()) throw new KindeCandidateBoundaryError();
        if (remaining.length !== remembered.length) writeRememberedDeletions(remaining);
        if (remaining.length > 0 && receipt.state === 'complete') {
            receipt = await readKindeCandidateDeletionReceipt(send, remaining[remaining.length - 1].receiptBinding);
        }
        return { receipt, localPurgePerformed };
    });
}
