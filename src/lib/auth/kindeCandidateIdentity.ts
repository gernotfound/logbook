import {
    captureKindeCandidatePresenceFence, KindeCandidateBoundaryError,
    kindeSessionResponseClaimed, readKindeCandidateJson,
} from './kindeCandidateClient';

const UID = /^k_[A-Za-z0-9_-]{43}$/;

type Identity = {
    uid: string;
    fenceEpoch: number;
    healthConsentRevision: number;
    emailVerified: boolean;
};

export type KindeCandidateIdentity =
    | { kind: 'signed-out'; superseded?: string }
    | { kind: 'email-unverified'; principal: Identity }
    | { kind: 'email-verified'; principal: Identity };

function strictIdentity(value: unknown): Identity {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new KindeCandidateBoundaryError();
    }
    const input = value as Record<string, unknown>;
    const keys = Object.keys(input).sort();
    if (keys.join(',') !== 'authenticated,emailVerified,fenceEpoch,healthConsentRevision,uid'
        || input.authenticated !== true || typeof input.uid !== 'string'
        || !UID.test(input.uid) || typeof input.emailVerified !== 'boolean'
        || typeof input.fenceEpoch !== 'number' || !Number.isSafeInteger(input.fenceEpoch)
        || input.fenceEpoch < 1
        || typeof input.healthConsentRevision !== 'number'
        || !Number.isSafeInteger(input.healthConsentRevision)
        || input.healthConsentRevision < 0) {
        throw new KindeCandidateBoundaryError();
    }
    return {
        uid: input.uid, fenceEpoch: input.fenceEpoch,
        healthConsentRevision: input.healthConsentRevision,
        emailVerified: input.emailVerified,
    };
}

async function readStatus(send: typeof fetch, stillCurrent: () => boolean, csrf: string | null): Promise<{
    value: Identity | string | null; claimed: boolean;
}> {
    if (!stillCurrent()) throw new KindeCandidateBoundaryError();
    let response: Response;
    try {
        response = await send('/api/auth/session', {
            method: 'POST', credentials: 'same-origin', mode: 'same-origin',
            cache: 'no-store', redirect: 'error',
            headers: { Accept: 'application/json', ...(csrf && { 'x-csrf-token': csrf }) },
            signal: AbortSignal.timeout(5000),
        });
    } catch { throw new KindeCandidateBoundaryError(); }
    const claimed = kindeSessionResponseClaimed(response.headers);
    if ((!claimed && !stillCurrent()) || response.redirected
        || ['opaque', 'opaqueredirect', 'error'].includes(response.type)) {
        throw new KindeCandidateBoundaryError();
    }
    // Upstream rate-limit/unavailable errors are not identity data. Preserve
    // their status even when an edge serves an empty or non-JSON error body.
    if (response.status !== 200 && response.status !== 401) {
        throw new KindeCandidateBoundaryError(response.status);
    }
    const data = await readKindeCandidateJson(response);
    if (!claimed && !stillCurrent()) throw new KindeCandidateBoundaryError();
    if (response.status === 401) {
        if (!data || typeof data !== 'object' || Array.isArray(data)
            || Object.keys(data).join(',') !== 'error'
            || (data as Record<string, unknown>).error !== 'unauthorized') {
            throw new KindeCandidateBoundaryError();
        }
        const proof = response.headers.get('x-logbook-session-superseded');
        return { value: csrf && proof && /^[a-f0-9]{64}$/.test(proof) ? proof : null, claimed };
    }
    return { value: strictIdentity(data), claimed };
}

/**
 * Identity observer. An unverified Kinde email can still own
 * rights-only routes, but may never grant fitness, cloud ADK or a local vault.
 * The browser-bound CSRF cookie is pinned before the first HTTP read.
 * Consent is always checked separately after identity verification.
 */
export async function readKindeCandidateIdentity({
    send = fetch, stillCurrent, browserCookies = () => document.cookie,
}: {
    send?: typeof fetch;
    stillCurrent: () => boolean;
    browserCookies?: () => string;
}): Promise<KindeCandidateIdentity> {
    let fence = captureKindeCandidatePresenceFence({ stillCurrent, browserCookies });
    const first = await readStatus(send, fence.stillCurrent, fence.csrfToken);
    // The OAuth callback plants a claim cookie; the first session read mints
    // the CSRF partner and may replace a leftover cookie from logout.
    if (first.claimed) {
        if (!stillCurrent()) throw new KindeCandidateBoundaryError();
        fence = captureKindeCandidatePresenceFence({ stillCurrent, browserCookies });
    } else if (!fence.stillCurrent()) {
        throw new KindeCandidateBoundaryError();
    }
    if (typeof first.value === 'string') return { kind: 'signed-out', superseded: first.value };
    if (first.value === null) return { kind: 'signed-out' };
    if (fence.csrfToken === null) {
        fence = captureKindeCandidatePresenceFence({ stillCurrent, browserCookies });
    }
    if (fence.csrfToken === null) throw new KindeCandidateBoundaryError();
    const last = await readStatus(send, fence.stillCurrent, fence.csrfToken);
    if (!fence.stillCurrent()) throw new KindeCandidateBoundaryError();
    // The pinned credential may have been revoked between the two reads.
    // A strict identity 401 is authoritative; a changed cookie is not.
    if (typeof last.value === 'string') return { kind: 'signed-out', superseded: last.value };
    if (last.value === null) return { kind: 'signed-out' };
    if (last.value.uid !== first.value.uid
        || last.value.fenceEpoch !== first.value.fenceEpoch
        || last.value.healthConsentRevision !== first.value.healthConsentRevision
        || last.value.emailVerified !== first.value.emailVerified || !fence.stillCurrent()) {
        throw new KindeCandidateBoundaryError();
    }
    return { kind: last.value.emailVerified ? 'email-verified' : 'email-unverified', principal: last.value };
}
