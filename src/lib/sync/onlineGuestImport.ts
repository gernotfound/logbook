/** Passaggio dei dati ospite verso un account nuovo. */
import equal from 'fast-deep-equal';
import { readVaultControl } from './secureArchiveSession';
import { getArchiveRecord, updateArchiveRecord } from './secureArchiveRepository';
import { projectDocuments } from './documentProjection';
import { UserDataSchema } from '../schema';
import type { LegalConsent, CachedGlobalCatalog, UserData } from '../../types';
import { findLossyNormalization } from './businessNormalizationIntegrity';
import { readGuestKindeAccountEscrow } from './guestKindeAccountEscrowRepository';
import { withGuestLifecycleLock } from './guestLifecycleLock';
import { sanitizeDocumentValues } from '../utils/object';
import { hasUserData } from '../userDataPresence';
import type { GuestKindeAccountEscrowRecord } from './guestKindeAccountEscrowRecord';
import {
    isGuestKindeTransferHealthConsentClear, inspectGuestKindeSourceCiphertextStatus,
    assertGuestKindeSourceCiphertextUnchanged, assertGuestKindeTransferredSourceSettled,
} from './guestKindeSourceCiphertext';
import { readBrowserValueStrict } from './browserStorage';
import { GUEST_SESSION_KEY } from './sessionKeys';
import { newOnlineDraftLedger } from './onlineDraftAttempt';
import {
    fail, parseArchive, matchesOnlineGuestSource, checkOnline, parseOnlineRecoveryArchive, checkAccountKey,
    onlineGuestSource, validatedBusiness, sameScope, readOnlineLocalArchive, withOnlineSaveLock,
    OnlineDeliveryUnavailableError, type Scope, type OnlineSessionRefreshTransport, type ReceiptQuery,
    type OnlineSessionTransport, type BulkStage, type BulkFinish,
} from './onlineSessionLocal';
import { readCompleteOnlineSnapshot } from './onlineSessionRefresh';
import {
    verifyPending, receiptQuery, verifyReceipt, stageOnlineLocalSave, verifyResult, resumeLocked,
} from './onlineSessionDelivery';
import { onlineBusiness, comparablePortableBusiness } from './onlineSessionBusiness';

function onlineGuestGenerationCurrent(escrow: GuestKindeAccountEscrowRecord) {
    try {
        const vault = readVaultControl('guest');
        return isGuestKindeTransferHealthConsentClear()
            && readBrowserValueStrict(GUEST_SESSION_KEY) === escrow.handoff.guestGeneration
            && vault?.phase === 'active' && vault.epoch === escrow.handoff.vaultEpoch;
    } catch { return false; }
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
            || archive.unsent) fail();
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
        // Only a finished transfer drops its data, and that returned above.
        if (escrow.format !== 2) fail();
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
                { beforeCommit: current => equal(current, archive), guestSource: source });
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
                            { beforeCommit: current => equal(current, before), guestSource: source, replacedGuest: pending });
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
