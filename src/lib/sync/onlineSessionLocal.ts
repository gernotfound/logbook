/** Archivio locale V6 dell'account: formato, validazione, ambito della sessione
 * e letture. Consegna, rilettura dal cloud, salvataggi e passaggio ospite
 * vivono nei moduli `onlineSession*` e `onlineGuestImport`. */
import { z } from 'zod';
import { KindeCandidateBoundaryError, captureKindeCandidateSessionFence } from '../auth/kindeCandidateClient';
import { userOwner } from './owner';
import { isKindeAccountLocalFitnessClear } from './kindeOwnerLocalFitnessFence';
import { requireUnlockedLocalKey } from './secureArchiveSession';
import {
    getArchiveRecord, openArchiveRecord, readArchiveCiphertext, writeArchiveRecord, LocalArchiveChangedError,
} from './secureArchiveRepository';
import { normalizeRemote } from './cloudMergeEngine';
import { assertCloudBusinessPreserved } from './cloudBusinessIntegrity';
import { checkDocSize, calculateDocSizeBytes } from '../checkDocSize';
import type { DocumentData } from './documentProjection';
import { normalizeBusinessId } from '../businessIdentity';
import type { GuestKindeAccountEscrowRecord } from './guestKindeAccountEscrowRecord';
import { onlineDraftLedgerSchema } from './onlineDraftAttempt';

export const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const path = z.string().regex(/^(?:(?:history_months|nutrition_months)\/[0-9]{4}-(?:0[1-9]|1[0-2]))?$/);
export const int = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const positive = int.min(1);
export const generation = positive.refine(value => value % 2 === 1);
const business = z.custom<DocumentData>(value => value !== null && typeof value === 'object'
    && Object.getPrototypeOf(value) === Object.prototype);
/** Edit times by piece of data, see lastWriteMerge. Absent in older documents. */
const edits = z.record(z.string(), positive);
export const change = z.strictObject({ path, business, edits: edits.optional() });
export const localDocument = change.extend({ revision: positive });
export const sealed = z.strictObject({
    _schemaVersion: z.literal(1),
    _sync: z.strictObject({ protocolVersion: z.literal(4), revision: positive, consentRevision: generation }),
    _sealed: z.strictObject({
        format: z.literal('thelogbook-cloud-document'), version: z.literal(2),
        nonce: z.string().regex(/^[A-Za-z0-9_-]{32}$/),
        ciphertext: z.string().min(22).max(950_000).regex(/^[A-Za-z0-9_-]+$/),
    }),
});
export const MAX_ONLINE_DOCUMENTS = 8192;
export const MAX_ONLINE_CIPHERTEXT_BYTES = 64 * 1024 * 1024;
export const WIRE_BATCH_DOCUMENTS = 8;
// Read pages are independent of the 8-document write batch. 16 keeps a
// worst-case LIMIT 17 page of 950_000-byte documents under D1's 50 MB
// result cap and leaves Worker memory headroom, while halving scan trips.
export const ONLINE_SESSION_PAGE_SIZE = 16;
export const ONLINE_SESSION_PAGE_RESPONSE_BYTES = ONLINE_SESSION_PAGE_SIZE * 950_000 + 16_384;
export const batchSchema = z.strictObject({
    batchId: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
    sessionWitness: hash, expectedRevision: int.max(Number.MAX_SAFE_INTEGER - 1), expectedRecoveryGeneration: positive,
    expectedFenceEpoch: positive, consentRevision: generation,
    documents: z.array(z.strictObject({ path, document: sealed })).min(1).max(MAX_ONLINE_DOCUMENTS),
});
export const closureIdsSchema = z.array(z.string().refine(id => normalizeBusinessId(id) === id))
    .refine(ids => new Set(ids).size === ids.length);
const pendingSchema = z.strictObject({
    batch: batchSchema, requestHash: hash, changes: z.array(change).min(1).max(MAX_ONLINE_DOCUMENTS),
    closedWorkoutIds: closureIdsSchema.optional(),
    // Server time at which the user wrote it, not when it reaches the server.
    writtenAt: positive,
});
// A save the server did not accept waits here for the automatic merge with
// the verified server state. The preimages tell what this device changed.
const unsentSchema = z.strictObject({
    writtenAt: positive, changes: z.array(change).min(1).max(MAX_ONLINE_DOCUMENTS),
    baseDocuments: z.array(z.strictObject({ path, previous: localDocument.omit({ path: true }).nullable() })).min(1).max(MAX_ONLINE_DOCUMENTS),
    closedWorkoutIds: closureIdsSchema.optional(),
});
export const guestSourceSchema = z.strictObject({
    intentId: z.string().regex(/^[a-f0-9]{32}$/), sourceDigest: hash,
    guestGeneration: z.string().regex(/^[a-f0-9]{32}$/), guestCiphertextDigest: hash,
});
export const guestBatchSchema = guestSourceSchema.extend({
    state: z.enum(['staged', 'complete']), batchId: batchSchema.shape.batchId,
    requestHash: hash, targetRevision: z.literal(2), documentCount: positive.max(MAX_ONLINE_DOCUMENTS),
    receiptScope: batchSchema.pick({ sessionWitness: true, expectedFenceEpoch: true, expectedRecoveryGeneration: true }).optional(),
    // Until the transfer completes, superseded P4 guest attempts retain their
    // exact sealed batch and hash. The frozen escrow holds the same business data.
    priorAttempts: z.array(pendingSchema.pick({ batch: true, requestHash: true })).optional(),
});
const guestImportSchema = z.union([guestBatchSchema, guestSourceSchema.extend({ state: z.literal('empty') })]);
export type GuestSource = z.infer<typeof guestSourceSchema>;
type GuestImport = z.infer<typeof guestImportSchema>;
const archiveSchema = z.strictObject({
    version: z.literal(6), dataSchemaVersion: z.literal(1), syncProtocolVersion: z.literal(4),
    owner: z.string(), sessionWitness: hash, fenceEpoch: positive, consentRevision: generation, recoveryGeneration: positive,
    revision: int, serverRevision: int, documents: z.array(localDocument),
    pending: pendingSchema.optional(), unsent: unsentSchema.optional(),
    guestImport: guestImportSchema.optional(),
    draftAttempts: onlineDraftLedgerSchema.optional(),
    closedWorkoutIds: closureIdsSchema.optional(),
});
export type Batch = z.infer<typeof batchSchema>;
export type Pending = z.infer<typeof pendingSchema>;
export type Archive = z.infer<typeof archiveSchema>;
export type Change = z.infer<typeof change>;
type Principal = { uid: string; fenceEpoch: number; healthConsentRevision: number; recoveryGeneration: number };
export type ReceiptQuery = Omit<Batch, 'documents'> & { requestHash: string };
export type BulkFinish = Omit<Batch, 'documents'> & { phase: 'finish'; manifest: Array<{ path: string; hash: string }> };
export type BulkStage = ReceiptQuery & { phase: 'stage'; start: boolean; documentCount: number; documents: Batch['documents'] };
export type OnlineSessionScope = Readonly<{
    owner: string; uid: string; sessionWitness: string; fenceEpoch: number; consentRevision: number; recoveryGeneration: number;
    csrfToken: string; current: () => boolean; online: () => boolean; serverNow: () => number;
}>;
export type Scope = OnlineSessionScope;
export type OnlineSessionTransport = {
    inspect: (query: ReceiptQuery, csrfToken: string) => Promise<unknown>;
    commit: (batch: Batch, csrfToken: string) => Promise<unknown>;
    bulk?: (input: BulkStage | BulkFinish, csrfToken: string) => Promise<unknown>;
};
type PageQuery = { after: string | null; expectedRevision: number | null; expectedRecoveryGeneration: number };
export type OnlineSessionRefreshTransport = Pick<OnlineSessionTransport, 'inspect'> & {
    page: (query: PageQuery, csrfToken: string) => Promise<unknown>;
};

/** Only transport loss or a retryable HTTP refusal is delivery uncertainty.
 * Invalid proofs and terminal denials must not be turned into save success. */
export class OnlineDeliveryUnavailableError extends KindeCandidateBoundaryError {
    constructor(status = 0) {
        super(status);
        this.name = 'OnlineDeliveryUnavailableError';
    }
}

export function fail(): never {
    throw new Error('Salvataggio account non verificato: copia locale preservata.');
}
export function checkAccountKey(key: Uint8Array) {
    if (!(key instanceof Uint8Array) || key.length !== 32) fail();
}
export function checkCurrent(scope: Scope) {
    if (!scope.current()) fail();
}
export function checkOnline(scope: Scope) {
    checkCurrent(scope);
    if (!scope.online()) throw new OnlineDeliveryUnavailableError();
}
export function sameScope(archive: Archive, scope: Scope) {
    return archive.owner === scope.owner && archive.consentRevision === scope.consentRevision
        && archive.fenceEpoch === scope.fenceEpoch && archive.sessionWitness === scope.sessionWitness
        && archive.recoveryGeneration === scope.recoveryGeneration;
}
export function uniquePaths(values: ReadonlyArray<{ path: string }>) {
    return new Set(values.map(value => value.path)).size === values.length;
}
export function canonical(value: unknown): string {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
    if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
        const record = value as Record<string, unknown>;
        return '{' + Object.keys(record).sort().map(key => JSON.stringify(key) + ':' + canonical(record[key])).join(',') + '}';
    }
    return fail();
}
export async function digest(text: string) {
    const bytes = new TextEncoder().encode(text);
    try {
        const result = await crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(result), value => value.toString(16).padStart(2, '0')).join('');
    } finally { bytes.fill(0); }
}

export function validatedBusiness(path: string, value: DocumentData) {
    canonical(value);
    const normalized = normalizeRemote(path, value);
    assertCloudBusinessPreserved(path, value, normalized);
    return normalized;
}

/** Business copies already validated for their path. They are never edited in
 * place, so the same object carried into the next image needs no new check. */
const validatedPaths = new WeakMap<DocumentData, string>();
function requireValidBusiness(path: string, business: DocumentData) {
    if (validatedPaths.get(business) === path) return;
    validatedBusiness(path, business);
    validatedPaths.set(business, path);
}

export function parseArchive(raw: unknown, owner: string): Archive {
    const archive = archiveSchema.parse(raw);
    if (archive.owner !== owner || !uniquePaths(archive.documents)
        || archive.documents.some(doc => doc.revision > archive.serverRevision)
        || (archive.documents.length > 0 && !archive.documents.some(doc => doc.path === ''))) fail();
    // The local vault authenticates these business copies independently of the
    // ADK. Reject loss or malformed data rather than treating it as empty.
    for (const doc of archive.documents) requireValidBusiness(doc.path, doc.business);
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
                || pending.batch.documents.length !== guest.documentCount || guest.receiptScope || archive.unsent) fail();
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
    const unsent = archive.unsent;
    if (unsent) {
        const changed = new Set(unsent.changes.map(entry => entry.path));
        if (pending || !uniquePaths(unsent.changes) || !uniquePaths(unsent.baseDocuments)
            || unsent.baseDocuments.length !== changed.size || unsent.baseDocuments.some(entry => !changed.has(entry.path))) fail();
        for (const { path, business } of unsent.changes) validatedBusiness(path, business);
        for (const { path, previous } of unsent.baseDocuments) if (previous) validatedBusiness(path, previous.business);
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
    for (const doc of changes) requireValidBusiness(doc.path, doc.business);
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
    serverNow: () => number = Date.now,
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
        csrfToken: fence.csrfToken, current, online, serverNow });
}

// Internal recovery read, not UI readiness. The V6 archive uses the existing
// owner archive key; the guest readers reject it. A replaced session must
// refresh before business display or staging.
/** Read-only evidence may belong to a superseded session, but never a
 * different owner/consent generation or an unrecognizable format. */
export function parseOnlineRecoveryArchive(raw: unknown, scope: Scope): Archive {
    const archive = parseArchive(raw, scope.owner);
    requireRecoverableArchive(archive, scope);
    return archive;
}

export function requireRecoverableArchive(archive: Archive, scope: Scope) {
    if (archive.consentRevision !== scope.consentRevision || archive.fenceEpoch > scope.fenceEpoch
        || archive.recoveryGeneration > scope.recoveryGeneration) fail();
}

/** Archive already decrypted and validated, bound to the ciphertext that
 * authenticated it. Reuse is valid only while that ciphertext is unchanged. */
export type OpenedOnlineArchive = Readonly<{ archive: Archive; ciphertext: string }>;

/** The copy last opened or written by one verified operation. It disappears
 * with its scope and never answers for another session or owner. */
const openedByScope = new WeakMap<Scope, OpenedOnlineArchive>();

/** Every call reads IndexedDB and the vault again. Only a ciphertext other
 * than the one this scope already authenticated is decrypted and validated.
 * Fence, Recovery and pending intents remain the caller's check. */
export async function observeOnlineLocalArchive(scope: Scope): Promise<OpenedOnlineArchive | undefined> {
    const known = openedByScope.get(scope);
    if (known && await readArchiveCiphertext(scope.owner) === known.ciphertext) return known;
    const record = await openArchiveRecord<unknown>(scope.owner);
    if (!record) return undefined;
    const opened = { archive: parseArchive(record.value, scope.owner), ciphertext: record.ciphertext };
    openedByScope.set(scope, opened);
    return opened;
}

export async function openOnlineLocalArchive(scope: Scope): Promise<OpenedOnlineArchive> {
    checkCurrent(scope);
    const opened = await observeOnlineLocalArchive(scope);
    checkCurrent(scope);
    if (!opened || opened.archive.consentRevision !== scope.consentRevision
        || opened.archive.fenceEpoch !== scope.fenceEpoch) fail();
    return opened;
}

export async function readOnlineLocalArchive(scope: Scope): Promise<Archive> {
    return (await openOnlineLocalArchive(scope)).archive;
}

/** First open decrypts and validates. Later steps in the same locked
 * operation reuse that copy only if the IndexedDB ciphertext is unchanged. */
export async function reuseOrOpenOnlineLocalArchive(
    scope: Scope, opened?: OpenedOnlineArchive,
): Promise<OpenedOnlineArchive> {
    if (!opened) return openOnlineLocalArchive(scope);
    checkCurrent(scope);
    const ciphertext = await readArchiveCiphertext(scope.owner);
    checkCurrent(scope);
    if (ciphertext !== opened.ciphertext) fail();
    return opened;
}

export async function updateOpenedOnlineArchive(
    scope: Scope, opened: OpenedOnlineArchive, transform: (archive: Archive) => Archive,
): Promise<OpenedOnlineArchive> {
    const { consentRevision, fenceEpoch } = opened.archive;
    if (consentRevision !== scope.consentRevision || fenceEpoch !== scope.fenceEpoch) fail();
    return replaceOnlineLocalArchive(scope, opened, () => transform(opened.archive));
}

/** Atomic replacement of exactly the observed record, or of its absence. */
export async function replaceOnlineLocalArchive(
    scope: Scope, observed: OpenedOnlineArchive | undefined, build: () => Archive,
): Promise<OpenedOnlineArchive> {
    let written: Archive | undefined;
    let ciphertext: string | undefined;
    try {
        ciphertext = await writeArchiveRecord<unknown>(scope.owner, raw => {
            checkCurrent(scope);
            if (!observed && raw !== undefined) fail();
            // The ciphertext CAS already proved this is the archive opened
            // earlier; re-validating every document here would repeat that work.
            written = build();
            return written;
        }, observed && { expectedCiphertext: observed.ciphertext, opened: observed.archive });
    } catch (error) {
        if (error instanceof LocalArchiveChangedError) fail();
        throw error;
    }
    checkCurrent(scope);
    if (!written || typeof ciphertext !== 'string') fail();
    const replaced = { archive: written, ciphertext };
    openedByScope.set(scope, replaced);
    return replaced;
}

/** Offline reload verification is a durability check, not an edit grant. */
export async function assertOnlineLocalArchiveDurable(expected: Pick<Scope, 'owner' | 'sessionWitness' | 'consentRevision' | 'fenceEpoch' | 'recoveryGeneration'>) {
    const archive = parseArchive(await getArchiveRecord<unknown>(expected.owner), expected.owner);
    if (archive.consentRevision !== expected.consentRevision || archive.fenceEpoch !== expected.fenceEpoch
        || archive.sessionWitness !== expected.sessionWitness || archive.recoveryGeneration !== expected.recoveryGeneration) fail();
}

export function closureLedger(previous?: readonly string[], added?: readonly string[]) {
    return [...new Set([...(previous ?? []), ...(added ?? [])])];
}

export function onlineGuestSource(escrow: GuestKindeAccountEscrowRecord): GuestSource {
    return { intentId: escrow.handoff.intentId, sourceDigest: escrow.handoff.sourceDigest,
        guestGeneration: escrow.handoff.guestGeneration, guestCiphertextDigest: escrow.guestCiphertextDigest };
}
export function matchesOnlineGuestSource(marker: GuestImport, escrow: GuestKindeAccountEscrowRecord) {
    const source = onlineGuestSource(escrow);
    return marker.intentId === source.intentId && marker.sourceDigest === source.sourceDigest
        && marker.guestGeneration === source.guestGeneration && marker.guestCiphertextDigest === source.guestCiphertextDigest;
}
