import type { UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { normalizeBusinessId } from '../businessIdentity';
import {
    CURRENT_DATA_SCHEMA, CURRENT_LOCAL_ENVELOPE, CURRENT_SYNC_PROTOCOL,
    normalizeLocalEnvelopeRecord,
} from '../schemaEvolution';
import { isPlainObject } from '../utils/object';
import { normalizeStorageOwner } from './owner';
import { findLossyNormalization } from './businessNormalizationIntegrity';
import { parseGuestKindeHandoffRecord, type GuestKindeHandoffRecord } from './guestKindeHandoffRecord';

interface LocalEnvelopeV5 {
    version: typeof CURRENT_LOCAL_ENVELOPE;
    dataSchemaVersion: typeof CURRENT_DATA_SCHEMA;
    syncProtocolVersion: typeof CURRENT_SYNC_PROTOCOL;
    owner: string;
    actorId: string;
    actorSeq: number;
    clock: Record<string, number>;
    data: UserData;
    baseline: UserData;
    completeMonths: string[];
    pending: unknown[];
    syncMetaByDocument: Record<string, unknown>;
    // Encrypted guest-only witness of a started account transfer, never an account grant.
    guestKindeHandoff?: GuestKindeHandoffRecord;
    revision: number;
    consentRevision?: number;
    // Owner-scoped closure evidence committed with the business mutation.
    // Absent until the first workout is closed.
    lastClosedWorkoutId?: string;
    // Owner-local closure ledger fences snapshots from suspended old tabs.
    closedWorkoutIds?: string[];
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

    // The guest never delivered these to any server. They are never
    // applied: the saved business data already contains their effect, and the
    // next write empties the pending list.
    const { clock, pending, syncMetaByDocument } = record;
    if (!isPlainObject(clock) || Object.values(clock).some(seq => !Number.isSafeInteger(seq) || (seq as number) < 0)
        || ((Object.hasOwn(clock, record.actorId) ? clock[record.actorId] : 0) !== record.actorSeq)) {
        throw new Error('Archivio locale causale non valido');
    }
    if (!Array.isArray(pending) || !pending.every(isPlainObject)) throw new Error('Journal locale non valido');
    if (!isPlainObject(syncMetaByDocument)) throw new Error('Metadati sync locali non validi');

    if (!Array.isArray(record.completeMonths) || record.completeMonths.some(month => typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))) {
        throw new Error('Copertura mensile locale non valida');
    }
    if (typeof record.revision !== 'number' || !Number.isSafeInteger(record.revision) || record.revision < 0) {
        throw new Error('Revisione locale non valida');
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

    if (record.consentRevision !== undefined && (
        typeof record.consentRevision !== 'number' || !Number.isSafeInteger(record.consentRevision) || record.consentRevision < 0
    )) throw new Error('Generazione consenso dell’archivio locale non valida');

    const guestKindeHandoff = record.guestKindeHandoff === undefined ? undefined
        : parseGuestKindeHandoffRecord(record.guestKindeHandoff, canonicalOwner, record.revision as number);
    return {
        ...(record as unknown as LocalEnvelopeV5),
        data: parsePreservingLocalBusiness(record.data, 'data'),
        baseline: parsePreservingLocalBusiness(record.baseline, 'baseline'),
        completeMonths: [...record.completeMonths] as string[],
        ...(guestKindeHandoff ? { guestKindeHandoff } : {}),
        revision: record.revision,
    };
}
