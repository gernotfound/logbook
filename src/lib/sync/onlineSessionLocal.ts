import equal from 'fast-deep-equal';
import { z } from 'zod';
import { captureKindeCandidateSessionFence, KindeCandidateBoundaryError } from '../auth/kindeCandidateClient';
import { userOwner } from './owner';
import { isKindeAccountLocalFitnessClear } from './kindeOwnerLocalFitnessFence';
import { requireUnlockedLocalKey, readVaultControl } from './secureArchiveSession';
import { getArchiveRecord, updateArchiveRecord } from './secureArchiveRepository';
import { get } from 'idb-keyval';
import { sealOnlineCloudDocument, openOnlineCloudDocument } from './cloudDocumentCipher';
import { normalizeRemote } from './cloudMergeEngine';
import { assertCloudBusinessPreserved } from './cloudBusinessIntegrity';
import { calculateDocSizeBytes, checkDocSize } from '../checkDocSize';
import { applyRemoteDocuments, projectDocuments, rootDocument, type DocumentData } from './documentProjection';
import { applyDomainOperations, normalizeDomainOperationBatch, type DomainOperationBatch } from './domainOperations';
import { UserDataSchema } from '../schema';
import type { CachedGlobalCatalog, LegalConsent, UserData } from '../../types';
import { findLossyNormalization } from './businessNormalizationIntegrity';
import { readGuestKindeAccountEscrow } from './guestKindeAccountEscrowRepository';
import { withGuestLifecycleLock } from './guestLifecycleLock';
import { normalizeBusinessId, requireBusinessId } from '../businessIdentity';
import { sanitizeDocumentValues } from '../utils/object';
import { hasUserData } from '../merge';
import type { GuestKindeAccountEscrowRecord } from './guestKindeAccountEscrowRecord';
import { assertGuestKindeSourceCiphertextUnchanged, assertGuestKindeTransferredSourceSettled, inspectGuestKindeSourceCiphertextStatus, isGuestKindeTransferHealthConsentClear } from './guestKindeSourceCiphertext';
import { readBrowserValueStrict } from './browserStorage';
import { GUEST_SESSION_KEY } from './sessionKeys';
import { compareRecoveryDocuments, applyRecoveryChoices, recoverySelectionSchema, recoveryChoicesSchema,
    type RecoverySelection, type RecoveryUnit } from './onlineSelectiveRecovery';
import { onlineDraftLedgerSchema, newOnlineDraftLedger, newOnlineAttemptId, prepareOnlineDraftAttempt,
    settleOnlineDraftAttempt, classifyOnlineDraftAttempt, onlineDraftTarget, readOnlineDraftTarget, type OnlineDraftEffect, type OnlineDraftAttempt,
    type RegisterOnlineDraftAttempt } from './onlineDraftAttempt';
import { discardUnsentDraftsOfReplacedSession } from './replacedSessionDrafts';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const path = z.string().regex(/^(?:(?:history_months|nutrition_months)\/[0-9]{4}-(?:0[1-9]|1[0-2]))?$/);
const int = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positive = int.min(1);
const generation = positive.refine(value => value % 2 === 1);
const business = z.custom<DocumentData>(value => value !== null && typeof value === 'object'
    && Object.getPrototypeOf(value) === Object.prototype);
const change = z.strictObject({ path, business });
const localDocument = change.extend({ revision: positive });
const sealed = z.strictObject({
    _schemaVersion: z.literal(1),
    _sync: z.strictObject({ protocolVersion: z.literal(4), revision: positive, consentRevision: generation }),
    _sealed: z.strictObject({
        format: z.literal('thelogbook-cloud-document'), version: z.literal(2),
        nonce: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
        ciphertext: z.string().min(22).max(950_000).regex(/^[A-Za-z0-9_-]+$/),
    }),
});
const MAX_ONLINE_DOCUMENTS = 8192;
const MAX_ONLINE_CIPHERTEXT_BYTES = 64 * 1024 * 1024;
const WIRE_BATCH_DOCUMENTS = 8;
const batchSchema = z.strictObject({
    batchId: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
    sessionWitness: hash, expectedRevision: int.max(Number.MAX_SAFE_INTEGER - 1), expectedRecoveryGeneration: positive,
    expectedFenceEpoch: positive, consentRevision: generation,
    documents: z.array(z.strictObject({ path, document: sealed })).min(1).max(MAX_ONLINE_DOCUMENTS),
});
const closureIdsSchema = z.array(z.string().refine(id => normalizeBusinessId(id) === id))
    .refine(ids => new Set(ids).size === ids.length);
const pendingSchema = z.strictObject({
    batch: batchSchema, requestHash: hash, changes: z.array(change).min(1).max(MAX_ONLINE_DOCUMENTS),
    closedWorkoutIds: closureIdsSchema.optional(),
    recoverySelection: recoverySelectionSchema.optional(),
});
// Preserve only the affected preimages when a pending intent leaves the
// editable archive. The old server snapshot would otherwise be replaced by
// refresh, making an actual local change indistinguishable from stale data.
const recoveryBaseSchema = z.strictObject({ path, previous: localDocument.omit({ path: true }).nullable() });
const recoverySchema = pendingSchema.extend({
    baseDocuments: z.array(recoveryBaseSchema).min(1).max(MAX_ONLINE_DOCUMENTS),
});
const resolutionSchema = recoverySelectionSchema.extend({
    result: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('unchanged'), revision: int }),
        z.strictObject({ kind: z.literal('committed'), revision: positive, batchId: batchSchema.shape.batchId, requestHash: hash }),
    ]),
});
const guestSourceSchema = z.strictObject({
    intentId: z.string().regex(/^[a-f0-9]{32}$/), sourceDigest: hash,
    guestGeneration: z.string().regex(/^[a-f0-9]{32}$/), guestCiphertextDigest: hash,
});
const guestBatchSchema = guestSourceSchema.extend({
    state: z.enum(['staged', 'complete']), batchId: batchSchema.shape.batchId,
    requestHash: hash, targetRevision: z.literal(2), documentCount: positive.max(MAX_ONLINE_DOCUMENTS),
    receiptScope: batchSchema.pick({ sessionWitness: true, expectedFenceEpoch: true, expectedRecoveryGeneration: true }).optional(),
    // Superseded P4 guest attempts retain their exact sealed batch and hash.
    // The independently frozen escrow already retains the same business data.
    priorAttempts: z.array(pendingSchema.pick({ batch: true, requestHash: true })).optional(),
});
const guestImportSchema = z.union([guestBatchSchema, guestSourceSchema.extend({ state: z.literal('empty') })]);
type GuestSource = z.infer<typeof guestSourceSchema>;
type GuestImport = z.infer<typeof guestImportSchema>;
const archiveSchema = z.strictObject({
    version: z.literal(6), dataSchemaVersion: z.literal(1), syncProtocolVersion: z.literal(4),
    owner: z.string(), sessionWitness: hash, fenceEpoch: positive, consentRevision: generation, recoveryGeneration: positive,
    revision: int, serverRevision: int, documents: z.array(localDocument),
    pending: pendingSchema.optional(), recovery: z.array(recoverySchema).optional(),
    recoveryResolutions: z.array(resolutionSchema).optional(),
    guestImport: guestImportSchema.optional(),
    draftAttempts: onlineDraftLedgerSchema.optional(),
    closedWorkoutIds: closureIdsSchema.optional(),
});
type Batch = z.infer<typeof batchSchema>;
type Pending = z.infer<typeof pendingSchema>;
type Archive = z.infer<typeof archiveSchema>;
type Change = z.infer<typeof change>;
type Principal = { uid: string; fenceEpoch: number; healthConsentRevision: number; recoveryGeneration: number };
type ReceiptQuery = Omit<Batch, 'documents'> & { requestHash: string };
type BulkFinish = Omit<Batch, 'documents'> & { phase: 'finish'; manifest: Array<{ path: string; hash: string }> };
type BulkStage = ReceiptQuery & { phase: 'stage'; start: boolean; documentCount: number; documents: Batch['documents'] };
export type OnlineSessionScope = Readonly<{
    owner: string; uid: string; sessionWitness: string; fenceEpoch: number; consentRevision: number; recoveryGeneration: number;
    csrfToken: string; current: () => boolean; online: () => boolean;
}>;
type Scope = OnlineSessionScope;
export type OnlineSessionTransport = {
    inspect: (query: ReceiptQuery, csrfToken: string) => Promise<unknown>;
    commit: (batch: Batch, csrfToken: string) => Promise<unknown>;
    bulk?: (input: BulkStage | BulkFinish, csrfToken: string) => Promise<unknown>;
};
const pageSchema = z.strictObject({
    uid: z.string(), revision: int, fenceEpoch: positive, consentRevision: generation, recoveryGeneration: positive,
    documents: z.array(z.strictObject({ path, revision: positive, document: sealed })).max(8),
    nextAfter: path.nullable(), complete: z.boolean(),
});
type PageQuery = { after: string | null; expectedRevision: number | null; expectedRecoveryGeneration: number };
export type OnlineSessionRefreshTransport = Pick<OnlineSessionTransport, 'inspect'> & {
    page: (query: PageQuery, csrfToken: string) => Promise<unknown>;
};
const stageResultSchema = z.strictObject({
    outcome: z.literal('staged'), batchId: z.string(), requestHash: hash,
    paths: z.array(path).min(1).max(WIRE_BATCH_DOCUMENTS), recoveryGeneration: positive,
});
const resultSchema = z.discriminatedUnion('outcome', [
    z.strictObject({ outcome: z.literal('committed'), batchId: z.string(), requestHash: hash,
        currentRevision: int, committedRevision: positive, sameSession: z.boolean(), recoveryGeneration: positive }),
    z.strictObject({ outcome: z.enum(['retryable', 'recovery-only']), batchId: z.string(), requestHash: hash,
        currentRevision: int, sameSession: z.boolean(), recoveryGeneration: positive }),
]);

/** Only transport loss or a retryable HTTP refusal is delivery uncertainty.
 * Invalid proofs and terminal denials must not be turned into save success. */
export class OnlineDeliveryUnavailableError extends KindeCandidateBoundaryError {
    constructor(status = 0) {
        super(status);
        this.name = 'OnlineDeliveryUnavailableError';
    }
}

function fail(): never {
    throw new Error('Salvataggio account non verificato: copia locale preservata.');
}
function checkAccountKey(key: Uint8Array) {
    if (!(key instanceof Uint8Array) || key.length !== 32) fail();
}
function checkCurrent(scope: Scope) {
    if (!scope.current()) fail();
}
function checkOnline(scope: Scope) {
    checkCurrent(scope);
    if (!scope.online()) throw new OnlineDeliveryUnavailableError();
}
function sameScope(archive: Archive, scope: Scope) {
    return archive.owner === scope.owner && archive.consentRevision === scope.consentRevision
        && archive.fenceEpoch === scope.fenceEpoch && archive.sessionWitness === scope.sessionWitness
        && archive.recoveryGeneration === scope.recoveryGeneration;
}
function uniquePaths(values: ReadonlyArray<{ path: string }>) {
    return new Set(values.map(value => value.path)).size === values.length;
}
function canonical(value: unknown): string {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
    if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
        const record = value as Record<string, unknown>;
        return '{' + Object.keys(record).sort().map(key => JSON.stringify(key) + ':' + canonical(record[key])).join(',') + '}';
    }
    return fail();
}
async function digest(text: string) {
    const bytes = new TextEncoder().encode(text);
    try {
        const result = await crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(result), value => value.toString(16).padStart(2, '0')).join('');
    } finally { bytes.fill(0); }
}

function validatedBusiness(path: string, value: DocumentData) {
    canonical(value);
    const normalized = normalizeRemote(path, value);
    assertCloudBusinessPreserved(path, value, normalized);
    return normalized;
}

function parseArchive(raw: unknown, owner: string): Archive {
    const archive = archiveSchema.parse(raw);
    if (archive.owner !== owner || !uniquePaths(archive.documents)
        || archive.documents.some(doc => doc.revision > archive.serverRevision)
        || (archive.documents.length > 0 && !archive.documents.some(doc => doc.path === ''))) fail();
    // The local vault authenticates these business copies independently of the
    // ADK. Reject loss or malformed data rather than treating it as empty.
    for (const doc of archive.documents) validatedBusiness(doc.path, doc.business);
    const pending = archive.pending;
    if (pending) {
        const { batch, changes } = pending;
        if (batch.expectedRevision !== archive.serverRevision
            || batch.expectedFenceEpoch !== archive.fenceEpoch
            || batch.expectedRecoveryGeneration !== archive.recoveryGeneration
            || batch.sessionWitness !== archive.sessionWitness
            || (!archive.documents.some(doc => doc.path === '') && !changes.some(doc => doc.path === ''))) fail();
        validatePending(pending, archive.consentRevision);
    }
    for (const entry of Object.values(archive.draftAttempts?.entries ?? {})) {
        if (entry.state === 'staged' && (!pending || entry.attemptId !== pending.batch.batchId
            || entry.requestHash !== pending.requestHash)) fail();
    }
    const guest = archive.guestImport;
    if (guest) {
        if (archive.consentRevision !== 1) fail();
        if (guest.state === 'staged') {
            if (!pending || archive.serverRevision !== 1 || archive.documents.length
                || pending.batch.batchId !== guest.batchId || pending.requestHash !== guest.requestHash
                || pending.batch.documents.length !== guest.documentCount || guest.receiptScope || archive.recovery?.length) fail();
        } else if (archive.serverRevision < (guest.state === 'empty' ? 1 : guest.targetRevision)) fail();
        if (guest.state === 'complete' && guest.receiptScope
            && (guest.receiptScope.expectedFenceEpoch > archive.fenceEpoch
                || guest.receiptScope.expectedRecoveryGeneration > archive.recoveryGeneration)) fail();
    }
    const ids = new Set(pending ? [pending.batch.batchId] : []);
    if (guest && guest.state !== 'empty') {
        for (const prior of guest.priorAttempts ?? []) {
            const batch = prior.batch;
            if (ids.has(batch.batchId) || batch.batchId === guest.batchId || batch.expectedRevision !== 1
                || batch.consentRevision !== 1 || batch.expectedFenceEpoch > archive.fenceEpoch
                || batch.expectedRecoveryGeneration > archive.recoveryGeneration
                || batch.documents.length !== guest.documentCount || !uniquePaths(batch.documents)
                || batch.documents.some(entry => entry.document._sync.revision !== 2
                    || entry.document._sync.consentRevision !== 1)) fail();
            ids.add(batch.batchId);
        }
    }
    for (const recovery of archive.recovery ?? []) {
        validatePending(recovery, archive.consentRevision);
        const changedPaths = new Set(recovery.changes.map(entry => entry.path));
        if (!uniquePaths(recovery.baseDocuments) || recovery.baseDocuments.length !== changedPaths.size) fail();
        for (const { path, previous } of recovery.baseDocuments) {
            if (!changedPaths.has(path) || (previous && previous.revision > recovery.batch.expectedRevision)) fail();
            if (previous) validatedBusiness(path, previous.business);
        }
        if (ids.has(recovery.batch.batchId) || recovery.batch.expectedRevision > archive.serverRevision
            || recovery.batch.expectedRecoveryGeneration > archive.recoveryGeneration) fail();
        ids.add(recovery.batch.batchId);
    }
    const resolved = new Set<string>();
    const checkSelection = (selection: RecoverySelection) => {
        const source = archive.recovery?.find(item => item.batch.batchId === selection.sourceId);
        if (!source || source.requestHash !== selection.sourceHash || source.recoverySelection) fail();
        for (const choice of selection.choices) {
            const identity = JSON.stringify([selection.sourceId, choice.unitId]);
            if (resolved.has(identity)) fail();
            resolved.add(identity);
        }
    };
    for (const resolution of archive.recoveryResolutions ?? []) {
        if (resolution.result.revision > archive.serverRevision) fail();
        checkSelection(resolution);
    }
    if (pending?.recoverySelection) checkSelection(pending.recoverySelection);
    for (const item of archive.recovery ?? []) if (item.recoverySelection) {
        const source = archive.recovery?.find(candidate => candidate.batch.batchId === item.recoverySelection?.sourceId);
        if (!source || source.recoverySelection || source.requestHash !== item.recoverySelection.sourceHash) fail();
    }
    return archive;
}

function validatePending(pending: Pending, consentRevision: number) {
    const { batch, changes } = pending;
    if (batch.consentRevision !== consentRevision || !uniquePaths(batch.documents)
        || !uniquePaths(changes) || changes.length !== batch.documents.length) fail();
    const paths = new Set(changes.map(doc => doc.path));
    let bytes = 0;
    for (const entry of batch.documents) {
        if (!paths.has(entry.path)
            || entry.document._sync.revision !== batch.expectedRevision + 1
            || entry.document._sync.consentRevision !== batch.consentRevision) fail();
        checkDocSize(entry.document, entry.path || 'User Profile');
        bytes += calculateDocSizeBytes(entry.document);
        if (bytes > MAX_ONLINE_CIPHERTEXT_BYTES) fail();
    }
    for (const doc of changes) validatedBusiness(doc.path, doc.business);
}

export function withOnlineSaveLock<T>(scope: Scope, operation: () => Promise<T>): Promise<T> {
    if (!navigator.locks?.request) fail();
    return navigator.locks.request('thelogbook:online-save:' + scope.owner, { mode: 'exclusive' }, () => {
        checkOnline(scope);
        return operation();
    });
}

/** The caller must supply a freshly verified principal/realm guard, not a UID
 * read from disk. Connectivity gates new work, not the durability of an
 * already-started local transaction. Only the digest enters the archive. */
export async function captureOnlineLocalSession(
    principal: Principal, stillCurrent: () => boolean,
    browserCookies: () => string = () => document.cookie,
    online: () => boolean = () => navigator.onLine !== false,
): Promise<Scope> {
    const { uid, fenceEpoch, healthConsentRevision: consentRevision, recoveryGeneration } = { ...principal };
    if (typeof uid !== 'string' || !uid || uid.length > 128 || uid.trim() !== uid) fail();
    const owner = userOwner(uid);
    positive.parse(fenceEpoch);
    generation.parse(consentRevision);
    positive.parse(recoveryGeneration);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const key = requireUnlockedLocalKey(owner);
    const current = () => {
        try {
            return fence.stillCurrent() && isKindeAccountLocalFitnessClear(owner, consentRevision)
                && requireUnlockedLocalKey(owner) === key;
        } catch { return false; }
    };
    if (!online() || !current()) fail();
    const sessionWitness = await digest(fence.csrfToken);
    if (!current()) fail();
    return Object.freeze({ owner, uid, sessionWitness, fenceEpoch, consentRevision, recoveryGeneration,
        csrfToken: fence.csrfToken, current, online });
}

// Internal recovery read, not UI readiness. Candidate V6 uses the existing
// owner archive key; the guest/P3 readers reject it. A replaced session must
// refresh before business display or staging.
/** Read-only evidence may belong to a superseded session, but never a
 * different owner/consent generation or an unrecognizable format. */
export function parseOnlineRecoveryArchive(raw: unknown, scope: Scope): Archive {
    const archive = parseArchive(raw, scope.owner);
    if (archive.consentRevision !== scope.consentRevision || archive.fenceEpoch > scope.fenceEpoch
        || archive.recoveryGeneration > scope.recoveryGeneration) fail();
    return archive;
}

export async function readOnlineLocalArchive(scope: Scope): Promise<Archive> {
    checkCurrent(scope);
    const raw = await getArchiveRecord<unknown>(scope.owner);
    checkCurrent(scope);
    const archive = parseArchive(raw, scope.owner);
    if (archive.consentRevision !== scope.consentRevision || archive.fenceEpoch !== scope.fenceEpoch) fail();
    return archive;
}

/** Offline reload verification is a durability check, not an edit grant. */
export async function assertOnlineLocalArchiveDurable(expected: Pick<Scope, 'owner' | 'sessionWitness' | 'consentRevision' | 'fenceEpoch' | 'recoveryGeneration'>) {
    const archive = parseArchive(await getArchiveRecord<unknown>(expected.owner), expected.owner);
    if (archive.consentRevision !== expected.consentRevision || archive.fenceEpoch !== expected.fenceEpoch
        || archive.sessionWitness !== expected.sessionWitness || archive.recoveryGeneration !== expected.recoveryGeneration) fail();
}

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

function closureLedger(previous?: readonly string[], added?: readonly string[]) {
    return [...new Set([...(previous ?? []), ...(added ?? [])])];
}

/** Stage one complete set of document replacements, never a partial document
 * or a rebase. New edits wait until the one pending save is resolved. */
export async function stageOnlineLocalSave(
    scope: Scope, expectedRevision: number, replacements: ReadonlyArray<Change>, accountKey: Uint8Array,
    beforeCommit?: (archive: Readonly<Archive>, register: RegisterOnlineDraftAttempt) => boolean, closedWorkoutIds: readonly string[] = [],
    guestSource?: GuestSource, draftEffect?: OnlineDraftEffect, recoverySelection?: RecoverySelection,
    // Only the guest orchestrator supplies this exact former pending record,
    // under both locks and after current receipt/empty-destination verification.
    replacedGuest?: Pending,
): Promise<Pending> {
    checkOnline(scope);
    checkAccountKey(accountKey);
    const captured = structuredClone(replacements);
    const before = await readOnlineLocalArchive(scope);
    const previousGuest = before.guestImport;
    const replacing = replacedGuest !== undefined;
    if (replacing) {
        if (!guestSource || previousGuest?.state !== 'staged' || !equal(before.pending, replacedGuest)
            || before.sessionWitness === scope.sessionWitness || before.recoveryGeneration !== scope.recoveryGeneration
            || !equal(guestSourceSchema.parse(guestSource), {
                intentId: previousGuest.intentId, sourceDigest: previousGuest.sourceDigest,
                guestGeneration: previousGuest.guestGeneration, guestCiphertextDigest: previousGuest.guestCiphertextDigest,
            }) || draftEffect || recoverySelection || closedWorkoutIds.length) fail();
    } else if (!sameScope(before, scope) || before.pending || previousGuest?.state === 'staged') fail();
    if (before.serverRevision !== expectedRevision || before.revision >= Number.MAX_SAFE_INTEGER
        || expectedRevision >= Number.MAX_SAFE_INTEGER
        || (guestSource && ((previousGuest && !replacing) || before.recovery?.length
            || before.documents.length || expectedRevision !== 1 || scope.consentRevision !== 1))) fail();
    const changes = z.array(change).min(1).max(MAX_ONLINE_DOCUMENTS).parse(captured)
        .map(entry => ({ path: entry.path, business: validatedBusiness(entry.path, entry.business) }));
    if (!uniquePaths(changes) || (replacedGuest && !equal(changes, replacedGuest.changes))) fail();
    const batch = batchSchema.parse({
        batchId: Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join(''),
        sessionWitness: scope.sessionWitness, expectedRevision, expectedFenceEpoch: scope.fenceEpoch,
        expectedRecoveryGeneration: scope.recoveryGeneration,
        consentRevision: scope.consentRevision, documents: changes.map(entry => ({
            path: entry.path, document: sealOnlineCloudDocument(accountKey, scope.uid, entry.path,
                entry.business, expectedRevision + 1, scope.consentRevision),
        })),
    });
    const closures = closureIdsSchema.parse([...closedWorkoutIds]);
    const finish = await bulkManifest(batch, () => checkOnline(scope));
    const pending: Pending = { batch, changes, requestHash: await digest(canonical(finish ?? batch)),
        ...(closures.length ? { closedWorkoutIds: closures } : {}),
        ...(recoverySelection ? { recoverySelection: recoverySelectionSchema.parse(recoverySelection) } : {}) };
    // Do not start a new durable transaction after an observed disconnect.
    // Once started, its identity fence still protects completion if the wire drops.
    checkOnline(scope);
    await updateArchiveRecord<unknown>(scope.owner, raw => {
        checkCurrent(scope);
        const current = parseArchive(raw, scope.owner);
        if (!equal(current, before)) fail();
        const attempt = prepareOnlineDraftAttempt(current.draftAttempts, batch.batchId, pending.requestHash, draftEffect);
        if (beforeCommit && !beforeCommit(current, attempt.register)) fail();
        checkCurrent(scope);
        const draftAttempts = attempt.result();
        const guestImport = guestSource && guestBatchSchema.parse({
            ...guestSource, state: 'staged', batchId: pending.batch.batchId,
            requestHash: pending.requestHash, targetRevision: 2, documentCount: pending.batch.documents.length,
            ...(replacedGuest && previousGuest?.state === 'staged' ? {
                priorAttempts: [...(previousGuest.priorAttempts ?? []),
                    { batch: replacedGuest.batch, requestHash: replacedGuest.requestHash }],
            } : {}),
        });
        return parseArchive({ ...current, pending, revision: current.revision + 1,
            ...(replacing ? { sessionWitness: scope.sessionWitness } : {}),
            ...(draftAttempts ? { draftAttempts } : {}), ...(guestImport ? { guestImport } : {}) }, scope.owner);
    });
    checkCurrent(scope);
    return pending;
}

/** The manifest is derived from the exact already-sealed bytes, not from
 * a reprojected business snapshot. Its digest is persisted as requestHash
 * before the first upload; ordinary <=8-document receipts are unchanged. */
async function bulkManifest(batch: Batch, check: () => void): Promise<BulkFinish | undefined> {
    if (batch.documents.length <= WIRE_BATCH_DOCUMENTS) return undefined;
    const { documents, ...scope } = batch;
    const manifest: BulkFinish['manifest'] = [];
    // Code point order is shared with the server and SQLite for these ASCII paths.
    for (const { path, document } of [...documents].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
        check();
        manifest.push({ path, hash: await digest(canonical(document)) });
    }
    check();
    return { ...scope, phase: 'finish', manifest };
}
function receiptQuery(pending: Pending): ReceiptQuery {
    const { documents: _documents, ...scope } = pending.batch;
    return { ...scope, requestHash: pending.requestHash };
}
function verifyResult(raw: unknown, pending: Pending, scope: Scope) {
    return verifyReceipt(raw, receiptQuery(pending), scope);
}
function verifyReceipt(raw: unknown, batch: ReceiptQuery, scope: Scope) {
    const result = resultSchema.parse(raw);
    const sameSession = scope.sessionWitness === batch.sessionWitness;
    if (result.batchId !== batch.batchId || result.requestHash !== batch.requestHash
        || result.sameSession !== sameSession || result.recoveryGeneration !== scope.recoveryGeneration
        || result.currentRevision < batch.expectedRevision) fail();
    if (result.outcome === 'committed') {
        if (result.committedRevision !== batch.expectedRevision + 1
            || result.currentRevision < result.committedRevision) fail();
    } else if ((result.outcome === 'retryable') !== (sameSession && scope.recoveryGeneration === batch.expectedRecoveryGeneration
        && result.currentRevision === batch.expectedRevision)) fail();
    return result;
}

async function verifyPending(pending: Pending, scope: Scope, accountKey: Uint8Array) {
    const finish = await bulkManifest(pending.batch, () => checkCurrent(scope));
    if (await digest(canonical(finish ?? pending.batch)) !== pending.requestHash) fail();
    checkCurrent(scope);
    const changes = new Map(pending.changes.map(change => [change.path, change.business]));
    for (const { path, document } of pending.batch.documents) {
        checkCurrent(scope);
        const decoded = openOnlineCloudDocument(accountKey, scope.uid, path, document,
            pending.batch.expectedRevision + 1, pending.batch.consentRevision);
        if (!equal(decoded, changes.get(path))) fail();
    }
    return finish;
}

/** Stage replies are only transport progress. A new session/revision stops
 * before every chunk and the final receipt owns the whole business commit. */
async function deliverBulk(
    pending: Pending, finish: BulkFinish, scope: Scope, transport: NonNullable<OnlineSessionTransport['bulk']>,
): Promise<unknown> {
    const documents = pending.batch.documents;
    for (let offset = 0; offset < documents.length; offset += WIRE_BATCH_DOCUMENTS) {
        checkOnline(scope);
        const chunk = documents.slice(offset, offset + WIRE_BATCH_DOCUMENTS);
        const raw = await transport({ ...receiptQuery(pending), phase: 'stage', start: offset === 0,
            documentCount: documents.length, documents: structuredClone(chunk) }, scope.csrfToken);
        checkCurrent(scope);
        const staged = stageResultSchema.safeParse(raw);
        if (!staged.success) {
            // A concurrent exact finalization can return the real receipt
            // instead of a stage reply. Never interpret any other shape as ACK.
            const receipt = verifyResult(raw, pending, scope);
            if (receipt.outcome !== 'committed') fail();
            return receipt;
        }
        if (staged.data.batchId !== pending.batch.batchId || staged.data.requestHash !== pending.requestHash
            || staged.data.recoveryGeneration !== scope.recoveryGeneration
            || !equal(staged.data.paths, chunk.map(entry => entry.path))) fail();
    }
    checkOnline(scope);
    return transport(finish, scope.csrfToken);
}

/** Receipt first, then at most one exact retry. Old sessions can only inspect
 * historical receipts. A historical success requires fresh hydration, never
 * installation of the old snapshot. Missing/ambiguous proof keeps all bytes. */
export function resumeOnlineLocalSave(scope: Scope, accountKey: Uint8Array, transport: OnlineSessionTransport) {
    return withOnlineSaveLock(scope, () => resumeLocked(scope, accountKey, transport));
}

async function resumeLocked(
    scope: Scope, accountKey: Uint8Array, transport: OnlineSessionTransport,
    verifyGuestReadback?: (pending: Pending, revision: number) => Promise<void>,
    expectedIntent?: Pending,
): Promise<'idle' | 'acknowledged' | 'pending' | 'recovery-only' | 'refresh-required'> {
    checkOnline(scope);
    checkAccountKey(accountKey);
    const before = await readOnlineLocalArchive(scope);
    const pending = before.pending;
    if (expectedIntent && !equal(pending, expectedIntent)) fail();
    if (!pending) return 'idle';
    const guest = before.guestImport?.state === 'staged' ? before.guestImport : undefined;
    if (Boolean(guest) !== Boolean(verifyGuestReadback)) fail();
    const finish = await verifyPending(pending, scope, accountKey);
    const inspect = async () => {
        checkOnline(scope);
        const result = await transport.inspect(receiptQuery(pending), scope.csrfToken);
        checkCurrent(scope);
        return verifyResult(result, pending, scope);
    };
    let result = await inspect();
    if (result.outcome === 'recovery-only') return 'recovery-only';
    if (result.outcome === 'retryable') {
        // Another tab may already have resolved the durable record.
        if (!equal(await readOnlineLocalArchive(scope), before)) fail();
        checkOnline(scope);
        const bulk = transport.bulk;
        if (finish && !bulk) fail();
        try {
            const reply = finish && bulk
                ? await deliverBulk(pending, finish, scope, bulk)
                : await transport.commit(structuredClone(pending.batch), scope.csrfToken);
            result = verifyResult(reply, pending, scope);
            checkCurrent(scope);
        } catch {
            // A response can be lost after the write; never create a new ID.
            result = await inspect();
        }
    }
    if (result.outcome !== 'committed') return result.outcome === 'retryable' ? 'pending' : 'recovery-only';
    if (result.currentRevision !== result.committedRevision
        || (!sameScope(before, scope) && (!guest || before.recoveryGeneration !== scope.recoveryGeneration))) return 'refresh-required';
    const committedRevision = result.committedRevision;
    if (guest && verifyGuestReadback) await verifyGuestReadback(pending, committedRevision);
    await updateArchiveRecord<unknown>(scope.owner, raw => {
        checkCurrent(scope);
        const current = parseArchive(raw, scope.owner);
        if (!equal(current, before) || current.revision >= Number.MAX_SAFE_INTEGER) fail();
        const docs = new Map(current.documents.map(doc => [doc.path, doc]));
        for (const change of pending.changes) docs.set(change.path, { ...change, revision: committedRevision });
        const { pending: _pending, ...rest } = current;
        const closedWorkoutIds = closureLedger(current.closedWorkoutIds, pending.closedWorkoutIds);
        const draftAttempts = settleOnlineDraftAttempt(current.draftAttempts, pending, 'confirmed');
        const recoveryResolutions = confirmedRecoveryResolutions(current, pending, committedRevision);
        return parseArchive({ ...rest, serverRevision: committedRevision, revision: current.revision + 1,
            ...(draftAttempts ? { draftAttempts } : {}), ...(recoveryResolutions ? { recoveryResolutions } : {}),
            documents: [...docs.values()], ...(closedWorkoutIds.length ? { closedWorkoutIds } : {}),
            ...(guest ? { guestImport: { ...guest, state: 'complete',
                receiptScope: { sessionWitness: pending.batch.sessionWitness,
                    expectedFenceEpoch: pending.batch.expectedFenceEpoch,
                    expectedRecoveryGeneration: pending.batch.expectedRecoveryGeneration } },
                sessionWitness: scope.sessionWitness } : {}) }, scope.owner);
    });
    checkCurrent(scope);
    return 'acknowledged';
}


/** Fetch and AEAD-open every page at one revision. No partial read, stale
 * snapshot or pre-V6 archive can be installed by this candidate boundary. */
export async function readCompleteOnlineSnapshot(scope: Scope, accountKey: Uint8Array, transport: OnlineSessionRefreshTransport) {
    let after: string | null = null;
    let revision: number | null = null;
    let byteCount = 0;
    const documents: Array<z.infer<typeof localDocument>> = [];
    const ciphertextByPath = new Map<string, z.infer<typeof sealed>>();
    for (let index = 0; index < 1024; index++) {
        checkOnline(scope);
        const page = pageSchema.parse(await transport.page({ after, expectedRevision: revision, expectedRecoveryGeneration: scope.recoveryGeneration }, scope.csrfToken));
        checkCurrent(scope);
        if (page.uid !== scope.uid || page.consentRevision !== scope.consentRevision
            || page.fenceEpoch !== scope.fenceEpoch || page.recoveryGeneration !== scope.recoveryGeneration || (revision !== null && page.revision !== revision)
            || (after !== null && page.documents.length === 0)
            || (page.complete ? page.nextAfter !== null
                : page.documents.length !== 8 || page.nextAfter !== page.documents.at(-1)?.path)) fail();
        revision = page.revision;
        for (const item of page.documents) {
            if ((after !== null && item.path <= after) || item.revision > revision
                || ciphertextByPath.has(item.path)) fail();
            byteCount += new TextEncoder().encode(JSON.stringify(item.document)).byteLength;
            if (byteCount > MAX_ONLINE_CIPHERTEXT_BYTES) fail();
            const decoded = openOnlineCloudDocument(accountKey, scope.uid, item.path, item.document,
                item.revision, scope.consentRevision);
            validatedBusiness(item.path, decoded);
            documents.push({ path: item.path, revision: item.revision, business: decoded });
            ciphertextByPath.set(item.path, item.document);
            after = item.path;
        }
        if (page.complete) {
            if (documents.length && documents[0].path !== '') fail();
            return { revision, documents, ciphertextByPath };
        }
    }
    return fail();
}

/**
 * Refresh from the server, not from stale local business. A pending save of
 * the same session is quarantined when its receipt is not a commit. A replaced
 * session discards that unsent editor draft instead, after the receipt is
 * read: no recovery choice, no resend. An exact committed receipt permits
 * removal only alongside a fresh full snapshot; it never installs the old
 * batch as today's authoritative state. A receipt that cannot be read leaves
 * the draft untouched.
 */
export function refreshOnlineLocalArchive(scope: Scope, accountKey: Uint8Array, transport: OnlineSessionRefreshTransport,
    validateSnapshot: (snapshot: Pick<Archive, 'documents'>) => void) {
    return withOnlineSaveLock(scope, async (): Promise<'ready' | 'pending'> => {
        checkAccountKey(accountKey);
        const raw = await getArchiveRecord<unknown>(scope.owner);
        checkCurrent(scope);
        const before = raw === undefined ? undefined : parseArchive(raw, scope.owner);
        if (before && (before.guestImport?.state === 'staged' || before.consentRevision !== scope.consentRevision
            || before.fenceEpoch > scope.fenceEpoch || before.recoveryGeneration > scope.recoveryGeneration
            || before.revision >= Number.MAX_SAFE_INTEGER)) fail();
        const pending = before?.pending;
        const recovery = [...(before?.recovery ?? [])];
        let proof: ReturnType<typeof verifyResult> | undefined;
        if (pending) {
            await verifyPending(pending, scope, accountKey);
            if (pending.batch.expectedFenceEpoch === scope.fenceEpoch) {
                checkOnline(scope);
                proof = verifyResult(await transport.inspect(receiptQuery(pending), scope.csrfToken), pending, scope);
                checkCurrent(scope);
                if (proof.outcome === 'retryable') return 'pending';
            }
            const sessionReplaced = !!before && before.sessionWitness !== scope.sessionWitness;
            // The old session's editor draft is not a recovery choice once the
            // receipt shows it never committed. Same-session uncertainty still
            // keeps the encrypted preimage for an explicit decision.
            if (proof?.outcome !== 'committed' && !(sessionReplaced && proof)) {
                // The durable pending record and its preimages are read from
                // the same authenticated archive; the transaction below
                // requires that archive to remain unchanged until quarantine.
                if (!before) fail();
                const prior = new Map(before.documents.map(doc => [doc.path, doc]));
                const baseDocuments = pending.changes.map(({ path }) => {
                    const previous = prior.get(path);
                    return { path, previous: previous ? { revision: previous.revision, business: previous.business } : null };
                });
                recovery.push({ ...pending, baseDocuments });
            }
        }
        const snapshot = await readCompleteOnlineSnapshot(scope, accountKey, transport);
        validateSnapshot(snapshot);
        if (snapshot.revision < (before?.serverRevision ?? 0)
            || snapshot.revision < (proof?.currentRevision ?? 0)) fail();
        if (pending && proof?.outcome === 'committed') {
            for (const { path, document } of pending.batch.documents) {
                const actual = snapshot.ciphertextByPath.get(path);
                if (!actual || actual._sync.revision < proof.committedRevision
                    || (actual._sync.revision === proof.committedRevision && !equal(actual, document))) fail();
            }
        }
        const closedWorkoutIds = closureLedger(before?.closedWorkoutIds,
            proof?.outcome === 'committed' ? pending?.closedWorkoutIds : undefined);
        const recoveryResolutions = before && pending && proof?.outcome === 'committed'
            ? confirmedRecoveryResolutions(before, pending, proof.committedRevision) : before?.recoveryResolutions;
        const priorDraftAttempts = before?.draftAttempts ?? newOnlineDraftLedger();
        const settledAttempts = pending ? settleOnlineDraftAttempt(priorDraftAttempts, pending,
            proof?.outcome === 'committed' ? 'confirmed' : 'recovery') : priorDraftAttempts;
        // A Recovery generation can reuse a revision or a predecessor. The
        // old ledger is evidence, not proof that a device transaction aborted
        // or that its target is still safe to clear in the new generation.
        const draftAttempts = before && before.recoveryGeneration !== scope.recoveryGeneration && settledAttempts
            ? { ...settledAttempts, archiveId: newOnlineAttemptId() } : settledAttempts;
        const sessionReplaced = !!before && before.sessionWitness !== scope.sessionWitness;
        if (sessionReplaced && (!pending || proof)) {
            await discardUnsentDraftsOfReplacedSession({
                owner: scope.owner,
                consentRevision: scope.consentRevision,
                permitted: () => { checkCurrent(scope); return true; },
                dropAttemptId: proof?.outcome === 'committed' ? null : pending?.batch.batchId ?? null,
                keepAttemptId: proof?.outcome === 'committed' ? pending?.batch.batchId ?? null : null,
            });
        }
        await updateArchiveRecord<unknown>(scope.owner, currentRaw => {
            checkCurrent(scope);
            const current = currentRaw === undefined ? undefined : parseArchive(currentRaw, scope.owner);
            if (!equal(current, before)) fail();
            return parseArchive({
                version: 6, dataSchemaVersion: 1, syncProtocolVersion: 4, owner: scope.owner,
                sessionWitness: scope.sessionWitness, fenceEpoch: scope.fenceEpoch, consentRevision: scope.consentRevision,
                recoveryGeneration: scope.recoveryGeneration,
                revision: before ? before.revision + 1 : 0, serverRevision: snapshot.revision,
                documents: snapshot.documents, draftAttempts, ...(recovery.length ? { recovery } : {}),
                ...(recoveryResolutions ? { recoveryResolutions } : {}),
                ...(before?.guestImport ? { guestImport: before.guestImport } : {}),
                ...(closedWorkoutIds.length ? { closedWorkoutIds } : {}),
            }, scope.owner);
        });
        checkCurrent(scope);
        return 'ready';
    });
}


/** Reconstruct only from a complete, current archive; neither the recovery
 * copies nor the unconfirmed save can become a new session's editable base. */
export function onlineBusiness(archive: Pick<Archive, 'documents'>, legalConsent: LegalConsent, catalog: CachedGlobalCatalog): UserData {
    const documents = new Map(archive.documents.map(doc => [doc.path, doc.business]));
    const root = documents.get('');
    if (root && !equal(root.legalConsent, legalConsent)) fail();
    // Reject duplicate workout IDs across distinct month shards before Zod
    // can silently keep only the first entry.
    const historyIds = new Set<string>();
    for (const [path, doc] of documents) {
        if (!path.startsWith('history_months/')) continue;
        for (const id of Object.keys(doc)) {
            if (historyIds.has(id)) fail();
            historyIds.add(id);
        }
    }
    const empty = UserDataSchema.parse({ legalConsent }) as unknown as UserData;
    const data = applyRemoteDocuments(empty, documents, catalog);
    if (!equal(data.legalConsent, legalConsent)) fail();
    const projected = projectDocuments(data, catalog);
    for (const [path, doc] of documents) {
        // Catalog projection is allowed to recompute its effective view, but
        // persisted personal data must not disappear during reconstruction.
        if (findLossyNormalization(doc, projected.get(path) ?? {})) fail();
    }
    return data;
}

export async function readOnlineFitnessSnapshot(scope: Scope, legalConsent: LegalConsent, catalog: CachedGlobalCatalog) {
    checkOnline(scope);
    const archive = await readOnlineLocalArchive(scope);
    if (!sameScope(archive, scope) || archive.pending) fail();
    const data = onlineBusiness(archive, legalConsent, catalog);
    checkOnline(scope);
    const recoveryCount = recoveryPreviews(archive, data, catalog).filter(source => source.units.length > 0).length;
    return { data, revision: archive.serverRevision, recoveryCount };
}


/** Prepare an already switched Protocol 4 owner. The guest lifecycle lock
 * excludes old escrow/import staging during the first local installation.
 * No cloud activation or old writer is invoked by readiness. An unfinished
 * guest handoff belongs to its own recovery flow, even if the V4 server is
 * empty. Ordinary V6 refreshes need only the owner-specific save lock. */
export async function prepareOnlineFitnessArchive(
    scope: Scope, legalConsent: LegalConsent, catalog: CachedGlobalCatalog,
    accountKey: Uint8Array, transport: OnlineSessionTransport & OnlineSessionRefreshTransport,
    activateEmpty?: (assertPristineDevice: () => Promise<void>) => Promise<void>,
) {
    checkOnline(scope);
    const raw = await getArchiveRecord<unknown>(scope.owner);
    checkOnline(scope);
    // Only absence or a validated V6 record can enter the new account writer.
    // Do not reinterpret a surviving unsupported archive as an empty vault.
    const validateSnapshot = (snapshot: Pick<Archive, 'documents'>) => { onlineBusiness(snapshot, legalConsent, catalog); };
    let refreshed: 'ready' | 'pending';
    if (raw !== undefined) {
        // An existing V6 record alone is not proof that a guest transfer
        // finished. In particular a crash before staging can leave an empty
        // record and an escrow; generic readiness must never adopt that.
        const archive = parseArchive(raw, scope.owner);
        const escrow = await readGuestKindeAccountEscrow(scope.owner);
        checkOnline(scope);
        if (archive.guestImport) {
            if (!escrow || archive.guestImport.state === 'staged'
                || !matchesOnlineGuestSource(archive.guestImport, escrow)) fail();
            // A completed transfer may outlive the retired guest copy. A still
            // present archive must keep the original digest; absence is allowed
            // only after the complete/empty marker already exists.
            await assertGuestKindeTransferredSourceSettled(escrow.guestCiphertextDigest, scope.current);
        } else if (escrow) fail();
        refreshed = await refreshOnlineLocalArchive(scope, accountKey, transport, validateSnapshot);
    } else {
        refreshed = await withGuestLifecycleLock(async () => {
            checkOnline(scope);
            const current = await getArchiveRecord<unknown>(scope.owner);
            if (!equal(current, raw)) fail();
            const escrow = await readGuestKindeAccountEscrow(scope.owner);
            checkOnline(scope);
            if (escrow) fail();
            if (activateEmpty) {
                // A missing account envelope is not permission to consume a
                // surviving guest. Recheck under the lifecycle lock before
                // each activation request; ordinary readiness never imports.
                const assertPristineDevice = async () => {
                    checkOnline(scope);
                    if (await getArchiveRecord<unknown>(scope.owner) !== undefined
                        || await readGuestKindeAccountEscrow(scope.owner)
                        || await get<unknown>('logbook:v2:guest') !== undefined
                        || readBrowserValueStrict('logbook:v2:guest:kinde-transfer-intent') !== null) fail();
                    checkOnline(scope);
                };
                await activateEmpty(assertPristineDevice);
                checkOnline(scope);
            }
            return refreshOnlineLocalArchive(scope, accountKey, transport, validateSnapshot);
        });
    }
    if (refreshed === 'pending') {
        // Refresh can report pending only after an exact, retryable receipt
        // observation. Reconcile under the save lock; another tab may have
        // finished it meanwhile. Never create a replacement semantic intent.
        const outcome = await resumeOnlineLocalSave(scope, accountKey, transport);
        if (outcome === 'pending') return { kind: 'pending' as const };
        refreshed = await refreshOnlineLocalArchive(scope, accountKey, transport, validateSnapshot);
        if (refreshed === 'pending') return { kind: 'pending' as const };
    }
    const snapshot = await readOnlineFitnessSnapshot(scope, legalConsent, catalog);
    return { kind: 'ready' as const, snapshot };
}

/** A stale device draft cannot start or complete an ID already closed on
 * this device or in server history. The current server-active ID is still
 * authoritative. An ordinary
 * closure joins the ledger only with its exact ACK; uncommitted evidence
 * stays with the quarantined intent, not the next session's editable base. */
function workoutClosures(archive: Archive, current: UserData, operations: ReturnType<typeof normalizeDomainOperationBatch>) {
    const closed = new Set(archive.closedWorkoutIds ?? []);
    const historical = new Set((current.history ?? []).map(workout => requireBusinessId(workout.id, 'Allenamento storico')));
    const added = new Set<string>();
    let active = current.activeWorkout ? requireBusinessId(current.activeWorkout.id, 'Allenamento attivo') : null;
    const mark = (id: string) => { closed.add(id); added.add(id); };
    const cannotReopen = (id: string) => active !== id && (closed.has(id) || historical.has(id));
    for (const op of operations) {
        if (op.type === 'active-workout.set') {
            if (op.workout) {
                const id = requireBusinessId(op.workout.id, 'Allenamento attivo');
                if (op.deletedWorkoutId !== undefined || (active !== null && active !== id) || cannotReopen(id)) fail();
                active = id;
            } else {
                const id = op.deletedWorkoutId === undefined ? active : requireBusinessId(op.deletedWorkoutId, 'Allenamento eliminato');
                if (active !== null && id !== active) fail();
                if (id) mark(id);
                active = null;
            }
        } else if (op.type === 'workout.complete') {
            const id = requireBusinessId(op.workout.id, 'Allenamento completato');
            if ((active !== null && active !== id) || cannotReopen(id) || historical.has(id)) fail();
            mark(id);
            historical.add(id);
            active = null;
        } else if (op.type === 'history.upsert') {
            historical.add(requireBusinessId(op.workout.id, 'Allenamento storico'));
        }
    }
    return [...added];
}

export type OnlineFitnessWriteGuard = (current: Readonly<{
    owner: string; consentRevision: number; data: UserData;
}>, register?: RegisterOnlineDraftAttempt) => boolean;

/** Reuse the domain reducer and full root/month projection. No semantic
 * clocks, actor slots or auto-rebase: one CAS covers all affected documents,
 * including an empty shard when its last entry is removed or moved. */
export async function submitOnlineDomainOperations(
    scope: Scope, expectedRevision: number, operation: DomainOperationBatch,
    legalConsent: LegalConsent, catalog: CachedGlobalCatalog, accountKey: Uint8Array,
    transport: OnlineSessionTransport, beforeCommit?: OnlineFitnessWriteGuard,
): Promise<OnlineSaveOutcome> {
    checkOnline(scope);
    const operations = normalizeDomainOperationBatch(structuredClone(operation));
    if (operations.some(op => op.type === 'legal-consent.set')) fail();
    const archive = await readOnlineLocalArchive(scope);
    if (!sameScope(archive, scope) || archive.pending || archive.serverRevision !== expectedRevision) fail();
    const current = onlineBusiness(archive, legalConsent, catalog);
    const closedWorkoutIds = workoutClosures(archive, current, operations);
    const desired = applyDomainOperations(current, operations);
    const target = beforeCommit && onlineDraftTarget(operations);
    const value = target && readOnlineDraftTarget(desired, target);
    const effect = target && value !== null && value !== undefined
        ? { target, digest: await digest(canonical(sanitizeDocumentValues(value))) } : undefined;
    return commitOnlineProjectedSnapshot(scope, expectedRevision, archive, current, desired,
        legalConsent, catalog, accountKey, transport, closedWorkoutIds, beforeCommit, effect);
}

type OnlineSaveOutcome = 'unchanged' | 'acknowledged' | 'pending' | 'recovery-only' | 'acknowledged-refresh-required';

async function commitOnlineProjectedSnapshot(
    scope: Scope, expectedRevision: number, archive: Archive, current: UserData, desired: UserData,
    legalConsent: LegalConsent, catalog: CachedGlobalCatalog, accountKey: Uint8Array,
    transport: OnlineSessionTransport, closedWorkoutIds: readonly string[], beforeCommit?: OnlineFitnessWriteGuard,
    draftEffect?: OnlineDraftEffect, recoverySelection?: RecoverySelection,
): Promise<OnlineSaveOutcome> {
    if (!equal(desired.legalConsent, legalConsent)) fail();
    const before = projectDocuments(current, catalog);
    const after = projectDocuments(desired, catalog);
    const replacements: Change[] = [];
    for (const path of new Set([...before.keys(), ...after.keys()])) {
        const previous = before.get(path) ?? {};
        const next = after.get(path) ?? {};
        if (!equal(previous, next)) replacements.push({ path, business: next });
    }
    const guard = (register: RegisterOnlineDraftAttempt) => !beforeCommit || beforeCommit({
        owner: scope.owner, consentRevision: scope.consentRevision, data: structuredClone(current),
    }, register);
    if (!replacements.length) {
        if (!equal(current, desired)) fail();
        const ledger = closureLedger(archive.closedWorkoutIds, closedWorkoutIds);
        const ledgerChanged = ledger.length !== (archive.closedWorkoutIds?.length ?? 0);
        if (beforeCommit || ledgerChanged || recoverySelection) {
            // A draft's business witness must still match inside the local
            // transaction even for a no-op; unchanged is not a cloud ACK.
            await withOnlineSaveLock(scope, () => updateArchiveRecord<unknown>(scope.owner, raw => {
                checkOnline(scope);
                if (!equal(parseArchive(raw, scope.owner), archive)) fail();
                const attempt = prepareOnlineDraftAttempt(archive.draftAttempts, newOnlineAttemptId(), null, draftEffect);
                if (!guard(attempt.register)) fail();
                checkCurrent(scope);
                const draftAttempts = attempt.result();
                if (!ledgerChanged && draftAttempts === archive.draftAttempts && !recoverySelection) return raw;
                if (archive.revision >= Number.MAX_SAFE_INTEGER) fail();
                return parseArchive({ ...archive, revision: archive.revision + 1, closedWorkoutIds: ledger,
                    ...(draftAttempts ? { draftAttempts } : {}),
                    ...(recoverySelection ? { recoveryResolutions: [...(archive.recoveryResolutions ?? []), {
                        ...recoverySelection, result: { kind: 'unchanged', revision: expectedRevision },
                    }] } : {}) }, scope.owner);
            }));
            checkCurrent(scope);
        }
        return 'unchanged';
    }
    // A genuinely empty account needs its root/consent alongside the first
    // monthly change. Never split one domain action across cloud commits.
    if (!archive.documents.length && !replacements.some(doc => doc.path === '')) {
        const root = after.get('');
        if (!root) fail();
        replacements.unshift({ path: '', business: root });
    }
    if (replacements.length > MAX_ONLINE_DOCUMENTS) fail();
    const projected = new Map(archive.documents.map(doc => [doc.path, doc]));
    for (const change of replacements) projected.set(change.path, { ...change, revision: expectedRevision + 1 });
    const reconstructed = onlineBusiness({ documents: [...projected.values()] }, legalConsent, catalog);
    if (!equal(comparablePortableBusiness(reconstructed), comparablePortableBusiness(desired))) fail();
    // Hold the same owner lock across durable stage and delivery. A generic
    // refresh/resume in another tab cannot consume this intent or replace it
    // with an unrelated pending record before the originating caller sees ACK.
    return withOnlineSaveLock(scope, async () => {
        const intent = await stageOnlineLocalSave(scope, expectedRevision, replacements, accountKey,
            (record, register) => equal(record, archive) && guard(register), closedWorkoutIds, undefined, draftEffect, recoverySelection);
        try {
            const result = await resumeLocked(scope, accountKey, transport, undefined, intent);
            if (result === 'idle') fail();
            // The exact receipt is already verified. A newer head prevents
            // installing this image, not classifying its original commit.
            return result === 'refresh-required' ? 'acknowledged-refresh-required' : result;
        } catch (error) {
            if (!(error instanceof OnlineDeliveryUnavailableError)) throw error;
            checkCurrent(scope);
            // A timeout may conceal a successful D1 commit. Report only the
            // existence of this exact durable intent, never a cloud ACK, and
            // never infer that a different tab's pending write belongs to us.
            const saved = await readOnlineLocalArchive(scope);
            if (!equal(saved.pending, intent)) throw error;
            return 'pending';
        }
    });
}


/** Explicit portable-file replacement, not an ordinary domain operation.
 * Prove the complete business projection before creating any new intent.
 * History is keyed by ID in monthly shards; physical traversal order is not
 * a business field. All other arrays retain their order. */
export function comparablePortableBusiness(data: UserData) {
    const normalized = sanitizeDocumentValues(UserDataSchema.parse(data) as unknown as UserData);
    return { ...normalized, history: [...(normalized.history ?? [])].sort((a, b) =>
        String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0) };
}

async function submitOnlineSnapshot(
    scope: Scope, expectedRevision: number, previewBase: UserData, desiredInput: UserData,
    legalConsent: LegalConsent, catalog: CachedGlobalCatalog, accountKey: Uint8Array,
    transport: OnlineSessionTransport, recoverySelection?: RecoverySelection, expectedArchive?: Archive,
): Promise<OnlineSaveOutcome> {
    checkOnline(scope);
    const desired = sanitizeDocumentValues(structuredClone(desiredInput));
    const archive = await readOnlineLocalArchive(scope);
    if (!sameScope(archive, scope) || archive.pending || archive.serverRevision !== expectedRevision
        || (expectedArchive && !equal(archive, expectedArchive))) fail();
    const current = onlineBusiness(archive, legalConsent, catalog);
    if (!equal(current, previewBase) || !equal(desired.legalConsent, legalConsent)
        || desired.pendingConflicts !== undefined) fail();

    const normalized = UserDataSchema.parse(desired) as unknown as UserData;
    if (findLossyNormalization(desired, normalized)) fail();
    const target = projectDocuments(normalized, catalog);
    const documents = [...target].map(([path, business]) => ({
        path, business: validatedBusiness(path, business), revision: expectedRevision + 1,
    }));
    const replay = onlineBusiness({ ...archive, documents }, legalConsent, catalog);
    if (!equal(comparablePortableBusiness(replay), comparablePortableBusiness(normalized))) {
        throw new Error('Backup non rappresentabile senza perdita nell’archivio account. Conserva il file originale.');
    }
    const previousActive = current.activeWorkout?.id;
    const nextActive = normalized.activeWorkout?.id;
    const historical = new Set((normalized.history ?? []).map(workout => requireBusinessId(workout.id, 'Allenamento storico')));
    if (nextActive && (historical.has(nextActive) || (nextActive !== previousActive
        && ((archive.closedWorkoutIds ?? []).includes(nextActive)
            || (current.history ?? []).some(workout => workout.id === nextActive))))) {
        throw new Error('Il backup riaprirebbe un allenamento già chiuso. Conserva il file originale.');
    }
    // A restore may explicitly remove an active workout or old history.
    // Preserve closed identities so an existing device draft cannot revive it.
    const closed = new Set((current.history ?? []).map(workout => requireBusinessId(workout.id, 'Allenamento storico'))
        .filter(id => !historical.has(id)));
    if (previousActive && previousActive !== nextActive) closed.add(previousActive);
    const next = equal(comparablePortableBusiness(current), comparablePortableBusiness(normalized)) ? current : normalized;
    return commitOnlineProjectedSnapshot(scope, expectedRevision, archive, current, next,
        legalConsent, catalog, accountKey, transport, [...closed], () => true, undefined, recoverySelection);
}

export function submitOnlinePortableSnapshot(
    scope: Scope, expectedRevision: number, previewBase: UserData, desiredInput: UserData,
    legalConsent: LegalConsent, catalog: CachedGlobalCatalog, accountKey: Uint8Array, transport: OnlineSessionTransport,
) {
    return submitOnlineSnapshot(scope, expectedRevision, previewBase, desiredInput, legalConsent, catalog, accountKey, transport);
}


function confirmedRecoveryResolutions(archive: Archive, pending: Pending, revision: number) {
    if (!pending.recoverySelection) return archive.recoveryResolutions;
    return [...(archive.recoveryResolutions ?? []), {
        ...pending.recoverySelection, result: { kind: 'committed' as const, revision,
            batchId: pending.batch.batchId, requestHash: pending.requestHash },
    }];
}

type RecoveryPreview = {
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

function recoveryPreviews(archive: Archive, current: UserData, catalog: CachedGlobalCatalog): RecoveryPreview[] {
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

export async function submitOnlineRecoverySelection(scope: Scope, expectedRevision: number, preview: RecoveryPreview,
    choicesInput: unknown, legalConsent: LegalConsent, catalog: CachedGlobalCatalog,
    accountKey: Uint8Array, transport: OnlineSessionTransport) {
    const choices = recoveryChoicesSchema.parse(choicesInput);
    const observed = await previewOnlineRecovery(scope, expectedRevision, legalConsent, catalog, accountKey);
    const source = observed.sources.find(item => item.sourceId === preview.sourceId);
    if (!source || !equal(source, preview)) fail();
    const currentDocuments = projectDocuments(observed.current, catalog);
    const patched = applyRecoveryChoices(currentDocuments, source.units, choices);
    const selection = recoverySelectionSchema.parse({ sourceId: source.sourceId, sourceHash: source.sourceHash, choices });
    if (patched.size === currentDocuments.size && [...patched].every(([path, value]) => equal(value, currentDocuments.get(path)))) {
        // A keep-current choice or exact equivalent content must never
        // materialize a synthetic empty root or normalize unrelated data.
        return commitOnlineProjectedSnapshot(scope, expectedRevision, observed.archive, observed.current, observed.current,
            legalConsent, catalog, accountKey, transport, [], undefined, undefined, selection);
    }
    const documents = [...patched].map(([path, business]) => ({
        path, business: validatedBusiness(path, business), revision: expectedRevision + 1,
    }));
    const desired = onlineBusiness({ documents }, legalConsent, catalog);
    const projected = projectDocuments(desired, catalog);
    // Compare the entire reconstructed projection, including the untouched
    // values: tolerant normalization must not silently expand the selection.
    for (const path of new Set([...patched.keys(), ...projected.keys()])) {
        if (!equal(validatedBusiness(path, patched.get(path) ?? {}), validatedBusiness(path, projected.get(path) ?? {}))) fail();
    }
    return submitOnlineSnapshot(scope, expectedRevision, observed.current, desired, legalConsent, catalog,
        accountKey, transport, selection, observed.archive);
}

function onlineGuestGenerationCurrent(escrow: GuestKindeAccountEscrowRecord) {
    try {
        const vault = readVaultControl('guest');
        return isGuestKindeTransferHealthConsentClear()
            && readBrowserValueStrict(GUEST_SESSION_KEY) === escrow.handoff.guestGeneration
            && vault?.phase === 'active' && vault.epoch === escrow.handoff.vaultEpoch;
    } catch { return false; }
}

function onlineGuestSource(escrow: GuestKindeAccountEscrowRecord): GuestSource {
    return { intentId: escrow.handoff.intentId, sourceDigest: escrow.handoff.sourceDigest,
        guestGeneration: escrow.handoff.guestGeneration, guestCiphertextDigest: escrow.guestCiphertextDigest };
}
function matchesOnlineGuestSource(marker: GuestImport, escrow: GuestKindeAccountEscrowRecord) {
    const source = onlineGuestSource(escrow);
    return marker.intentId === source.intentId && marker.sourceDigest === source.sourceDigest
        && marker.guestGeneration === source.guestGeneration && marker.guestCiphertextDigest === source.guestCiphertextDigest;
}

type OnlineGuestLocalAdmission = 'absent' | 'escrow-present' | 'account-import-complete'
    | 'account-no-import-required' | 'guest-source-changed';

/** Local hint only. The realm still verifies cloud readiness. A stable
 * changed source can request a read-only proof, never admit the account. */
export async function inspectOnlineGuestLocalAdmission(expected: {
    owner: string; consentRevision: number; fenceEpoch: number; current: () => boolean;
}): Promise<OnlineGuestLocalAdmission> {
    const { owner, current } = expected;
    if (!current()) fail();
    const raw = await getArchiveRecord<unknown>(owner);
    const archive = raw === undefined ? undefined : parseArchive(raw, owner);
    if (archive && (archive.consentRevision !== expected.consentRevision || archive.fenceEpoch > expected.fenceEpoch)) fail();
    const escrow = await readGuestKindeAccountEscrow(owner);
    if (!current()) fail();
    const marker = archive?.guestImport;
    let state: OnlineGuestLocalAdmission;
    if (!escrow) {
        if (marker) fail();
        state = 'absent';
    } else {
        if (escrow.handoff.consentRevision !== expected.consentRevision
            || escrow.handoff.fenceEpoch > expected.fenceEpoch) fail();
        if (!marker) state = 'escrow-present';
        else {
            if (!matchesOnlineGuestSource(marker, escrow)) fail();
            if (marker.state === 'staged') {
                if (!onlineGuestGenerationCurrent(escrow)) fail();
                const source = await inspectGuestKindeSourceCiphertextStatus(escrow.guestCiphertextDigest,
                    () => current() && onlineGuestGenerationCurrent(escrow));
                if (source !== 'intact') fail();
                state = 'escrow-present';
            } else {
                const source = await inspectGuestKindeSourceCiphertextStatus(escrow.guestCiphertextDigest, current);
                state = source === 'changed-requires-new-choice' ? 'guest-source-changed'
                    : marker.state === 'empty' ? 'account-no-import-required' : 'account-import-complete';
            }
        }
    }
    if (!equal(await getArchiveRecord<unknown>(owner), raw)
        || !equal(await readGuestKindeAccountEscrow(owner), escrow) || !current()) fail();
    return state;
}

/** A staged transfer requires an exact head or a pristine destination.
 * A finalized transfer already proved its original readback: independently
 * recheck the same historical receipt and the current authenticated head. */
export async function inspectOnlineGuestTransferReadback(scope: Scope, escrow: GuestKindeAccountEscrowRecord,
    accountKey: Uint8Array, transport: OnlineSessionRefreshTransport) {
    checkOnline(scope);
    if (escrow.uid !== scope.uid
        || escrow.handoff.consentRevision !== scope.consentRevision || escrow.handoff.fenceEpoch !== scope.fenceEpoch) fail();
    const raw = await getArchiveRecord<unknown>(scope.owner);
    const archive = parseOnlineRecoveryArchive(raw, scope);
    const marker = archive.guestImport;
    if (!marker || !matchesOnlineGuestSource(marker, escrow) || archive.recoveryGeneration !== scope.recoveryGeneration
        || archive.fenceEpoch !== scope.fenceEpoch) fail();
    const staged = marker.state === 'staged';
    if (staged && !onlineGuestGenerationCurrent(escrow)) fail();
    const assertUnchanged = async () => {
        if (!equal(await getArchiveRecord<unknown>(scope.owner), raw)
            || !equal(await readGuestKindeAccountEscrow(scope.owner), escrow)
            || (staged && !onlineGuestGenerationCurrent(escrow))) fail();
        // Readback proves the original receipt. A later guest edit is recovered
        // separately; retirement after completion may also leave the copy absent.
        checkOnline(scope);
    };
    const pending = archive.pending;
    if (marker.state === 'empty') {
        if (pending || archive.serverRevision !== 1) fail();
        const cloud = await readCompleteOnlineSnapshot(scope, accountKey, transport);
        if (cloud.revision !== 1 || cloud.documents.length) fail();
        const latest = await readCompleteOnlineSnapshot(scope, accountKey, transport);
        if (latest.revision !== 1 || latest.documents.length) fail();
        await assertUnchanged();
        return;
    }
    let query: ReceiptQuery;
    if (marker.state === 'staged' && pending) {
        await verifyPending(pending, scope, accountKey);
        query = receiptQuery(pending);
    } else if (marker.state === 'complete' && !pending && marker.receiptScope) {
        query = { ...marker.receiptScope, batchId: marker.batchId, requestHash: marker.requestHash,
            expectedRevision: marker.targetRevision - 1, consentRevision: archive.consentRevision };
    } else fail();

    const proof = verifyReceipt(await transport.inspect(query, scope.csrfToken), query, scope);
    const cloud = await readCompleteOnlineSnapshot(scope, accountKey, transport);
    if (proof.currentRevision !== cloud.revision || cloud.revision < archive.serverRevision) fail();
    if (marker.state === 'complete') {
        if (proof.outcome !== 'committed' || proof.committedRevision !== marker.targetRevision
            || (cloud.revision === marker.targetRevision && cloud.documents.length !== marker.documentCount)) fail();
    } else if (proof.outcome === 'committed') {
        if (!pending || cloud.revision !== proof.committedRevision || cloud.documents.length !== pending.batch.documents.length
            || pending.batch.documents.some(entry => !equal(cloud.ciphertextByPath.get(entry.path), entry.document))) fail();
    } else if (cloud.revision !== 1 || cloud.documents.length) fail();

    const latest = verifyReceipt(await transport.inspect(query, scope.csrfToken), query, scope);
    if (!equal(proof, latest)) fail();
    await assertUnchanged();
}

export type OnlineGuestRestartWitness = Readonly<{ batchId: string; requestHash: string; sessionWitness: string; recoveryGeneration: number }>;

export type OnlineGuestImportOutcome =
    | { kind: 'account-import-finalized-guest-preserved'; documentCount: number }
    | { kind: 'account-no-import-required' }
    | { kind: 'receipt-recovery-required' }
    | { kind: 'replacement-confirmation-required'; witness: OnlineGuestRestartWitness };

/** A guest transfer is an explicit new-account import, never ordinary
 * readiness or a way to merge a guest into an existing diary. The caller
 * independently proves the OAuth admission and account consent. The
 * original escrow/source and guest lifecycle lock cover staging, retry and
 * the complete readback; a lost response leaves the same V6 intent intact.
 * Retirement of the transferred guest copy is a separate post-readback step.
 * Escrow remains the historical account proof. */
export function runOnlineGuestImport(
    scope: Scope, legalConsent: LegalConsent, catalog: CachedGlobalCatalog,
    accountKey: Uint8Array, transport: OnlineSessionTransport & OnlineSessionRefreshTransport,
    authorizeAdmission: (intentId: string) => Promise<void>,
    prepareDestination: (scope: Scope, assertSource: () => Promise<void>) => Promise<void>,
    restart?: OnlineGuestRestartWitness,
): Promise<OnlineGuestImportOutcome> {
    return withGuestLifecycleLock(async () => {
        checkOnline(scope);
        checkAccountKey(accountKey);
        if (scope.consentRevision !== 1) fail();
        const escrow = await readGuestKindeAccountEscrow(scope.owner);
        if (!escrow || escrow.uid !== scope.uid || escrow.handoff.fenceEpoch !== scope.fenceEpoch
            || escrow.handoff.consentRevision !== scope.consentRevision) fail();
        const guestScope: Scope = { ...scope, current: () => scope.current() && onlineGuestGenerationCurrent(escrow) };
        const assertLiveSource = async () => {
            checkOnline(guestScope);
            if (!equal(await readGuestKindeAccountEscrow(scope.owner), escrow)) fail();
            await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, guestScope.current);
            checkOnline(guestScope);
        };
        const assertSettledSource = async () => {
            checkOnline(scope);
            if (!equal(await readGuestKindeAccountEscrow(scope.owner), escrow)) fail();
            await assertGuestKindeTransferredSourceSettled(escrow.guestCiphertextDigest, scope.current);
            checkOnline(scope);
        };
        await authorizeAdmission(escrow.handoff.intentId);
        let raw = await getArchiveRecord<unknown>(scope.owner);
        const historical = raw !== undefined && (() => {
            const existing = parseArchive(raw, scope.owner);
            return existing.guestImport?.state === 'complete' || existing.guestImport?.state === 'empty';
        })();
        const assertSource = historical ? assertSettledSource : assertLiveSource;
        await assertSource();
        // Recheck the frozen source before every actual network write. A
        // late denial after a committed write preserves the pending receipt
        // evidence instead of pretending that the transfer was finalized.
        const guarded: OnlineSessionTransport & OnlineSessionRefreshTransport = {
            inspect: async (query, csrf) => { await assertSource(); return transport.inspect(query, csrf); },
            page: async (query, csrf) => { await assertSource(); return transport.page(query, csrf); },
            commit: async (batch, csrf) => { await assertSource(); return transport.commit(batch, csrf); },
            ...(transport.bulk ? { bulk: async (input: BulkStage | BulkFinish, csrf: string) => {
                await assertSource(); return transport.bulk!(input, csrf);
            } } : {}),
        };
        checkOnline(historical ? scope : guestScope);
        if (raw === undefined) {
            await prepareDestination(guestScope, assertLiveSource);
            await assertLiveSource();
            // Verified activation of a genuinely pristine destination advances 0→1.
            // A cleared or previously used destination is not pristine.
            const remote = await readCompleteOnlineSnapshot(guestScope, accountKey, guarded);
            if (remote.revision !== 1 || remote.documents.length) fail();
            await assertLiveSource();
            await updateArchiveRecord<unknown>(scope.owner, current => {
                checkOnline(guestScope);
                if (current !== undefined) fail();
                return parseArchive({ version: 6, dataSchemaVersion: 1, syncProtocolVersion: 4, owner: scope.owner,
                    sessionWitness: scope.sessionWitness, fenceEpoch: scope.fenceEpoch,
                    consentRevision: scope.consentRevision, recoveryGeneration: scope.recoveryGeneration,
                    revision: 0, serverRevision: 1, documents: [], draftAttempts: newOnlineDraftLedger() }, scope.owner);
            });
            raw = await getArchiveRecord<unknown>(scope.owner);
        }
        let archive = parseArchive(raw, scope.owner);
        if (archive.fenceEpoch !== scope.fenceEpoch || archive.consentRevision !== scope.consentRevision
            || archive.recoveryGeneration !== scope.recoveryGeneration
            || archive.recovery?.length) fail();
        const source = onlineGuestSource(escrow);
        if (archive.guestImport && !matchesOnlineGuestSource(archive.guestImport, escrow)) fail();
        if (archive.guestImport?.state === 'empty') {
            await assertSource();
            return { kind: 'account-no-import-required' };
        }
        if (archive.guestImport?.state === 'complete') {
            await assertSource();
            // The marker is written only after an exact receipt + full
            // readback. Later fitness edits do not invalidate that history.
            return { kind: 'account-import-finalized-guest-preserved',
                documentCount: archive.guestImport.documentCount };
        }
        const desired = sanitizeDocumentValues(UserDataSchema.parse({ ...escrow.data, legalConsent }) as unknown as UserData);
        if (findLossyNormalization(escrow.data, desired) || desired.activeWorkout
            || desired.pendingConflicts !== undefined || !equal(desired.legalConsent, legalConsent)) fail();
        const projection = projectDocuments(desired, catalog);
        const replacements = [...projection].map(([path, business]) => ({ path, business: validatedBusiness(path, business) }));
        const replay = onlineBusiness({ ...archive, documents: replacements.map(doc => ({ ...doc, revision: 2 })) }, legalConsent, catalog);
        if (!equal(comparablePortableBusiness(replay), comparablePortableBusiness(desired))) fail();

        if (!archive.guestImport) {
            if (restart) fail();
            if (archive.pending || archive.documents.length || archive.serverRevision !== 1) fail();
            // The first local install may have crashed before staging. A new
            // explicit admission can start only with a fresh pristine scan;
            // it cannot retry a durable intent from the previous session.
            const remote = await readCompleteOnlineSnapshot(guestScope, accountKey, guarded);
            if (remote.revision !== 1 || remote.documents.length) fail();
            await assertSource();
            if (!sameScope(archive, scope)) {
                const before = archive;
                await updateArchiveRecord<unknown>(scope.owner, current => {
                    checkOnline(guestScope);
                    if (!equal(parseArchive(current, scope.owner), before)
                        || before.revision >= Number.MAX_SAFE_INTEGER) fail();
                    return parseArchive({ ...before, sessionWitness: scope.sessionWitness, revision: before.revision + 1 }, scope.owner);
                });
                archive = await readOnlineLocalArchive(guestScope);
            }
            if (!hasUserData(escrow.data) && equal(comparablePortableBusiness(desired),
                comparablePortableBusiness(onlineBusiness(archive, legalConsent, catalog)))) {
                // A registration with no business needs no synthetic cloud
                // receipt. Persist only the verified no-import marker.
                await updateArchiveRecord<unknown>(scope.owner, current => {
                    checkOnline(guestScope);
                    if (!equal(parseArchive(current, scope.owner), archive)
                        || archive.revision >= Number.MAX_SAFE_INTEGER) fail();
                    return parseArchive({ ...archive, guestImport: { ...source, state: 'empty' }, revision: archive.revision + 1 }, scope.owner);
                });
                await assertSource();
                return { kind: 'account-no-import-required' };
            }
            await stageOnlineLocalSave(guestScope, 1, replacements, accountKey,
                current => equal(current, archive), [], source);
        } else {
            // Only the original immutable intent is eligible for retry.
            // Reprojection is an independent equivalence oracle, not a way
            // to create new ciphertext or a new ID after a lost response.
            if (!archive.pending || archive.guestImport.state !== 'staged'
                || archive.pending.changes.length !== replacements.length
                || replacements.some(entry => !archive.pending!.changes.some(doc =>
                    doc.path === entry.path && equal(doc.business, entry.business)))) fail();
        }
        try {
            const outcome = await withOnlineSaveLock(guestScope, async () => {
                const before = await readOnlineLocalArchive(guestScope);
                const pending = before.pending;
                if (!pending || before.guestImport?.state !== 'staged'
                    || !matchesOnlineGuestSource(before.guestImport, escrow)) fail();
                let expectedIntent = pending;
                if (before.sessionWitness !== scope.sessionWitness) {
                    // A replaced session may prove the old receipt, but must
                    // never deliver that old batch. A new explicit decision
                    // is offered only for a still-pristine destination.
                    await verifyPending(pending, guestScope, accountKey);
                    const proof = verifyResult(await guarded.inspect(receiptQuery(pending), scope.csrfToken), pending, guestScope);
                    if (proof.outcome !== 'committed') {
                        if (proof.outcome !== 'recovery-only' || proof.currentRevision !== 1) return 'recovery-only' as const;
                        const remote = await readCompleteOnlineSnapshot(guestScope, accountKey, guarded);
                        if (remote.revision !== 1 || remote.documents.length) fail();
                        const witness: OnlineGuestRestartWitness = {
                            batchId: pending.batch.batchId, requestHash: pending.requestHash,
                            sessionWitness: scope.sessionWitness, recoveryGeneration: scope.recoveryGeneration,
                        };
                        await assertSource();
                        if (!restart) return { kind: 'replacement-confirmation-required' as const, witness };
                        if (!equal(restart, witness)) fail();
                        await authorizeAdmission(escrow.handoff.intentId);
                        await assertSource();
                        // Preserve the exact abandoned ciphertext and hash,
                        // then stage ONE new intent under the replacement
                        // session. The server CAS still owns publication.
                        expectedIntent = await stageOnlineLocalSave(guestScope, 1, replacements, accountKey,
                            current => equal(current, before), [], source, undefined, undefined, pending);
                    }
                } else if (restart) fail();
                return resumeLocked(guestScope, accountKey, guarded, async (intent, revision) => {
                    const remote = await readCompleteOnlineSnapshot(guestScope, accountKey, guarded);
                    if (remote.revision !== revision || remote.documents.length !== intent.batch.documents.length
                        || intent.batch.documents.some(entry => !equal(remote.ciphertextByPath.get(entry.path), entry.document))) fail();
                    await assertSource();
                }, expectedIntent);
            });
            if (typeof outcome === 'object') return outcome;
            if (outcome !== 'acknowledged') return { kind: 'receipt-recovery-required' };
        } catch (error) {
            if (!(error instanceof OnlineDeliveryUnavailableError)) throw error;
            return { kind: 'receipt-recovery-required' };
        }
        await assertSource();
        const finished = await readOnlineLocalArchive(guestScope);
        if (finished.guestImport?.state !== 'complete' || !matchesOnlineGuestSource(finished.guestImport, escrow)
            || finished.pending || finished.serverRevision !== 2) fail();
        return { kind: 'account-import-finalized-guest-preserved', documentCount: finished.documents.length };
    });
}
