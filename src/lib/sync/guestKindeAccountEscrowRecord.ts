import equal from 'fast-deep-equal';
import type { UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { findLossyNormalization } from './businessNormalizationIntegrity';
import { userOwner } from './owner';
import { parseGuestKindeHandoffRecord, type GuestKindeHandoffRecord } from './guestKindeHandoffRecord';

const MAX_BYTES = 16 * 1024 * 1024;
const UID = /^k_[A-Za-z0-9_-]{43}$/;
const HEX_128 = /^[0-9a-f]{32}$/;
const HEX_256 = /^[0-9a-f]{64}$/;
const KEYS = ['format', 'owner', 'uid', 'handoff', 'data', 'guestCiphertextDigest', 'writtenAt'].sort().join(',');

export type GuestKindeAccountEscrowRecord = {
    format: 2;
    owner: string;
    uid: string;
    handoff: GuestKindeHandoffRecord;
    data: UserData;
    guestCiphertextDigest: string;
    writtenAt: string;
};

/** The only extra owner-scoped IndexedDB record for the candidate handoff.
 * Every owner purge and vault provisioning preflight must inventory this key. */
export function guestKindeAccountEscrowStorageKey(owner: string): string {
    if (!/^user:k_[A-Za-z0-9_-]{43}$/.test(owner)) {
        throw new Error('Proprietario escrow Kinde non valido.');
    }
    return `logbook:v2:${owner}:guest-kinde-account-escrow`;
}

function invalid(): never {
    throw new Error('Escrow Kinde locale non valido: ciphertext originale preservato.');
}

/**
 * The escrow contains ONLY business observed under a guest vault, sealed
 * independently under the destination device DEK. It is not a trusted account
 * grant, sync operation, ACK, or permission to retire the guest.
 */
export function parseGuestKindeAccountEscrowRecord(
    raw: unknown, owner: string,
): GuestKindeAccountEscrowRecord {
    guestKindeAccountEscrowStorageKey(owner);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
    const r = raw as Record<string, unknown>;
    if (Object.keys(r).sort().join(',') !== KEYS || r.format !== 2
        || r.owner !== owner || typeof r.uid !== 'string'
        || !UID.test(r.uid) || userOwner(r.uid) !== owner
        || !r.handoff || typeof r.handoff !== 'object'
        || !r.data || typeof r.data !== 'object' || Array.isArray(r.data)
        || typeof r.guestCiphertextDigest !== 'string' || !HEX_256.test(r.guestCiphertextDigest)
        || typeof r.writtenAt !== 'string'
        || !Number.isFinite(Date.parse(r.writtenAt))
        || new Date(r.writtenAt).toISOString() !== r.writtenAt) invalid();
    const handoff = parseGuestKindeHandoffRecord(
        r.handoff, 'guest', (r.handoff as GuestKindeHandoffRecord).stagedRevision,
    );
    if (handoff.targetUid !== r.uid || !HEX_128.test(handoff.intentId)) invalid();
    let json: string;
    try { json = JSON.stringify(r); }
    catch { invalid(); }
    if (!json || new TextEncoder().encode(json).length > MAX_BYTES
        || !equal(JSON.parse(json), r)) invalid();
    let parsed: UserData;
    try { parsed = UserDataSchema.parse(r.data) as UserData; }
    catch { invalid(); }
    // Even an invalid guest consent value must not be "repaired" into a
    // missing field by Zod's .catch(undefined). Account legal consent comes
    // exclusively from the trusted owner/session boundary.
    if (Object.prototype.hasOwnProperty.call(r.data, 'legalConsent')
        || findLossyNormalization(r.data, parsed)
        || parsed.legalConsent !== undefined || parsed.activeWorkout
        || parsed.pendingConflicts?.nutritionPlanning) invalid();
    return { format: 2, owner, uid: r.uid, handoff, data: r.data as UserData,
        guestCiphertextDigest: r.guestCiphertextDigest as string, writtenAt: r.writtenAt };
}
