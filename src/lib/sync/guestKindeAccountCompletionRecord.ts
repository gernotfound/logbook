import type { GuestKindeAccountImportRecord } from './guestKindeAccountImportRecord';
import type { GuestKindeD1Acknowledgement } from './guestKindeD1Acknowledgement';
import { userOwner } from './owner';

const HEX_256 = /^[0-9a-f]{64}$/;
const KEYS = [
    'format', 'uid', 'intentId', 'sourceDigest', 'guestGeneration',
    'guestCiphertextDigest', 'consentRevision', 'fenceEpoch', 'batchId',
    'd1Revision', 'lastSeq', 'documentCount', 'verifiedAt',
].sort().join(',');

export type GuestKindeReconciledCompletion = Readonly<{
    batchId: string;
    d1Revision: number;
    readbackRevision?: number;
    lastSeq: number;
    guestCiphertextDigest: string;
}>;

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
    reconciliation?: GuestKindeReconciledCompletion;
    equivalentGuestCiphertextDigest?: string;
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
    if (Object.keys(r).filter(key => key !== 'reconciliation' && key !== 'equivalentGuestCiphertextDigest').sort().join(',') !== KEYS || r.format !== 1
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
    if (Object.hasOwn(r, 'equivalentGuestCiphertextDigest') && (Object.hasOwn(r, 'reconciliation')
        || typeof r.equivalentGuestCiphertextDigest !== 'string'
        || !HEX_256.test(r.equivalentGuestCiphertextDigest)
        || r.equivalentGuestCiphertextDigest === r.guestCiphertextDigest)) invalid();
    if (Object.hasOwn(r, 'reconciliation')) {
        const candidate = r.reconciliation;
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) invalid();
        const c = candidate as Record<string, unknown>;
        if (Object.keys(c).filter(key => key !== 'readbackRevision').sort().join(',')
            !== 'batchId,d1Revision,guestCiphertextDigest,lastSeq'
            || typeof c.batchId !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(c.batchId)
            || c.batchId === ack.batchId || !Number.isSafeInteger(c.d1Revision)
            || Number(c.d1Revision) <= ack.revision
            || (Object.hasOwn(c, 'readbackRevision') && (!Number.isSafeInteger(c.readbackRevision)
                || Number(c.readbackRevision) <= Number(c.d1Revision)))
            || !Number.isSafeInteger(c.lastSeq)
            || c.lastSeq !== ack.lastSeq + 1 || typeof c.guestCiphertextDigest !== 'string'
            || !HEX_256.test(c.guestCiphertextDigest) || c.guestCiphertextDigest === r.guestCiphertextDigest) invalid();
    }
    return r as GuestKindeAccountCompletion;
}

export function completionForReadback({
    imported, ack, guestCiphertextDigest, documentCount, reconciliation, equivalentGuestCiphertextDigest,
}: {
    imported: GuestKindeAccountImportRecord;
    ack: GuestKindeD1Acknowledgement;
    guestCiphertextDigest: string;
    documentCount: number;
    reconciliation?: GuestKindeReconciledCompletion;
    equivalentGuestCiphertextDigest?: string;
}): GuestKindeAccountCompletion {
    return parseGuestKindeAccountCompletion({
        format: 1, uid: imported.uid, intentId: imported.intentId,
        sourceDigest: imported.sourceDigest, guestGeneration: imported.guestGeneration,
        guestCiphertextDigest, consentRevision: imported.consentRevision,
        fenceEpoch: ack.fenceEpoch, batchId: ack.batchId,
        d1Revision: ack.revision, lastSeq: ack.lastSeq, documentCount,
        verifiedAt: new Date().toISOString(),
        ...(reconciliation ? { reconciliation } : {}),
        ...(equivalentGuestCiphertextDigest ? { equivalentGuestCiphertextDigest } : {}),
    }, userOwner(imported.uid), imported, ack);
}
