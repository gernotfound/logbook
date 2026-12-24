/** Intento durevole dell'account: preparazione cifrata, ricevuta, invio e ripresa. */
import equal from 'fast-deep-equal';
import { z } from 'zod';
import { updateArchiveRecord } from './secureArchiveRepository';
import { sealOnlineCloudDocument, openOnlineCloudDocument } from './cloudDocumentCipher';
import { recoverySelectionSchema, type RecoverySelection } from './onlineSelectiveRecovery';
import {
    prepareOnlineDraftAttempt, settleOnlineDraftAttempt, type RegisterOnlineDraftAttempt, type OnlineDraftEffect,
} from './onlineDraftAttempt';
import {
    hash, path, WIRE_BATCH_DOCUMENTS, positive, int, checkOnline, checkAccountKey, readOnlineLocalArchive,
    guestSourceSchema, fail, sameScope, change, MAX_ONLINE_DOCUMENTS, validatedBusiness, uniquePaths, batchSchema,
    closureIdsSchema, digest, canonical, checkCurrent, parseArchive, guestBatchSchema, withOnlineSaveLock,
    closureLedger, type Scope, type Change, type Archive, type GuestSource, type Pending, type Batch,
    type BulkFinish, type ReceiptQuery, type OnlineSessionTransport,
} from './onlineSessionLocal';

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
export function receiptQuery(pending: Pending): ReceiptQuery {
    const { documents: _documents, ...scope } = pending.batch;
    return { ...scope, requestHash: pending.requestHash };
}
export function verifyResult(raw: unknown, pending: Pending, scope: Scope) {
    return verifyReceipt(raw, receiptQuery(pending), scope);
}
export function verifyReceipt(raw: unknown, batch: ReceiptQuery, scope: Scope) {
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

export async function verifyPending(pending: Pending, scope: Scope, accountKey: Uint8Array) {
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

export async function resumeLocked(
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

export function confirmedRecoveryResolutions(archive: Archive, pending: Pending, revision: number) {
    if (!pending.recoverySelection) return archive.recoveryResolutions;
    return [...(archive.recoveryResolutions ?? []), {
        ...pending.recoverySelection, result: { kind: 'committed' as const, revision,
            batchId: pending.batch.batchId, requestHash: pending.requestHash },
    }];
}
