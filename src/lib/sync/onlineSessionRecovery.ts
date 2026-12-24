/** Confronto e stato delle copie in recupero dell'archivio account. */
import equal from 'fast-deep-equal';
import { getArchiveRecord } from './secureArchiveRepository';
import { rootDocument, projectDocuments, type DocumentData } from './documentProjection';
import { UserDataSchema } from '../schema';
import type { UserData, CachedGlobalCatalog, LegalConsent } from '../../types';
import { sanitizeDocumentValues } from '../utils/object';
import { compareRecoveryDocuments, type RecoveryUnit } from './onlineSelectiveRecovery';
import { classifyOnlineDraftAttempt, readOnlineDraftTarget, type OnlineDraftAttempt } from './onlineDraftAttempt';
import {
    parseArchive, fail, digest, canonical, validatedBusiness, checkOnline, readOnlineLocalArchive, sameScope,
    type Scope, type Archive,
} from './onlineSessionLocal';
import { onlineBusiness } from './onlineSessionBusiness';
import { verifyPending } from './onlineSessionDelivery';

/** Called only under the current realm's temporary DEK grant, after readiness.
 * The editor holds its own device-record lock while reading this proof. */
export async function inspectOnlineDraftAttempt(expected: Pick<Scope, 'owner' | 'sessionWitness' | 'consentRevision' | 'fenceEpoch' | 'recoveryGeneration'>,
    name: string, marker: OnlineDraftAttempt, observed: { revision: number; data: UserData }) {
    const archive = parseArchive(await getArchiveRecord<unknown>(expected.owner), expected.owner);
    if (archive.consentRevision !== expected.consentRevision || archive.fenceEpoch !== expected.fenceEpoch
        || archive.sessionWitness !== expected.sessionWitness || archive.recoveryGeneration !== expected.recoveryGeneration
        || archive.serverRevision !== observed.revision || archive.pending) fail();
    const state = classifyOnlineDraftAttempt(archive.draftAttempts, name, marker);
    const effect = archive.draftAttempts?.entries[name]?.effect;
    const decision = state === 'recovery' ? resolvedDraftDecision(archive, marker) : undefined;
    if (decision === 'kept-current' && name !== 'draft:active-workout' && effect) return 'kept-current' as const;
    if ((state === 'confirmed' || state === 'unchanged' || decision === 'recovered') && effect
        && await digest(canonical(sanitizeDocumentValues(readOnlineDraftTarget(observed.data, effect.target)))) === effect.digest) {
        return 'equivalent' as const;
    }
    return state;
}

export type RecoveryPreview = {
    revision: number; sourceId: string; sourceHash: string;
    units: RecoveryUnit[]; resolved: string[];
};

/** Selection identities must remain stable even if the global catalog changes.
 * A missing root is an explicitly absent first archive, not a historical
 * catalog snapshot. Use schema defaults and the source's own legal value
 * only for comparison; never recover legal consent or infer old catalog IDs. */
function recoverySourceUnits(source: NonNullable<Archive['recovery']>[number],
    currentDocuments: ReadonlyMap<string, DocumentData>): RecoveryUnit[] {
    const proposed = new Map(source.changes.map(({ path, business }) => [path, sanitizeDocumentValues(validatedBusiness(path, business))]));
    const original = new Map(source.baseDocuments.map(({ path, previous }) => [path,
        previous ? sanitizeDocumentValues(validatedBusiness(path, previous.business)) : path === ''
            ? rootDocument(UserDataSchema.parse({ legalConsent: proposed.get('')?.legalConsent }) as unknown as UserData) : {}]));
    const missingRoot = source.baseDocuments.some(item => item.path === '' && item.previous === null);
    return compareRecoveryDocuments(original, proposed, currentDocuments, source.closedWorkoutIds)
        .map(unit => missingRoot && unit.category === 'catalog' && unit.status !== 'already-current'
            ? { ...unit, status: 'conflict' as const } : unit);
}

/** A recovery decision has its own durable proof, never the missing original
 * receipt. Only a fully decided exact source can release the selected form
 * input; keeping current is a distinct conclusion, not an equivalent ACK. */
function resolvedDraftDecision(archive: Archive, marker: OnlineDraftAttempt): 'recovered' | 'kept-current' | undefined {
    const source = archive.recovery?.find(item => item.batch.batchId === marker.attemptId
        && item.requestHash === marker.requestHash && !item.recoverySelection);
    if (!source) return undefined;
    const units = recoverySourceUnits(source, new Map());
    const choices = (archive.recoveryResolutions ?? []).filter(item =>
        item.sourceId === source.batch.batchId && item.sourceHash === source.requestHash).flatMap(item => item.choices);
    if (!units.length || units.length !== choices.length
        || !units.every(unit => choices.some(choice => choice.unitId === unit.id))) return undefined;
    return choices.some(choice => choice.decision === 'keep-current') ? 'kept-current' : 'recovered';
}

export function recoveryPreviews(archive: Archive, current: UserData, catalog: CachedGlobalCatalog): RecoveryPreview[] {
    if (!archive.recovery?.length) return [];
    const currentDocuments = projectDocuments(current, catalog);
    const sources: RecoveryPreview[] = [];
    for (const source of archive.recovery) {
        if (source.recoverySelection) continue;
        const units = recoverySourceUnits(source, currentDocuments);
        const resolved = (archive.recoveryResolutions ?? []).filter(item => item.sourceId === source.batch.batchId)
            .flatMap(item => item.choices.map(choice => choice.unitId));
        if (resolved.some(id => !units.some(unit => unit.id === id))) fail();
        sources.push({ revision: archive.serverRevision, sourceId: source.batch.batchId, sourceHash: source.requestHash,
            units: units.filter(unit => !resolved.includes(unit.id)), resolved });
    }
    return sources;
}

/** A recovery intent is not a new independent source: its original remains
 * selectable until a receipt proves the selected application. Keep both
 * encrypted records, including failed attempts, for inspection/export. */
export async function previewOnlineRecovery(scope: Scope, expectedRevision: number, legalConsent: LegalConsent,
    catalog: CachedGlobalCatalog, accountKey: Uint8Array) {
    checkOnline(scope);
    const archive = await readOnlineLocalArchive(scope);
    if (!sameScope(archive, scope) || archive.pending || archive.serverRevision !== expectedRevision) fail();
    const current = onlineBusiness(archive, legalConsent, catalog);
    // Verify every retained source, including linked recovery attempts, against
    // its original ciphertext and hash before any selection is offered.
    for (const source of archive.recovery ?? []) await verifyPending(source, scope, accountKey);
    const sources = recoveryPreviews(archive, current, catalog);
    checkOnline(scope);
    if (!equal(await readOnlineLocalArchive(scope), archive)) fail();
    return { sources, current, archive };
}

/** A read-only portable export must distinguish retained evidence from an
 * undecided source. The original bytes stay in its nonportable evidence. */
export async function assertOnlineRecoveryDecided(archive: Archive, scope: Scope, data: UserData,
    catalog: CachedGlobalCatalog, accountKey: Uint8Array) {
    checkOnline(scope);
    if (archive.pending) fail();
    for (const source of archive.recovery ?? []) await verifyPending(source, scope, accountKey);
    if (recoveryPreviews(archive, data, catalog).some(source => source.units.length)) fail();
    checkOnline(scope);
}
