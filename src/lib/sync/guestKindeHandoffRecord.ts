const HEX_128 = /^[0-9a-f]{32}$/;
const HEX_256 = /^[0-9a-f]{64}$/;
const KINDLE_UID = /^k_[A-Za-z0-9_-]{43}$/;
const KEYS = [
    'capturedAt', 'consentRevision', 'fenceEpoch', 'format',
    'guestConsentMarker', 'guestGeneration', 'intentId',
    'sourceDigest', 'sourceRevision', 'stagedRevision', 'targetUid', 'vaultEpoch',
].sort().join(',');

export type GuestKindeHandoffRecord = {
    format: 1;
    intentId: string;
    guestGeneration: string;
    vaultEpoch: string;
    guestConsentMarker: string | null;
    sourceRevision: number;
    stagedRevision: number;
    sourceDigest: string;
    targetUid: string;
    fenceEpoch: number;
    consentRevision: number;
    capturedAt: string;
};

function invalid(): never {
    throw new Error('Preparazione Kinde guest non valida: archivio cifrato preservato.');
}

/**
 * This is an encrypted guest-vault observation, NOT a transferrable account
 * credential. Never interpret it as account consent, a D1 receipt or a purge
 * authorization. The source remains in the guest envelope until a future
 * independently verified, crash-resumable owner handoff exists.
 */
export function parseGuestKindeHandoffRecord(
    raw: unknown, owner: string, envelopeRevision: number,
): GuestKindeHandoffRecord {
    if (owner !== 'guest' || !raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
    const value = raw as Record<string, unknown>;
    if (Object.keys(value).sort().join(',') !== KEYS || value.format !== 1
        || typeof value.intentId !== 'string' || !HEX_128.test(value.intentId)
        || typeof value.guestGeneration !== 'string' || !HEX_128.test(value.guestGeneration)
        || typeof value.vaultEpoch !== 'string' || !HEX_128.test(value.vaultEpoch)
        || (value.guestConsentMarker !== null
            && (typeof value.guestConsentMarker !== 'string'
                || value.guestConsentMarker.length > 1024))
        || !Number.isSafeInteger(value.sourceRevision) || Number(value.sourceRevision) < 0
        || Number(value.sourceRevision) >= Number.MAX_SAFE_INTEGER
        || !Number.isSafeInteger(value.stagedRevision)
        || Number(value.stagedRevision) <= Number(value.sourceRevision)
        || Number(value.stagedRevision) !== Number(value.sourceRevision) + 1
        || Number(value.stagedRevision) > envelopeRevision
        || typeof value.sourceDigest !== 'string' || !HEX_256.test(value.sourceDigest)
        || typeof value.targetUid !== 'string' || !KINDLE_UID.test(value.targetUid)
        || !Number.isSafeInteger(value.fenceEpoch) || Number(value.fenceEpoch) < 1
        || !Number.isSafeInteger(value.consentRevision) || Number(value.consentRevision) !== 1
        || typeof value.capturedAt !== 'string'
        || !Number.isFinite(Date.parse(value.capturedAt))
        || new Date(value.capturedAt).toISOString() !== value.capturedAt) invalid();
    return value as GuestKindeHandoffRecord;
}
