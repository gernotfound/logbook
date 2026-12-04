import type { GuestKindeAccountImportRecord } from './guestKindeAccountImportRecord';
import type { GuestKindeD1Acknowledgement } from './guestKindeD1Acknowledgement';
import { userOwner } from './owner';

const HEX_256 = /^[0-9a-f]{64}$/;
const KEYS = [
    'format', 'uid', 'intentId', 'sourceDigest', 'guestGeneration',
    'guestCiphertextDigest', 'consentRevision', 'fenceEpoch', 'batchId',
    'd1Revision', 'lastSeq', 'documentCount', 'verifiedAt',
].sort().join(',');

export type GuestKindeAccountCompletion = Readonly<{
    format: 1;
    uid: string;
    intentId: string;
    sourceDigest: string;
    guestGeneration: string;
    guestCiphertextDigest: string;
    consentRevision: number;
    fenceEpoch: number;
    batchId: string;
    d1Revision: number;
    lastSeq: number;
    documentCount: number;
    verifiedAt: string;
}>;

function invalid(): never {
    throw new Error('Finalizzazione guest non autenticabile: copie cifrate conservate.');
}

/**
 * Historical owner-vault proof that a complete, ADK-authenticated D1 readback
 * matched this immutable import. Neither this record nor its timestamp is an
 * online consent grant or authority to purge the original guest ciphertext.
 */
export function parseGuestKindeAccountCompletion(
    raw: unknown, owner: string,
    imported: GuestKindeAccountImportRecord | undefined,
    ack: GuestKindeD1Acknowledgement | undefined,
): GuestKindeAccountCompletion {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)
        || !imported || !ack) invalid();
    const r = raw as Record<string, unknown>;
    if (Object.keys(r).sort().join(',') !== KEYS || r.format !== 1
        || r.uid !== imported.uid || userOwner(imported.uid) !== owner
        || r.intentId !== imported.intentId || r.sourceDigest !== imported.sourceDigest
        || r.guestGeneration !== imported.guestGeneration
        || typeof r.guestCiphertextDigest !== 'string'
        || !HEX_256.test(r.guestCiphertextDigest)
        || r.consentRevision !== imported.consentRevision
        || r.consentRevision !== ack.consentRevision
        || r.fenceEpoch !== ack.fenceEpoch || r.batchId !== ack.batchId
        || r.d1Revision !== ack.revision || r.lastSeq !== ack.lastSeq
        || !Number.isSafeInteger(r.documentCount) || Number(r.documentCount) < 1
        || typeof r.verifiedAt !== 'string' || !Number.isFinite(Date.parse(r.verifiedAt))
        || new Date(r.verifiedAt).toISOString() !== r.verifiedAt) invalid();
    return r as GuestKindeAccountCompletion;
}

export function completionForReadback({
    imported, ack, guestCiphertextDigest, documentCount,
}: {
    imported: GuestKindeAccountImportRecord;
    ack: GuestKindeD1Acknowledgement;
    guestCiphertextDigest: string;
    documentCount: number;
}): GuestKindeAccountCompletion {
    return parseGuestKindeAccountCompletion({
        format: 1, uid: imported.uid, intentId: imported.intentId,
        sourceDigest: imported.sourceDigest, guestGeneration: imported.guestGeneration,
        guestCiphertextDigest, consentRevision: imported.consentRevision,
        fenceEpoch: ack.fenceEpoch, batchId: ack.batchId,
        d1Revision: ack.revision, lastSeq: ack.lastSeq, documentCount,
        verifiedAt: new Date().toISOString(),
    }, userOwner(imported.uid), imported, ack);
}
