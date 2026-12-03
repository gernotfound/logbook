import type { GuestKindeAccountEscrowRecord } from './guestKindeAccountEscrowRecord';
import { userOwner } from './owner';

const HEX_128 = /^[0-9a-f]{32}$/;
const HEX_256 = /^[0-9a-f]{64}$/;
const UID = /^k_[A-Za-z0-9_-]{43}$/;
const KEYS = ['format', 'uid', 'intentId', 'sourceDigest', 'guestGeneration',
    'consentRevision', 'importedAt'].sort().join(',');

export type GuestKindeAccountImportRecord = {
    format: 1;
    uid: string;
    intentId: string;
    sourceDigest: string;
    guestGeneration: string;
    consentRevision: number;
    importedAt: string;
};

function invalid(): never {
    throw new Error('Testimone import Kinde non valido: journal cifrato conservato.');
}

/**
 * Account-vault witness of a LOCAL business+journal commit, not a D1 ACK.
 * Its source must match an already authenticated account-key escrow. Never
 * use this marker on its own to retire the original guest archive.
 */
export function parseGuestKindeAccountImportRecord(
    raw: unknown, owner: string,
): GuestKindeAccountImportRecord {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
    const r = raw as Record<string, unknown>;
    if (Object.keys(r).sort().join(',') !== KEYS || r.format !== 1
        || typeof r.uid !== 'string' || !UID.test(r.uid) || userOwner(r.uid) !== owner
        || typeof r.intentId !== 'string' || !HEX_128.test(r.intentId)
        || typeof r.sourceDigest !== 'string' || !HEX_256.test(r.sourceDigest)
        || typeof r.guestGeneration !== 'string' || !HEX_128.test(r.guestGeneration)
        || !Number.isSafeInteger(r.consentRevision) || Number(r.consentRevision) < 1
        || typeof r.importedAt !== 'string' || !Number.isFinite(Date.parse(r.importedAt))
        || new Date(r.importedAt).toISOString() !== r.importedAt) invalid();
    return r as GuestKindeAccountImportRecord;
}

export function importRecordForEscrow(
    escrow: GuestKindeAccountEscrowRecord,
): GuestKindeAccountImportRecord {
    return {
        format: 1, uid: escrow.uid, intentId: escrow.handoff.intentId,
        sourceDigest: escrow.handoff.sourceDigest,
        guestGeneration: escrow.handoff.guestGeneration,
        consentRevision: escrow.handoff.consentRevision,
        importedAt: new Date().toISOString(),
    };
}

/** Retries ignore wall-clock time but NEVER an owner, intent or source change. */
export function sameGuestKindeImport(
    left: GuestKindeAccountImportRecord, right: GuestKindeAccountImportRecord,
): boolean {
    return left.uid === right.uid && left.intentId === right.intentId
        && left.sourceDigest === right.sourceDigest
        && left.guestGeneration === right.guestGeneration
        && left.consentRevision === right.consentRevision;
}
