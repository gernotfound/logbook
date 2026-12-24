/** Rilettura completa dal cloud e preparazione dell'archivio account. */
import equal from 'fast-deep-equal';
import { z } from 'zod';
import { getArchiveRecord, updateArchiveRecord } from './secureArchiveRepository';
import { get } from 'idb-keyval';
import { openOnlineCloudDocument } from './cloudDocumentCipher';
import type { LegalConsent, CachedGlobalCatalog } from '../../types';
import { readGuestKindeAccountEscrow } from './guestKindeAccountEscrowRepository';
import { withGuestLifecycleLock } from './guestLifecycleLock';
import { assertGuestKindeTransferredSourceSettled } from './guestKindeSourceCiphertext';
import { readBrowserValueStrict } from './browserStorage';
import { newOnlineDraftLedger, settleOnlineDraftAttempt, newOnlineAttemptId } from './onlineDraftAttempt';
import { discardUnsentDraftsOfReplacedSession } from './replacedSessionDrafts';
import {
    int, positive, generation, path, sealed, checkOnline, checkCurrent, fail, MAX_ONLINE_CIPHERTEXT_BYTES,
    validatedBusiness, withOnlineSaveLock, checkAccountKey, parseArchive, closureLedger, readOnlineLocalArchive,
    sameScope, matchesOnlineGuestSource, type Scope, type OnlineSessionRefreshTransport, type localDocument,
    type Archive, type OnlineSessionTransport,
} from './onlineSessionLocal';
import {
    verifyResult, verifyPending, receiptQuery, confirmedRecoveryResolutions, resumeOnlineLocalSave,
} from './onlineSessionDelivery';
import { onlineBusiness } from './onlineSessionBusiness';
import { recoveryPreviews } from './onlineSessionRecovery';

const pageSchema = z.strictObject({
    uid: z.string(), revision: int, fenceEpoch: positive, consentRevision: generation, recoveryGeneration: positive,
    documents: z.array(z.strictObject({ path, revision: positive, document: sealed })).max(8),
    nextAfter: path.nullable(), complete: z.boolean(),
});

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
