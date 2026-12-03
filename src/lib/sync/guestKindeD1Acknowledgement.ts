import type { CloudReplicaBatch, CloudReplicaReceipt } from './cloudReplicaTransport';
import type { GuestKindeAccountImportRecord } from './guestKindeAccountImportRecord';
import { userOwner } from './owner';

const UID = /^k_[A-Za-z0-9_-]{43}$/;
const HEX_128 = /^[0-9a-f]{32}$/;
const HEX_256 = /^[0-9a-f]{64}$/;
const BATCH = /^[A-Za-z0-9_-]{16,128}$/;
const SLOT = /^s(?:0[0-9]|1[0-5])$/;
const FIELDS = ['format', 'uid', 'intentId', 'sourceDigest', 'batchId',
    'fenceEpoch', 'consentRevision', 'replica', 'revision', 'lastSeq', 'acknowledgedAt']
    .sort().join(',');

export type GuestKindeD1Acknowledgement = {
    format: 1;
    uid: string;
    intentId: string;
    sourceDigest: string;
    batchId: string;
    replica: CloudReplicaBatch['replica'];
    fenceEpoch: number;
    consentRevision: number;
    revision: number;
    lastSeq: number;
    acknowledgedAt: string;
};

function invalid(): never {
    throw new Error('ACK D1 guest non valido: testimonianza e dati preservati.');
}

/** Owner-vault witness of the latest contiguous D1 prefix, replaced only
 * atomically by a strictly newer exact receipt and local journal ACK.
 * It is not consent, a cutover lease, or permission to purge guest. */
export function parseGuestKindeD1Acknowledgement(
    raw: unknown, owner: string, imported: GuestKindeAccountImportRecord | undefined,
): GuestKindeD1Acknowledgement {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !imported) invalid();
    const r = raw as Record<string, unknown>;
    const replica = r.replica && typeof r.replica === 'object' && !Array.isArray(r.replica)
        ? r.replica as Record<string, unknown> : null;
    if (Object.keys(r).sort().join(',') !== FIELDS || r.format !== 1
        || typeof r.uid !== 'string' || !UID.test(r.uid) || userOwner(r.uid) !== owner
        || r.uid !== imported.uid || r.intentId !== imported.intentId
        || typeof r.intentId !== 'string' || !HEX_128.test(r.intentId)
        || r.sourceDigest !== imported.sourceDigest
        || typeof r.sourceDigest !== 'string' || !HEX_256.test(r.sourceDigest)
        || typeof r.batchId !== 'string' || !BATCH.test(r.batchId)
        || !replica || Object.keys(replica).sort().join(',') !== 'generation,replicaId,slot'
        || typeof replica.slot !== 'string' || !SLOT.test(replica.slot)
        || typeof replica.replicaId !== 'string' || !replica.replicaId.trim()
        || !Number.isSafeInteger(replica.generation) || Number(replica.generation) < 1
        || !Number.isSafeInteger(r.fenceEpoch) || Number(r.fenceEpoch) < 1
        || r.consentRevision !== imported.consentRevision
        || !Number.isSafeInteger(r.revision) || Number(r.revision) < 1
        || !Number.isSafeInteger(r.lastSeq) || Number(r.lastSeq) < 1
        || typeof r.acknowledgedAt !== 'string'
        || !Number.isFinite(Date.parse(r.acknowledgedAt))
        || new Date(r.acknowledgedAt).toISOString() !== r.acknowledgedAt) invalid();
    return r as GuestKindeD1Acknowledgement;
}

export function guestKindeD1AcknowledgementFromReceipt(
    imported: GuestKindeAccountImportRecord,
    batch: CloudReplicaBatch,
    receipt: CloudReplicaReceipt,
): GuestKindeD1Acknowledgement {
    if (batch.replica.slot.length === 0 || !BATCH.test(batch.batchId)
        || imported.consentRevision !== batch.consentRevision
        || !Number.isSafeInteger(batch.expectedFenceEpoch) || batch.expectedFenceEpoch < 1
        || receipt.revision !== batch.expectedRevision + 1
        || receipt.lastSeq !== batch.lastSeq) invalid();
    return {
        format: 1, uid: imported.uid, intentId: imported.intentId,
        sourceDigest: imported.sourceDigest, batchId: batch.batchId,
        replica: { slot: batch.replica.slot, replicaId: batch.replica.replicaId,
            generation: batch.replica.generation },
        fenceEpoch: batch.expectedFenceEpoch, consentRevision: batch.consentRevision,
        revision: receipt.revision, lastSeq: receipt.lastSeq,
        acknowledgedAt: new Date().toISOString(),
    };
}
