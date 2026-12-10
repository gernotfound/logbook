import type { UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { normalizeBusinessId } from '../businessIdentity';
import {
    CURRENT_DATA_SCHEMA, CURRENT_LOCAL_ENVELOPE, CURRENT_SYNC_PROTOCOL,
    normalizeLocalEnvelopeRecord,
} from '../schemaEvolution';
import { normalizeStorageOwner } from './owner';
import { findLossyNormalization } from './businessNormalizationIntegrity';
import { parseReplicaIdentity, type ReplicaIdentity } from './replicaProtocol';
import { parseCloudflareDeliveryIntent, type CloudflareDeliveryIntent } from './cloudReplicaDeliveryRecord';
import { parseCloudflareReplicaClaimIntent, type CloudflareReplicaClaimIntent } from './cloudReplicaClaimRecord';
import { parseCloudflareReplicaRetirementIntent, type CloudflareReplicaRetirementIntent } from './cloudReplicaRetirementRecord';
import { parseRetiredReplicaConflictCapsule, type RetiredReplicaConflictCapsule } from './retiredReplicaConflictRecord';
import { parseRetiredReplicaConflictDecisions, type RetiredReplicaConflictDecision } from './retiredReplicaConflictDecisionRecord';
import { parseRetiredReplicaTransferDraft, type RetiredReplicaTransferDraft } from './retiredReplicaTransferDraftRecord';
import { parseGuestKindeHandoffRecord, type GuestKindeHandoffRecord } from './guestKindeHandoffRecord';
import { parseGuestKindeAccountImportRecord, type GuestKindeAccountImportRecord } from './guestKindeAccountImportRecord';
import { parseGuestKindeD1Acknowledgement, type GuestKindeD1Acknowledgement } from './guestKindeD1Acknowledgement';
import { parseGuestKindeReconciliationBatch, type GuestKindeReconciliationBatch } from './guestKindeReconciliationBatch';
import { guestOriginalRecoveryDeliveryMatches, parseGuestKindeReconciliationProof,
    type GuestKindeReconciliationProof } from './guestKindeReconciliationProof';
import { parseGuestKindeAccountCompletion, type GuestKindeAccountCompletion } from './guestKindeAccountCompletionRecord';
import { parseGuestKindeEmptyRegistrationRecord, type GuestKindeEmptyRegistrationRecord } from './guestKindeEmptyRegistrationRecord';
import {
    coversVectorClock, parseSemanticOperation, parseSyncMeta, parseVectorClock,
    type SemanticOperation, type SyncMeta, type VectorClock,
} from './semanticProjection';

interface LocalEnvelopeV5 {
    version: typeof CURRENT_LOCAL_ENVELOPE;
    dataSchemaVersion: typeof CURRENT_DATA_SCHEMA;
    syncProtocolVersion: typeof CURRENT_SYNC_PROTOCOL;
    owner: string;
    actorId: string;
    actorSeq: number;
    clock: VectorClock;
    data: UserData;
    baseline: UserData;
    completeMonths: string[];
    pending: SemanticOperation[];
    syncMetaByDocument: Record<string, SyncMeta>;
    replica: ReplicaIdentity | null;
    // Candidate D1 only: encrypted owner-vault record of exact in-flight ciphertext.
    cloudflareDelivery?: CloudflareDeliveryIntent;
    // Candidate only. An immutable membership request, not an acknowledged replica.
    cloudflareReplicaClaim?: CloudflareReplicaClaimIntent;
    // Candidate only: immutable replica retirement request (not an ACK).
    cloudflareReplicaRetirement?: CloudflareReplicaRetirementIntent;
    // Durable decision to cancel exactly the saved membership mutation; never sent as part of its hash-bound body.
    cloudflareReplicaCancellation?: string;
    // Historical, non-ACKed competing versions, sealed within the same owner vault.
    retiredReplicaConflictCapsule?: RetiredReplicaConflictCapsule;
    // Explicit owner-local preferences. They cannot authorize a cloud merge or ACK.
    retiredReplicaConflictDecisions?: RetiredReplicaConflictDecision[];
    // An owner-vault escrow of both authenticated alternatives; never a new causal actor or receipt.
    retiredReplicaTransferDraft?: RetiredReplicaTransferDraft;
    // Candidate CF-03: encrypted guest-only pre-cutover witness, never an account grant.
    guestKindeHandoff?: GuestKindeHandoffRecord;
    // Account-only witness: business and journal committed locally, NOT acknowledged by D1.
    guestKindeImport?: GuestKindeAccountImportRecord;
    // Durable D1 hash-bound receipt plus local ACK, never a guest purge grant.
    guestKindeD1Acknowledgement?: GuestKindeD1Acknowledgement;
    // Historical readback for a later comparison of the same encrypted copies.
    guestKindeReconciliationProof?: GuestKindeReconciliationProof;
    guestKindeReconciliationBatch?: GuestKindeReconciliationBatch;
    // Account-only proof of a complete D1 readback. The guest remains frozen.
    guestKindeCompletion?: GuestKindeAccountCompletion;
    // Distinct from an import receipt: the guest had no business to import.
    guestKindeEmptyRegistration?: GuestKindeEmptyRegistrationRecord;
    revision: number;
    // Persistent owner-scoped barrier for unverified cloud snapshots.
    cloudIntegrityFence?: string;
    // An older journal must never be replayed under a newly accepted consent.
    consentRevision?: number;
    // Original local state is retained after an explicit, non-silent replay.
    // The entire original journal is included in JSON backup/recovery.
    archivedConsentJournals?: Array<{
        sourceConsentRevision: number;
        capturedAt: string;
        data: UserData;
        baseline: UserData;
        pending: SemanticOperation[];
    }>;
    // Owner-scoped closure evidence committed with the business mutation.
    // Older V5 envelopes legitimately omit this field.
    lastClosedWorkoutId?: string;
    // Owner-local closure ledger fences snapshots from suspended old tabs.
    closedWorkoutIds?: string[];
    // Synchronous device-workout write-ahead intent, journaled atomically with its business edit.
    lastWorkoutDeviceIntent?: { generation: string; sequence: number; intentId: string; parentIntentId?: string; ancestorIds?: string[] };
}

export type LocalEnvelope = LocalEnvelopeV5;
const parse = (value: unknown) => UserDataSchema.parse(value) as unknown as UserData;

function parsePreservingLocalBusiness(value: unknown, section: string): UserData {
    const parsed = parse(value);
    if (findLossyNormalization(value, parsed)) {
        // A valid AEAD envelope is not proof that Zod can reserialize every
        // business field. Never turn a lossy read into a destructive later write.
        throw new Error(`Dati business dell’archivio locale non conservabili in ${section}: copia cifrata preservata.`);
    }
    return parsed;
}

export function validateLocalEnvelope(value: unknown, owner: string): LocalEnvelope | undefined {
    // Only a missing IndexedDB key means no archive. Invalid stored values
    // must fail closed so bootstrap cannot replace them with fresh data.
    if (value === undefined) return undefined;

    const canonicalOwner = normalizeStorageOwner(owner);
    // Dispatch on the container version before assuming the current envelope shape.
    // A future envelope may legitimately rename/move current-version fields such as owner.
    const migrated = normalizeLocalEnvelopeRecord(value);
    const record = migrated as Record<string, unknown>;
    if (record.owner !== canonicalOwner) throw new Error('Archivio locale non riconosciuto: conservato per il recupero');
    if (typeof record.actorId !== 'string' || !record.actorId.trim()) throw new Error('Archivio locale causale non valido');
    if (typeof record.actorSeq !== 'number' || !Number.isSafeInteger(record.actorSeq) || record.actorSeq < 0) {
        throw new Error('Archivio locale causale non valido');
    }

    const clock = parseVectorClock(record.clock, 'local envelope clock');
    if ((clock[record.actorId] ?? 0) !== record.actorSeq) throw new Error('Archivio locale causale non valido');

    if (!Array.isArray(record.pending)) throw new Error('Journal locale non valido');
    const pending = record.pending.map(parseSemanticOperation);
    for (const operation of pending) {
        if (operation.actorId !== record.actorId || operation.seq > record.actorSeq || !coversVectorClock(clock, operation.clock)) {
            throw new Error('Journal locale causale non valido');
        }
    }

    if (!record.syncMetaByDocument || typeof record.syncMetaByDocument !== 'object' || Array.isArray(record.syncMetaByDocument)) {
        throw new Error('Metadati sync locali non validi');
    }
    const syncMetaByDocument: Record<string, SyncMeta> = {};
    for (const [path, rawMeta] of Object.entries(record.syncMetaByDocument as Record<string, unknown>)) {
        // The durable frontier tracks business documents only. Reject unknown
        // paths rather than normalizing them into inherited object properties.
        if (path !== '' && !/^(history_months|nutrition_months)\/\d{4}-(0[1-9]|1[0-2])$/.test(path)) {
            throw new Error('Percorso metadati sync locale non valido');
        }
        const meta = parseSyncMeta(rawMeta);
        if (!coversVectorClock(clock, meta.clock)) throw new Error('Metadati sync locali fuori dal frontier');
        Object.defineProperty(syncMetaByDocument, path, {
            value: meta, enumerable: true, configurable: true, writable: true,
        });
    }

    if (!Array.isArray(record.completeMonths) || record.completeMonths.some(month => typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))) {
        throw new Error('Copertura mensile locale non valida');
    }
    if (typeof record.revision !== 'number' || !Number.isSafeInteger(record.revision) || record.revision < 0) {
        throw new Error('Revisione locale non valida');
    }

    if (record.cloudIntegrityFence !== undefined && (typeof record.cloudIntegrityFence !== 'string' || !record.cloudIntegrityFence.trim())) {
        throw new Error('Barriera integrità cloud locale non valida');
    }

    if (record.lastClosedWorkoutId !== undefined && (
        typeof record.lastClosedWorkoutId !== 'string'
        || normalizeBusinessId(record.lastClosedWorkoutId) !== record.lastClosedWorkoutId
    )) throw new Error('Identificativo workout chiuso non valido');

    if (record.closedWorkoutIds !== undefined && (
        !Array.isArray(record.closedWorkoutIds)
        || record.closedWorkoutIds.some(id => typeof id !== 'string' || normalizeBusinessId(id) !== id)
        || new Set(record.closedWorkoutIds).size !== record.closedWorkoutIds.length
    )) throw new Error('Registro workout chiusi non valido');

    if (record.lastWorkoutDeviceIntent !== undefined && (
        !record.lastWorkoutDeviceIntent || typeof record.lastWorkoutDeviceIntent !== 'object'
        || Array.isArray(record.lastWorkoutDeviceIntent)
        || typeof (record.lastWorkoutDeviceIntent as { generation?: unknown }).generation !== 'string'
        || !/^[a-f0-9]{32}$/.test((record.lastWorkoutDeviceIntent as { generation: string }).generation)
        || !Number.isSafeInteger((record.lastWorkoutDeviceIntent as { sequence?: unknown }).sequence)
        || Number((record.lastWorkoutDeviceIntent as { sequence: number }).sequence) < 1
        || typeof (record.lastWorkoutDeviceIntent as { intentId: unknown }).intentId !== 'string'
        || !/^[a-f0-9]{32}$/.test((record.lastWorkoutDeviceIntent as { intentId: string }).intentId)
        || ((record.lastWorkoutDeviceIntent as { parentIntentId?: unknown }).parentIntentId !== undefined
            && (typeof (record.lastWorkoutDeviceIntent as { parentIntentId: unknown }).parentIntentId !== 'string'
                || !/^[a-f0-9]{32}$/.test((record.lastWorkoutDeviceIntent as { parentIntentId: string }).parentIntentId)))
        || ((record.lastWorkoutDeviceIntent as { ancestorIds?: unknown }).ancestorIds !== undefined
            && (!Array.isArray((record.lastWorkoutDeviceIntent as { ancestorIds: unknown }).ancestorIds)
                || (record.lastWorkoutDeviceIntent as { ancestorIds: string[] }).ancestorIds.length > 64
                || (record.lastWorkoutDeviceIntent as { ancestorIds: string[] }).ancestorIds.some(id => typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id))
                || new Set((record.lastWorkoutDeviceIntent as { ancestorIds: string[] }).ancestorIds).size
                    !== (record.lastWorkoutDeviceIntent as { ancestorIds: string[] }).ancestorIds.length))
    )) throw new Error('Controllo journal workout locale non valido');

    if (record.consentRevision !== undefined && (
        typeof record.consentRevision !== 'number' || !Number.isSafeInteger(record.consentRevision) || record.consentRevision < 0
    )) throw new Error('Generazione consenso dell’archivio locale non valida');

    if (record.archivedConsentJournals !== undefined) {
        if (!Array.isArray(record.archivedConsentJournals) || record.archivedConsentJournals.length > 32) {
            throw new Error('Archivio storico dei consensi non valido');
        }
        for (const entry of record.archivedConsentJournals) {
            if (!entry || typeof entry !== 'object'
                || !Number.isSafeInteger(entry.sourceConsentRevision) || entry.sourceConsentRevision < 0
                || typeof entry.capturedAt !== 'string' || !Number.isFinite(Date.parse(entry.capturedAt))
                || !Array.isArray(entry.pending)) throw new Error('Storico di recupero non valido');
            parsePreservingLocalBusiness(entry.data, 'archivedConsentJournals.data');
            parsePreservingLocalBusiness(entry.baseline, 'archivedConsentJournals.baseline');
            entry.pending.forEach(parseSemanticOperation);
        }
    }

    const replica = parseReplicaIdentity(record.replica);
    // A revoked/reaccepted local consent may make a claim stale, not make the
    // entire owner vault unreadable. Replay/adoption fences the revision again.
    const cloudflareReplicaClaim = record.cloudflareReplicaClaim === undefined ? undefined
        : parseCloudflareReplicaClaimIntent(record.cloudflareReplicaClaim);
    const cloudflareReplicaRetirement = record.cloudflareReplicaRetirement === undefined ? undefined
        : parseCloudflareReplicaRetirementIntent(record.cloudflareReplicaRetirement);
    if ([record.cloudflareDelivery, record.cloudflareReplicaClaim, record.cloudflareReplicaRetirement]
        .filter(value => value !== undefined).length > 1) {
        throw new Error('Intenti D1 incompatibili: archivio locale preservato.');
    }
    const cancellation = record.cloudflareReplicaCancellation;
    if (cancellation !== undefined && (typeof cancellation !== 'string'
        || cancellation !== (cloudflareReplicaClaim ?? cloudflareReplicaRetirement)?.mutationId)) {
        throw new Error('Annullamento replica D1 non valido: archivio locale preservato.');
    }
    const cloudflareDelivery = record.cloudflareDelivery === undefined ? undefined
        : parseCloudflareDeliveryIntent(record.cloudflareDelivery, canonicalOwner, pending, replica,
            typeof record.consentRevision === 'number' ? record.consentRevision : undefined);
    const retiredReplicaConflictCapsule = record.retiredReplicaConflictCapsule === undefined ? undefined
        : parseRetiredReplicaConflictCapsule(record.retiredReplicaConflictCapsule, canonicalOwner);
    const retiredReplicaConflictDecisions = parseRetiredReplicaConflictDecisions(
        record.retiredReplicaConflictDecisions, retiredReplicaConflictCapsule,
    );
    const retiredReplicaTransferDraft = record.retiredReplicaTransferDraft === undefined ? undefined
        : parseRetiredReplicaTransferDraft(record.retiredReplicaTransferDraft, canonicalOwner);
    const guestKindeHandoff = record.guestKindeHandoff === undefined ? undefined
        : parseGuestKindeHandoffRecord(record.guestKindeHandoff, canonicalOwner, record.revision as number);
    const guestKindeImport = record.guestKindeImport === undefined ? undefined
        : parseGuestKindeAccountImportRecord(record.guestKindeImport, canonicalOwner);
    const guestKindeD1Acknowledgement = record.guestKindeD1Acknowledgement === undefined
        ? undefined : parseGuestKindeD1Acknowledgement(
            record.guestKindeD1Acknowledgement, canonicalOwner, guestKindeImport);
    const guestKindeReconciliationProof = record.guestKindeReconciliationProof === undefined
        ? undefined : parseGuestKindeReconciliationProof(record.guestKindeReconciliationProof, canonicalOwner);
    const guestKindeCompletion = record.guestKindeCompletion === undefined
        ? undefined : parseGuestKindeAccountCompletion(
            record.guestKindeCompletion, canonicalOwner,
            guestKindeImport, guestKindeD1Acknowledgement);
    const reconciledCompletion = guestKindeCompletion?.reconciliation;
    const equivalentDigest = guestKindeCompletion?.equivalentGuestCiphertextDigest;
    if ((reconciledCompletion || equivalentDigest) && (!guestKindeCompletion || !guestKindeReconciliationProof
        || guestKindeReconciliationProof.coverage !== 'complete'
        || guestKindeReconciliationProof.uid !== guestKindeCompletion.uid
        || guestKindeReconciliationProof.intentId !== guestKindeCompletion.intentId
        || guestKindeReconciliationProof.batchId !== guestKindeCompletion.batchId
        || guestKindeReconciliationProof.d1Revision !== guestKindeCompletion.d1Revision
        || guestKindeReconciliationProof.currentCheckpoint?.revision !== (reconciledCompletion
            ? reconciledCompletion.d1Revision - 1 : guestKindeCompletion.d1Revision)
        || guestKindeReconciliationProof.currentCheckpoint?.comparison.kind !== 'no-collisions'
        || guestKindeReconciliationProof.guestCiphertextDigest !== (reconciledCompletion?.guestCiphertextDigest ?? equivalentDigest)
        || (equivalentDigest && (guestKindeReconciliationProof.currentCheckpoint.originalSuccessor
            || guestKindeReconciliationProof.currentCheckpoint.comparison.independentGuestChanges !== 0
            || guestKindeReconciliationProof.currentCheckpoint.comparison.alreadyPresentInCloud !== 0))
        || record.guestKindeReconciliationBatch !== undefined)) {
        throw new Error('Finalizzazione riconciliata incompatibile con il testimone originale.');
    }
    const guestKindeEmptyRegistration = record.guestKindeEmptyRegistration === undefined
        ? undefined : parseGuestKindeEmptyRegistrationRecord(
            record.guestKindeEmptyRegistration, canonicalOwner);
    if (guestKindeEmptyRegistration && (guestKindeImport || guestKindeD1Acknowledgement
        || guestKindeReconciliationProof || guestKindeCompletion || guestKindeHandoff)) {
        throw new Error('Registrazione guest senza importazione incompatibile con un trasferimento.');
    }
    const completedSeq = reconciledCompletion?.lastSeq ?? guestKindeD1Acknowledgement?.lastSeq ?? 0;
    const completedRevision = reconciledCompletion?.readbackRevision
        ?? reconciledCompletion?.d1Revision ?? guestKindeD1Acknowledgement?.revision ?? 0;
    const originalGuestReplica = Boolean(guestKindeD1Acknowledgement && replica
        && replica.slot === guestKindeD1Acknowledgement.replica.slot
        && replica.replicaId === guestKindeD1Acknowledgement.replica.replicaId
        && replica.generation === guestKindeD1Acknowledgement.replica.generation);
    if (guestKindeD1Acknowledgement && (!guestKindeCompletion || originalGuestReplica)
        && pending.some(op => op.seq <= completedSeq)) {
        throw new Error('ACK D1 import incompatibile con un journal non concluso.');
    }
    // The original import ACK is a historical lower bound after a complete
    // readback, not the current replica/sequence of subsequent account edits.
    if (guestKindeD1Acknowledgement && cloudflareDelivery && (
        cloudflareDelivery.batch.expectedRevision < completedRevision
        || (originalGuestReplica && (
            cloudflareDelivery.batch.lastSeq <= completedSeq
            || cloudflareDelivery.operations[0]?.seq <= completedSeq
        ))
        || (!guestKindeCompletion && (
            (record.guestKindeReconciliationBatch === undefined
                && cloudflareDelivery.batch.expectedRevision !== guestKindeD1Acknowledgement.revision
                && !guestOriginalRecoveryDeliveryMatches(guestKindeReconciliationProof,
                    guestKindeD1Acknowledgement, record.revision as number, cloudflareDelivery.batch.expectedRevision))
            || cloudflareDelivery.batch.lastSeq <= guestKindeD1Acknowledgement.lastSeq
            || cloudflareDelivery.operations[0]?.seq <= guestKindeD1Acknowledgement.lastSeq
            || cloudflareDelivery.batch.expectedFenceEpoch !== guestKindeD1Acknowledgement.fenceEpoch
            || cloudflareDelivery.batch.consentRevision !== guestKindeD1Acknowledgement.consentRevision
            || cloudflareDelivery.replica.slot !== guestKindeD1Acknowledgement.replica.slot
            || cloudflareDelivery.replica.replicaId !== guestKindeD1Acknowledgement.replica.replicaId
            || cloudflareDelivery.replica.generation !== guestKindeD1Acknowledgement.replica.generation
        ))
    )) {
        throw new Error('ACK D1 import incompatibile con il successivo batch durevole.');
    }

    const envelope: LocalEnvelope = {
        ...(record as unknown as LocalEnvelopeV5),
        actorId: record.actorId,
        actorSeq: record.actorSeq,
        clock,
        data: parsePreservingLocalBusiness(record.data, 'data'),
        baseline: parsePreservingLocalBusiness(record.baseline, 'baseline'),
        completeMonths: [...record.completeMonths] as string[],
        pending,
        syncMetaByDocument,
        replica,
        ...(cloudflareDelivery ? { cloudflareDelivery } : {}),
        ...(cloudflareReplicaClaim ? { cloudflareReplicaClaim } : {}),
        ...(cloudflareReplicaRetirement ? { cloudflareReplicaRetirement } : {}),
        ...(retiredReplicaConflictCapsule ? { retiredReplicaConflictCapsule } : {}),
        ...(retiredReplicaConflictDecisions ? { retiredReplicaConflictDecisions } : {}),
        ...(retiredReplicaTransferDraft ? { retiredReplicaTransferDraft } : {}),
        ...(guestKindeHandoff ? { guestKindeHandoff } : {}),
        ...(guestKindeImport ? { guestKindeImport } : {}),
        ...(guestKindeD1Acknowledgement ? { guestKindeD1Acknowledgement } : {}),
        ...(guestKindeReconciliationProof ? { guestKindeReconciliationProof } : {}),
        ...(guestKindeCompletion ? { guestKindeCompletion } : {}),
        ...(guestKindeEmptyRegistration ? { guestKindeEmptyRegistration } : {}),
        revision: record.revision,
    };
    if (record.guestKindeReconciliationBatch !== undefined) {
        envelope.guestKindeReconciliationBatch = parseGuestKindeReconciliationBatch(record.guestKindeReconciliationBatch, envelope);
    }
    return envelope;
}

