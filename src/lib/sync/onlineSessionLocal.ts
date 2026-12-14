import equal from 'fast-deep-equal';
import { z } from 'zod';
import { captureKindeCandidateSessionFence } from '../auth/kindeCandidateClient';
import { userOwner } from './owner';
import { isKindeAccountLocalFitnessClear } from './kindeOwnerLocalFitnessFence';
import { requireUnlockedLocalKey } from './secureArchiveSession';
import { getArchiveRecord, updateArchiveRecord } from './secureArchiveRepository';
import { sealOnlineCloudDocument, openOnlineCloudDocument } from './cloudDocumentCipher';
import { normalizeRemote } from './cloudMergeEngine';
import { assertCloudBusinessPreserved } from './cloudBusinessIntegrity';
import { checkDocSize } from '../checkDocSize';
import type { DocumentData } from './documentProjection';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const path = z.string().regex(/^(?:(?:history_months|nutrition_months)\/[0-9]{4}-(?:0[1-9]|1[0-2]))?$/);
const int = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positive = int.min(1);
const generation = positive.refine(value => value % 2 === 1);
const business = z.record(z.string(), z.unknown());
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
const batchSchema = z.strictObject({
    batchId: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
    sessionWitness: hash, expectedRevision: int.max(Number.MAX_SAFE_INTEGER - 1),
    expectedFenceEpoch: positive, consentRevision: generation,
    documents: z.array(z.strictObject({ path, document: sealed })).min(1).max(8),
});
const pendingSchema = z.strictObject({
    batch: batchSchema, requestHash: hash, changes: z.array(change).min(1).max(8),
});
const archiveSchema = z.strictObject({
    version: z.literal(6), dataSchemaVersion: z.literal(1), syncProtocolVersion: z.literal(4),
    owner: z.string(), sessionWitness: hash, fenceEpoch: positive, consentRevision: generation,
    revision: int, serverRevision: int, documents: z.array(localDocument),
    pending: pendingSchema.optional(),
});
type Batch = z.infer<typeof batchSchema>;
type Pending = z.infer<typeof pendingSchema>;
type Archive = z.infer<typeof archiveSchema>;
type Change = z.infer<typeof change>;
type Principal = { uid: string; fenceEpoch: number; healthConsentRevision: number };
type ReceiptQuery = Omit<Batch, 'documents'> & { requestHash: string };
type Scope = Readonly<{
    owner: string; uid: string; sessionWitness: string; fenceEpoch: number; consentRevision: number;
    csrfToken: string; current: () => boolean; online: () => boolean;
}>;
type Transport = {
    inspect: (query: ReceiptQuery, csrfToken: string) => Promise<unknown>;
    commit: (batch: Batch, csrfToken: string) => Promise<unknown>;
};
const resultSchema = z.discriminatedUnion('outcome', [
    z.strictObject({ outcome: z.literal('committed'), batchId: z.string(), requestHash: hash,
        currentRevision: int, committedRevision: positive, sameSession: z.boolean() }),
    z.strictObject({ outcome: z.enum(['retryable', 'recovery-only']), batchId: z.string(), requestHash: hash,
        currentRevision: int, sameSession: z.boolean() }),
]);

function fail(): never {
    throw new Error('Salvataggio account non verificato: copia locale preservata.');
}
function checkCurrent(scope: Scope) {
    if (!scope.current()) fail();
}
function checkOnline(scope: Scope) {
    checkCurrent(scope);
    if (!scope.online()) fail();
}
function sameScope(archive: Archive, scope: Scope) {
    return archive.owner === scope.owner && archive.consentRevision === scope.consentRevision
        && archive.fenceEpoch === scope.fenceEpoch && archive.sessionWitness === scope.sessionWitness;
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
            || batch.expectedFenceEpoch !== archive.fenceEpoch || batch.consentRevision !== archive.consentRevision
            || batch.sessionWitness !== archive.sessionWitness || !uniquePaths(batch.documents)
            || !uniquePaths(changes) || changes.length !== batch.documents.length
            || (!archive.documents.some(doc => doc.path === '') && !changes.some(doc => doc.path === ''))) fail();
        for (const entry of batch.documents) {
            if (!changes.some(doc => doc.path === entry.path)
                || entry.document._sync.revision !== batch.expectedRevision + 1
                || entry.document._sync.consentRevision !== batch.consentRevision) fail();
            checkDocSize(entry.document, entry.path || 'User Profile');
        }
        for (const doc of changes) validatedBusiness(doc.path, doc.business);
    }
    return archive;
}

/** The caller must supply a freshly verified principal/realm guard, not a UID
 * read from disk. Connectivity gates new work, not the durability of an
 * already-started local transaction. Only the digest enters the archive. */
export async function captureOnlineLocalSession(
    principal: Principal, stillCurrent: () => boolean,
    browserCookies: () => string = () => document.cookie,
    online: () => boolean = () => navigator.onLine !== false,
): Promise<Scope> {
    const { uid, fenceEpoch, healthConsentRevision: consentRevision } = { ...principal };
    const owner = userOwner(uid);
    positive.parse(fenceEpoch);
    generation.parse(consentRevision);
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
    return Object.freeze({ owner, uid, sessionWitness, fenceEpoch, consentRevision,
        csrfToken: fence.csrfToken, current, online });
}

// Candidate V6 uses the existing owner archive key. V5/guest readers reject
// V6; conversion and rights/purge routing are separate mandatory cutover work.
export async function readOnlineLocalArchive(scope: Scope): Promise<Archive> {
    checkCurrent(scope);
    const raw = await getArchiveRecord<unknown>(scope.owner);
    checkCurrent(scope);
    const archive = parseArchive(raw, scope.owner);
    if (archive.consentRevision !== scope.consentRevision || archive.fenceEpoch !== scope.fenceEpoch) fail();
    return archive;
}

/** Stage one complete set of document replacements, never a partial document
 * or a rebase. New edits wait until the one pending save is resolved. */
export async function stageOnlineLocalSave(
    scope: Scope, expectedRevision: number, replacements: ReadonlyArray<Change>, accountKey: Uint8Array,
): Promise<Pending> {
    checkOnline(scope);
    const before = await readOnlineLocalArchive(scope);
    if (!sameScope(before, scope) || before.pending || before.serverRevision !== expectedRevision
        || before.revision >= Number.MAX_SAFE_INTEGER || expectedRevision >= Number.MAX_SAFE_INTEGER) fail();
    const changes = z.array(change).min(1).max(8).parse(structuredClone(replacements))
        .map(entry => ({ path: entry.path, business: validatedBusiness(entry.path, entry.business) }));
    if (!uniquePaths(changes)) fail();
    const batch = batchSchema.parse({
        batchId: Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join(''),
        sessionWitness: scope.sessionWitness, expectedRevision, expectedFenceEpoch: scope.fenceEpoch,
        consentRevision: scope.consentRevision, documents: changes.map(entry => ({
            path: entry.path, document: sealOnlineCloudDocument(accountKey, scope.uid, entry.path,
                entry.business, expectedRevision + 1, scope.consentRevision),
        })),
    });
    const pending: Pending = { batch, changes, requestHash: await digest(canonical(batch)) };
    await updateArchiveRecord<unknown>(scope.owner, raw => {
        checkCurrent(scope);
        const current = parseArchive(raw, scope.owner);
        if (!equal(current, before)) fail();
        return parseArchive({ ...current, pending, revision: current.revision + 1 }, scope.owner);
    });
    checkCurrent(scope);
    return pending;
}

function receiptQuery(pending: Pending): ReceiptQuery {
    const { documents: _documents, ...scope } = pending.batch;
    return { ...scope, requestHash: pending.requestHash };
}
function verifyResult(raw: unknown, pending: Pending, scope: Scope) {
    const result = resultSchema.parse(raw);
    const batch = pending.batch;
    const sameSession = scope.sessionWitness === batch.sessionWitness;
    if (result.batchId !== batch.batchId || result.requestHash !== pending.requestHash
        || result.sameSession !== sameSession || result.currentRevision < batch.expectedRevision) fail();
    if (result.outcome === 'committed') {
        if (result.committedRevision !== batch.expectedRevision + 1
            || result.currentRevision < result.committedRevision) fail();
    } else if ((result.outcome === 'retryable') !== (sameSession && result.currentRevision === batch.expectedRevision)) fail();
    return result;
}

async function verifyPending(pending: Pending, scope: Scope, accountKey: Uint8Array) {
    if (await digest(canonical(pending.batch)) !== pending.requestHash) fail();
    checkCurrent(scope);
    for (const { path, document } of pending.batch.documents) {
        const decoded = openOnlineCloudDocument(accountKey, scope.uid, path, document,
            pending.batch.expectedRevision + 1, pending.batch.consentRevision);
        if (!equal(decoded, pending.changes.find(change => change.path === path)?.business)) fail();
    }
}

/** Receipt first, then at most one exact retry. Old sessions can only inspect
 * historical receipts. A historical success requires fresh hydration, never
 * installation of the old snapshot. Missing/ambiguous proof keeps all bytes. */
export async function resumeOnlineLocalSave(
    scope: Scope, accountKey: Uint8Array, transport: Transport,
): Promise<'idle' | 'acknowledged' | 'pending' | 'recovery-only' | 'refresh-required'> {
    checkOnline(scope);
    const before = await readOnlineLocalArchive(scope);
    const pending = before.pending;
    if (!pending) return 'idle';
    await verifyPending(pending, scope, accountKey);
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
        try {
            result = verifyResult(await transport.commit(structuredClone(pending.batch), scope.csrfToken), pending, scope);
            checkCurrent(scope);
        } catch {
            // A response can be lost after the write; never create a new ID.
            result = await inspect();
        }
    }
    if (result.outcome === 'retryable') return 'pending';
    if (result.outcome === 'recovery-only') return 'recovery-only';
    if (!sameScope(before, scope) || result.currentRevision !== result.committedRevision) return 'refresh-required';
    const committedRevision = result.committedRevision;
    await updateArchiveRecord<unknown>(scope.owner, raw => {
        checkCurrent(scope);
        const current = parseArchive(raw, scope.owner);
        if (!equal(current, before) || current.revision >= Number.MAX_SAFE_INTEGER) fail();
        const docs = new Map(current.documents.map(doc => [doc.path, doc]));
        for (const change of pending.changes) docs.set(change.path, { ...change, revision: committedRevision });
        const { pending: _pending, ...rest } = current;
        return parseArchive({ ...rest, serverRevision: committedRevision, revision: current.revision + 1,
            documents: [...docs.values()] }, scope.owner);
    });
    checkCurrent(scope);
    return 'acknowledged';
}
