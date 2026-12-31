/** Rilettura completa dal cloud e preparazione dell'archivio account. */
import equal from 'fast-deep-equal';
import { z } from 'zod';
import { getArchiveRecord } from './secureArchiveRepository';
import { get } from 'idb-keyval';
import { openTimedCloudDocument } from './cloudDocumentCipher';
import type { LegalConsent, CachedGlobalCatalog } from '../../types';
import { readGuestKindeAccountEscrow, releaseCompletedGuestKindeEscrowData } from './guestKindeAccountEscrowRepository';
import { withGuestLifecycleLock } from './guestLifecycleLock';
import { assertGuestKindeTransferredSourceSettled } from './guestKindeSourceCiphertext';
import { readBrowserValueStrict, removeBrowserValue } from './browserStorage';
import { newOnlineDraftLedger, settleOnlineDraftAttempt, newOnlineAttemptId } from './onlineDraftAttempt';
import { discardUnsentDraftsOfReplacedSession } from './replacedSessionDrafts';
import { ACTIVE_WORKOUT_DRAFT, deviceKey, SIGN_OUT_PRESERVED_COPY } from './deviceStorageKeys';
import {
    int, positive, generation, path, sealed, checkOnline, checkCurrent, fail, MAX_ONLINE_CIPHERTEXT_BYTES,
    validatedBusiness, withOnlineSaveLock, checkAccountKey, parseArchive, closureLedger, readOnlineLocalArchive,
    observeOnlineLocalArchive, replaceOnlineLocalArchive, requireRecoverableArchive,
    sameScope, matchesOnlineGuestSource, type Scope, type OnlineSessionRefreshTransport, type localDocument,
    type Archive, type OnlineSessionTransport,
} from './onlineSessionLocal';
import {
    verifyResult, verifyPending, receiptQuery, resumeOnlineLocalSave,
} from './onlineSessionDelivery';
import { onlineBusiness } from './onlineSessionBusiness';
import { deliverUnsentSave } from './onlineSessionSave';

const pageSchema = z.strictObject({
    uid: z.string(), revision: int, fenceEpoch: positive, consentRevision: generation, recoveryGeneration: positive,
    documents: z.array(z.strictObject({ path, revision: positive, document: sealed })).max(8),
    nextAfter: path.nullable(), complete: z.boolean(),
});
const headSchema = z.strictObject({
    uid: z.string(), writeProtocol: z.union([z.literal(3), z.literal(4)]), revision: int,
    fenceEpoch: positive, consentRevision: generation, recoveryGeneration: positive,
});
type OnlineArchivePrepareTransport = OnlineSessionTransport & OnlineSessionRefreshTransport & {
    protocolStatus?: (query: { expectedRecoveryGeneration: number }, csrfToken: string) => Promise<unknown>;
};
type PrepareOnlineFitnessArchiveOptions = {
    /** Save, or return to the foreground, of an already opened diary: reuse
     * the verified local archive when session, consent, Recovery, head revision
     * and receipts still match. Opening, import, export and unresolved intents
     * keep the complete scan. */
    reuseVerifiedArchive?: boolean;
    /** Head already requested by `readOnlineHeadAhead` for this same operation.
     * Without it the head is read under the save lock. */
    head?: ReturnType<typeof readOnlineArchiveHead>;
};

/** Fetch and AEAD-open every page at one revision. No partial read, stale
 * snapshot or pre-V6 archive can be installed by this boundary. */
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
            const { business, edits } = openTimedCloudDocument(accountKey, scope.uid, item.path, item.document,
                item.revision, scope.consentRevision);
            validatedBusiness(item.path, business);
            documents.push({ path: item.path, revision: item.revision, business, ...(edits ? { edits } : {}) });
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
 * Refresh from the server, not from stale local business. A pending save whose
 * receipt is not a commit moves to `unsent`: the caller merges it with this
 * verified state, piece by piece, and the last write wins. An exact committed
 * receipt permits removal only alongside a fresh full snapshot; it never
 * installs the old batch as today's authoritative state. A receipt that cannot
 * be read leaves everything untouched.
 */
export function refreshOnlineLocalArchive(scope: Scope, accountKey: Uint8Array, transport: OnlineSessionRefreshTransport,
    validateSnapshot: (snapshot: Pick<Archive, 'documents'>) => void) {
    return withOnlineSaveLock(scope, async (): Promise<'ready' | 'pending'> => {
        checkAccountKey(accountKey);
        const observed = await observeOnlineLocalArchive(scope);
        checkCurrent(scope);
        const before = observed?.archive;
        if (before && (before.guestImport?.state === 'staged' || before.consentRevision !== scope.consentRevision
            || before.fenceEpoch > scope.fenceEpoch || before.recoveryGeneration > scope.recoveryGeneration
            || before.revision >= Number.MAX_SAFE_INTEGER)) fail();
        const pending = before?.pending;
        const sessionReplaced = !!before && before.sessionWitness !== scope.sessionWitness;
        const preservedKey = deviceKey(SIGN_OUT_PRESERVED_COPY, scope.owner);
        const preservedWitness = sessionReplaced ? readBrowserValueStrict(preservedKey) : null;
        const keepSignedOutCopy = preservedWitness !== null && preservedWitness === before?.sessionWitness;
        let unsent = before?.unsent;
        let proof: ReturnType<typeof verifyResult> | undefined;
        if (pending) {
            await verifyPending(pending, scope, accountKey);
            if (pending.batch.expectedFenceEpoch === scope.fenceEpoch) {
                checkOnline(scope);
                proof = verifyResult(await transport.inspect(receiptQuery(pending), scope.csrfToken), pending, scope);
                checkCurrent(scope);
                if (proof.outcome === 'retryable') return 'pending';
            }
            if (before && proof?.outcome !== 'committed') {
                const workout = before.draftAttempts?.entries[ACTIVE_WORKOUT_DRAFT];
                const workoutSessionWitness = pending.workoutSessionWitness
                    ?? (workout?.attemptId === pending.batch.batchId && workout.requestHash === pending.requestHash
                        ? pending.batch.sessionWitness : undefined);
                // The durable pending record and its preimages are read from
                // the same authenticated archive; the transaction below
                // requires that archive to remain unchanged until then.
                const prior = new Map(before.documents.map(doc => [doc.path, doc]));
                unsent = { writtenAt: pending.writtenAt,
                    changes: pending.changes.map(({ path, business }) => ({ path, business })),
                    baseDocuments: pending.changes.map(({ path }) => {
                        const { path: _path, ...previous } = prior.get(path) ?? { path };
                        return { path, previous: 'business' in previous ? previous : null };
                    }),
                    ...(pending.closedWorkoutIds ? { closedWorkoutIds: pending.closedWorkoutIds } : {}),
                    ...(workoutSessionWitness ? { workoutSessionWitness } : {}) };
            }
        }
        // A confirmed receipt remains visible via the new snapshot. Only old
        // uncommitted workout edits are prevented from becoming a fresh write.
        if (unsent?.workoutSessionWitness && unsent.workoutSessionWitness !== scope.sessionWitness) {
            unsent = keepSignedOutCopy && unsent.workoutSessionWitness === preservedWitness
                ? { ...unsent, workoutSessionWitness: scope.sessionWitness } : undefined;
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
        const priorDraftAttempts = before?.draftAttempts ?? newOnlineDraftLedger();
        const settledAttempts = pending ? settleOnlineDraftAttempt(priorDraftAttempts, pending,
            proof?.outcome === 'committed' ? 'confirmed' : 'recovery') : priorDraftAttempts;
        // A Recovery generation can reuse a revision or a predecessor. The
        // old ledger is evidence, not proof that a device transaction aborted
        // or that its target is still safe to clear in the new generation.
        const draftAttempts = before && before.recoveryGeneration !== scope.recoveryGeneration && settledAttempts
            ? { ...settledAttempts, archiveId: newOnlineAttemptId() } : settledAttempts;
        if (sessionReplaced && !keepSignedOutCopy) {
            await discardUnsentDraftsOfReplacedSession({
                owner: scope.owner,
                consentRevision: scope.consentRevision,
                permitted: () => { checkCurrent(scope); return true; },
            });
        }
        await replaceOnlineLocalArchive(scope, observed, () => parseArchive({
            version: 6, dataSchemaVersion: 1, syncProtocolVersion: 4, owner: scope.owner,
            sessionWitness: scope.sessionWitness, fenceEpoch: scope.fenceEpoch, consentRevision: scope.consentRevision,
            recoveryGeneration: scope.recoveryGeneration,
            revision: before ? before.revision + 1 : 0, serverRevision: snapshot.revision,
            documents: snapshot.documents, draftAttempts, ...(unsent ? { unsent } : {}),
            ...(before?.guestImport ? { guestImport: before.guestImport } : {}),
            ...(closedWorkoutIds.length ? { closedWorkoutIds } : {}),
        }, scope.owner));
        checkCurrent(scope);
        if (keepSignedOutCopy && readBrowserValueStrict(preservedKey) === preservedWitness) removeBrowserValue(preservedKey);
        return 'ready';
    });
}

export async function readOnlineFitnessSnapshot(scope: Scope, legalConsent: LegalConsent, catalog: CachedGlobalCatalog) {
    checkOnline(scope);
    const archive = await readOnlineLocalArchive(scope);
    if (!sameScope(archive, scope) || archive.pending || archive.unsent) fail();
    const data = onlineBusiness(archive, legalConsent, catalog);
    checkOnline(scope);
    return { data, revision: archive.serverRevision };
}

/** Authenticated head only: revision and Recovery generation, no documents.
 * A mismatch is not adopted here; the caller falls back to a complete scan.
 * An unreadable or malformed head cannot prove reuse, so the same scan runs. */
async function readOnlineArchiveHead(scope: Scope, transport: OnlineArchivePrepareTransport) {
    const protocolStatus = transport.protocolStatus;
    if (!protocolStatus) return null;
    checkOnline(scope);
    let raw: unknown;
    try {
        raw = await protocolStatus({
            expectedRecoveryGeneration: scope.recoveryGeneration,
        }, scope.csrfToken);
    } catch {
        return null;
    }
    checkCurrent(scope);
    const parsed = headSchema.safeParse(raw);
    if (!parsed.success) return null;
    const head = parsed.data;
    if (head.uid !== scope.uid || head.fenceEpoch !== scope.fenceEpoch
        || head.consentRevision !== scope.consentRevision
        || head.recoveryGeneration !== scope.recoveryGeneration) fail();
    return head;
}

function canReuseVerifiedArchive(archive: Archive, scope: Scope) {
    return sameScope(archive, scope) && !archive.pending && !archive.unsent
        && archive.guestImport?.state !== 'staged';
}

/** Starts the head read while the same operation is still obtaining its key.
 * It proves nothing alone: the local copy is opened again under the save lock
 * and compared with it there, so a save made by another tab in between only
 * costs a complete scan. An archive that cannot be reused asks nothing. */
export function readOnlineHeadAhead(scope: Scope, archive: Archive, transport: OnlineArchivePrepareTransport) {
    if (!canReuseVerifiedArchive(archive, scope)) return undefined;
    const head = readOnlineArchiveHead(scope, transport);
    // The operation can stop before it waits for this answer.
    void head.catch(() => {});
    return head;
}

/** Reuse already AEAD-verified local documents only when the live head still
 * names this session's revision. One head read is enough: the save lock keeps
 * the local copy stable, and a head moved afterwards is refused by the CAS.
 * Installing a newer remote state still requires a complete scan. */
async function reuseVerifiedOnlineArchive(
    scope: Scope, legalConsent: LegalConsent, catalog: CachedGlobalCatalog,
    transport: OnlineArchivePrepareTransport, headAhead: PrepareOnlineFitnessArchiveOptions['head'],
) {
    return withOnlineSaveLock(scope, async () => {
        const observed = await observeOnlineLocalArchive(scope);
        checkCurrent(scope);
        if (!observed) return null;
        // A replaced session can keep an older fence or Recovery generation.
        // That is not a verified archive of this session: fall back to the
        // complete scan instead of treating the older copy as current.
        const { archive } = observed;
        requireRecoverableArchive(archive, scope);
        if (!canReuseVerifiedArchive(archive, scope)) return null;
        const head = await (headAhead ?? readOnlineArchiveHead(scope, transport));
        checkCurrent(scope);
        if (!head || head.writeProtocol !== 4 || head.revision !== archive.serverRevision) return null;
        const data = onlineBusiness(archive, legalConsent, catalog);
        checkOnline(scope);
        return { kind: 'ready' as const, snapshot: { data, revision: archive.serverRevision } };
    });
}

/** Prepare an already switched Protocol 4 owner. The guest lifecycle lock
 * excludes old escrow/import staging during the first local installation.
 * No cloud activation or old writer is invoked by readiness. An unfinished
 * guest handoff belongs to its own recovery flow, even if the server archive
 * is empty. Ordinary V6 refreshes need only the owner-specific save lock. */
export async function prepareOnlineFitnessArchive(
    scope: Scope, legalConsent: LegalConsent, catalog: CachedGlobalCatalog,
    accountKey: Uint8Array, transport: OnlineArchivePrepareTransport,
    activateEmpty?: (assertPristineDevice: () => Promise<void>) => Promise<void>,
    options: PrepareOnlineFitnessArchiveOptions = {},
) {
    checkOnline(scope);
    const observed = await observeOnlineLocalArchive(scope);
    checkOnline(scope);
    // Only absence or a validated V6 record can enter the new account writer.
    // Do not reinterpret a surviving unsupported archive as an empty vault.
    const validateSnapshot = (snapshot: Pick<Archive, 'documents'>) => { onlineBusiness(snapshot, legalConsent, catalog); };
    let refreshed: 'ready' | 'pending';
    if (observed) {
        // An existing V6 record alone is not proof that a guest transfer
        // finished. In particular a crash before staging can leave an empty
        // record and an escrow; generic readiness must never adopt that.
        const { archive } = observed;
        const escrow = await readGuestKindeAccountEscrow(scope.owner);
        checkOnline(scope);
        if (archive.guestImport) {
            if (!escrow || archive.guestImport.state === 'staged'
                || !matchesOnlineGuestSource(archive.guestImport, escrow)) fail();
            // A completed transfer may outlive the retired guest copy. A still
            // present archive must keep the original digest; absence is allowed
            // only after the complete/empty marker already exists.
            await assertGuestKindeTransferredSourceSettled(escrow.guestCiphertextDigest, scope.current);
            // The durable marker proves the transfer: only its evidence stays.
            if (escrow.format === 2) await releaseCompletedGuestKindeEscrowData(scope.owner, escrow, scope.current);
        } else if (escrow) fail();
        if (options.reuseVerifiedArchive) {
            const reused = await reuseVerifiedOnlineArchive(scope, legalConsent, catalog, transport, options.head);
            if (reused) return reused;
        }
        refreshed = await refreshOnlineLocalArchive(scope, accountKey, transport, validateSnapshot);
    } else {
        refreshed = await withGuestLifecycleLock(async () => {
            checkOnline(scope);
            if (await getArchiveRecord<unknown>(scope.owner) !== undefined) fail();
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
    // Each round either finishes the interrupted save or meets a newer server
    // state; another device cannot keep advancing it while this session is active.
    for (let round = 0; ; round++) {
        if (refreshed === 'pending') {
            // Refresh can report pending only after an exact, retryable receipt
            // observation. Reconcile under the save lock; another tab may have
            // finished it meanwhile. Never create a replacement semantic intent.
            if (await resumeOnlineLocalSave(scope, accountKey, transport) === 'pending') return { kind: 'pending' as const };
        } else {
            const outcome = await deliverUnsentSave(scope, legalConsent, catalog, accountKey, transport);
            if (outcome === 'pending') return { kind: 'pending' as const };
            if (outcome === 'idle' || outcome === 'unchanged' || outcome === 'acknowledged') break;
        }
        if (round >= 3) return { kind: 'pending' as const };
        refreshed = await refreshOnlineLocalArchive(scope, accountKey, transport, validateSnapshot);
    }
    const snapshot = await readOnlineFitnessSnapshot(scope, legalConsent, catalog);
    return { kind: 'ready' as const, snapshot };
}
