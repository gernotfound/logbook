import { LEGAL_VERSIONS } from '../legalVersions';
import { isTerminalConsentRevision } from './kindeConsentRevision';
import {
    acceptsCurrentLegalVersions, captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    parseKindeConsentProof, readKindeCandidateAccess, readKindeCandidateJson,
    type KindeCandidateAccess,
} from './kindeCandidateClient';

type InitialDecision = {
    acceptedHealthData: boolean;
    acceptedTerms: boolean;
    confirmsOver18: boolean;
};
type Owner = { uid: string; fenceEpoch: number; healthConsentRevision: number };
type Confirmed = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>;

function approved(value: InitialDecision): boolean {
    return !!value && typeof value === 'object' && !Array.isArray(value)
        && Object.keys(value).sort().join(',') === 'acceptedHealthData,acceptedTerms,confirmsOver18'
        && value.acceptedHealthData === true && value.acceptedTerms === true
        && value.confirmsOver18 === true;
}

function confirmation(value: unknown, { uid, fenceEpoch: epoch, healthConsentRevision: revision }: Owner): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const data = value as Record<string, unknown>;
    const consent = parseKindeConsentProof(data);
    return consent !== null && data.revision === revision && data.uid === uid && data.fenceEpoch === epoch
        && acceptsCurrentLegalVersions(consent.accepted);
}

/** One POST of an explicit acceptance, then a fresh trusted readback. */
async function submitAcceptance(route: '/v1/consent/initial' | '/v1/consent/renew', action: 'accept-initial' | 'accept-legal-update',
    expectedRevision: number, confirmed: Owner,
    { fence, send, browserCookies }: { fence: ReturnType<typeof captureKindeCandidateSessionFence>;
        send: typeof fetch; browserCookies: () => string }): Promise<Confirmed> {
    let response: Response | undefined;
    try {
        response = await send(route, {
            method: 'POST', credentials: 'same-origin', mode: 'same-origin',
            cache: 'no-store', redirect: 'error',
            headers: {
                'Content-Type': 'application/json', Accept: 'application/json',
                'X-CSRF-Token': fence.csrfToken,
            },
            body: JSON.stringify({
                action, expectedRevision,
                acceptance: {
                    acceptedHealthData: true, acceptedTerms: true, confirmsOver18: true,
                    privacyVersion: LEGAL_VERSIONS.privacy, termsVersion: LEGAL_VERSIONS.terms,
                },
            }),
            signal: AbortSignal.timeout(5000),
        });
    } catch {
        // The SQL insert may have committed before the HTTP response failed.
        // Never replay the POST; use only a fresh trusted consent readback.
    }
    if (!fence.stillCurrent()) throw new KindeCandidateBoundaryError();
    if (response) {
        if (response.redirected || ['opaque', 'opaqueredirect', 'error'].includes(response.type)
            || ![200, 409, 500, 502, 503, 504].includes(response.status)) {
            throw new KindeCandidateBoundaryError(response.status);
        }
        if (response.status === 200 && !confirmation(await readKindeCandidateJson(response), confirmed)) {
            throw new KindeCandidateBoundaryError();
        }
    }

    const after = await readKindeCandidateAccess({ send, stillCurrent: fence.stillCurrent, browserCookies });
    if (after.kind !== 'consent-confirmed' || after.principal.uid !== confirmed.uid
        || after.principal.fenceEpoch !== confirmed.fenceEpoch
        || after.principal.healthConsentRevision !== confirmed.healthConsentRevision
        || !fence.stillCurrent()) throw new KindeCandidateBoundaryError();
    return after;
}

/**
 * First-consent candidate only. The UI must capture three separate explicit
 * decisions and bind them to the principal that was shown the form. Neither
 * a session cookie nor an existing guest approval is consent.
 *
 * The server's active/UID/epoch/legal readback is authoritative. A 200, 409,
 * 503 or lost response alone is never an acceptance ACK, and a failed initial
 * POST is never automatically replayed with fabricated consent.
 */
export async function acceptKindeCandidateInitialConsent({
    decision, expectedOwner, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    decision: InitialDecision;
    expectedOwner: { uid: string; fenceEpoch: number };
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<Confirmed> {
    if (!approved(decision)) throw new KindeCandidateBoundaryError();
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const initial = await readKindeCandidateAccess({ send, stillCurrent: fence.stillCurrent, browserCookies });
    if (initial.kind !== 'consent-required' || initial.principal.healthConsentRevision !== 0
        || initial.principal.uid !== expectedOwner?.uid
        || initial.principal.fenceEpoch !== expectedOwner.fenceEpoch
        || !fence.stillCurrent()) throw new KindeCandidateBoundaryError();

    const { uid, fenceEpoch } = initial.principal;
    return submitAcceptance('/v1/consent/initial', 'accept-initial', 0,
        { uid, fenceEpoch, healthConsentRevision: 1 }, { fence, send, browserCookies });
}

/**
 * New legal texts under a consent that is still active: the archive, the keys
 * and the session stay the same. As above, only the readback confirms it.
 */
export async function acceptKindeCandidateLegalUpdate({
    decision, expectedOwner, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    decision: InitialDecision;
    expectedOwner: Owner;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<Confirmed> {
    if (!approved(decision)) throw new KindeCandidateBoundaryError();
    const { uid, fenceEpoch, healthConsentRevision } = expectedOwner;
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const before = await readKindeCandidateAccess({ send, stillCurrent: fence.stillCurrent, browserCookies });
    if (!('principal' in before) || before.principal.uid !== uid || before.principal.fenceEpoch !== fenceEpoch
        || before.principal.healthConsentRevision !== healthConsentRevision
        || !fence.stillCurrent()) throw new KindeCandidateBoundaryError();
    // Another tab or device may have accepted the same texts in the meantime.
    if (before.kind === 'consent-confirmed') return before;
    if (before.kind !== 'legal-update-required') throw new KindeCandidateBoundaryError();
    return submitAcceptance('/v1/consent/renew', 'accept-legal-update', healthConsentRevision,
        { uid, fenceEpoch, healthConsentRevision }, { fence, send, browserCookies });
}

/** A renewal is not an active grant. Its commit invalidates the session;
 * on an ambiguous reply the caller must refresh identity, never replay.
 */
export async function acceptKindeCandidateRenewedConsent({
    decision, expectedOwner, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    decision: InitialDecision;
    expectedOwner: { uid: string; fenceEpoch: number; healthConsentRevision: number };
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<void> {
    const revision = expectedOwner.healthConsentRevision;
    if (!approved(decision) || !isTerminalConsentRevision(revision)) throw new KindeCandidateBoundaryError();
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const initial = await readKindeCandidateAccess({ send, stillCurrent: fence.stillCurrent, browserCookies });
    if (initial.kind !== 'consent-suspended' || initial.status !== 'withdrawn'
        || initial.principal.uid !== expectedOwner.uid
        || initial.principal.fenceEpoch !== expectedOwner.fenceEpoch
        || initial.principal.healthConsentRevision !== revision || !fence.stillCurrent()) {
        throw new KindeCandidateBoundaryError();
    }
    const response = await send('/v1/consent/reaccept', {
        method: 'POST', credentials: 'same-origin', mode: 'same-origin',
        cache: 'no-store', redirect: 'error',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': fence.csrfToken },
        body: JSON.stringify({ action: 'accept-new', expectedRevision: revision,
            acceptance: { ...decision, privacyVersion: LEGAL_VERSIONS.privacy, termsVersion: LEGAL_VERSIONS.terms } }),
        signal: AbortSignal.timeout(5000),
    });
    if (!fence.stillCurrent() || response.status !== 200 || response.redirected
        || ['opaque', 'opaqueredirect', 'error'].includes(response.type)) throw new KindeCandidateBoundaryError(response.status);
    const result = await readKindeCandidateJson(response);
    if (!fence.stillCurrent() || !result || typeof result !== 'object'
        || Object.keys(result).join(',') !== 'kind'
        || (result as Record<string, unknown>).kind !== 'reauthentication-required') {
        throw new KindeCandidateBoundaryError();
    }
}
