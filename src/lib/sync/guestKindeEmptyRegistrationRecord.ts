import type { GuestKindeAccountEscrowRecord } from './guestKindeAccountEscrowRecord';
import { userOwner } from './owner';

const HEX_128 = /^[0-9a-f]{32}$/;
const HEX_256 = /^[0-9a-f]{64}$/;
const UID = /^k_[A-Za-z0-9_-]{43}$/;
const KEYS = [
    'format', 'uid', 'intentId', 'sourceDigest', 'guestGeneration',
    'guestCiphertextDigest', 'consentRevision', 'fenceEpoch', 'verifiedAt',
].sort().join(',');

export type GuestKindeEmptyRegistrationRecord = Readonly<{
    format: 1;
    uid: string;
    intentId: string;
    sourceDigest: string;
    guestGeneration: string;
    guestCiphertextDigest: string;
    consentRevision: number;
    fenceEpoch: number;
    verifiedAt: string;
}>;

function invalid(): never {
    throw new Error('Registrazione Kinde senza importazione non verificabile: copie cifrate preservate.');
}

/**
 * This is ONLY a historical assertion that the explicitly registered guest
 * had no user-created business to transfer. It is not a D1 receipt, a consent
 * grant or a guest purge authorization; no synthetic journal/ACK is permitted.
 */
export function parseGuestKindeEmptyRegistrationRecord(
    raw: unknown, owner: string,
): GuestKindeEmptyRegistrationRecord {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
    const r = raw as Record<string, unknown>;
    if (Object.keys(r).sort().join(',') !== KEYS || r.format !== 1
        || typeof r.uid !== 'string' || !UID.test(r.uid) || userOwner(r.uid) !== owner
        || typeof r.intentId !== 'string' || !HEX_128.test(r.intentId)
        || typeof r.sourceDigest !== 'string' || !HEX_256.test(r.sourceDigest)
        || typeof r.guestGeneration !== 'string' || !HEX_128.test(r.guestGeneration)
        || typeof r.guestCiphertextDigest !== 'string' || !HEX_256.test(r.guestCiphertextDigest)
        || r.consentRevision !== 1
        || !Number.isSafeInteger(r.fenceEpoch) || Number(r.fenceEpoch) < 1
        || typeof r.verifiedAt !== 'string' || !Number.isFinite(Date.parse(r.verifiedAt))
        || new Date(r.verifiedAt).toISOString() !== r.verifiedAt) invalid();
    return r as GuestKindeEmptyRegistrationRecord;
}

export function emptyRegistrationForEscrow(
    escrow: GuestKindeAccountEscrowRecord,
): GuestKindeEmptyRegistrationRecord {
    return parseGuestKindeEmptyRegistrationRecord({
        format: 1,
        uid: escrow.uid,
        intentId: escrow.handoff.intentId,
        sourceDigest: escrow.handoff.sourceDigest,
        guestGeneration: escrow.handoff.guestGeneration,
        guestCiphertextDigest: escrow.guestCiphertextDigest,
        consentRevision: escrow.handoff.consentRevision,
        fenceEpoch: escrow.handoff.fenceEpoch,
        verifiedAt: new Date().toISOString(),
    }, escrow.owner);
}

export function sameEmptyRegistrationSource(
    marker: GuestKindeEmptyRegistrationRecord,
    escrow: GuestKindeAccountEscrowRecord,
): boolean {
    return marker.uid === escrow.uid
        && marker.intentId === escrow.handoff.intentId
        && marker.sourceDigest === escrow.handoff.sourceDigest
        && marker.guestGeneration === escrow.handoff.guestGeneration
        && marker.guestCiphertextDigest === escrow.guestCiphertextDigest
        && marker.consentRevision === escrow.handoff.consentRevision
        && marker.fenceEpoch === escrow.handoff.fenceEpoch;
}
