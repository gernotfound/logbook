import equal from 'fast-deep-equal';
import { get } from 'idb-keyval';
import { getCachedCatalog } from '../catalog/catalogService';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { proveGuestKindeImportPrefix } from '../sync/guestKindeImportPrefixProof';
import { accountLocallySafe } from './kindeCandidateGuestTransferAccountEscrow';
import { captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    readKindeCandidateAccess } from './kindeCandidateClient';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { guestKindeAccountEscrowStorageKey } from '../sync/guestKindeAccountEscrowRecord';
import { createGuestKindeD1ReadFence } from './kindeCandidateGuestTransferD1ReadFence';
import { acquireCloudflareAccountKeyCandidate } from '../sync/cloudflareAccountKeyCandidate';
import { finalizeAndSelectReconciledGuestAccount, finalizeEquivalentGuestAccount } from './kindeCandidateGuestReconciliationCompletion';
import { resumeGuestKindeReconciliationBatch } from './kindeCandidateGuestReconciliationDelivery';
import { recoverOriginalGuestImport, originalGuestRecoveryState,
    type GuestOriginalRecoveryAction, type GuestOriginalRecoveryState } from './kindeCandidateGuestOriginalRecovery';
import { prepareGuestKindeReconciliationBatch, guestKindeReconciliationBatchForRecovery, type GuestKindeReconciliationBatch } from '../sync/guestKindeReconciliationBatch';
import { readAuthenticatedCloudflareCheckpoint } from '../sync/cloudReplicaCheckpoint';
import { updateArchiveRecord } from '../sync/secureArchiveRepository';
import { validateLocalEnvelope, type LocalEnvelope } from '../sync/localEnvelopeValidation';
import { createCloudflareReplicaTransport, type CloudReplicaControlSnapshot } from '../sync/cloudReplicaTransport';
import {
    guestKindeAccountBasisDigest, guestKindeCheckpointDigest, guestKindeProofDigest,
    reconciliationProofMatchesAcknowledgement,
    parseGuestKindeReconciliationProof, type GuestKindeReconciliationProof, type GuestKindeCurrentCheckpointProof,
} from '../sync/guestKindeReconciliationProof';
import { isGuestKindeTransferHealthConsentClear,
    readGuestKindeSourceCiphertextDigest } from '../sync/guestKindeSourceCiphertext';
import { compareKindeGuestBusinessSnapshots, compareKindeGuestBusinessWithLocalAccount,
    compareKindeGuestBusinessWithCloudCheckpoint,
    type GuestKindeBusinessComparison, type GuestKindeLocalBusinessReconciliation,
} from '../sync/guestKindeBusinessComparison';
import { importRecordForEscrow, sameGuestKindeImport } from '../sync/guestKindeAccountImportRecord';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { readLocal } from '../sync/localArchiveBootstrap';
import { userOwner } from '../sync/owner';
import { readVaultControl, requireUnlockedLocalKey,
    unlockVaultForOwner } from '../sync/secureArchiveSession';
import { captureSession, isActiveGuestSession, isCurrentSession } from '../sync/session';
import { inspectKindeGuestTransferReservation } from './kindeCandidateGuestTransferIntent';
import { assertGuestTransferSessionWitness } from './kindeCandidateGuestTransferPreflight';

export type GuestKindeReconciliationObservation = Readonly<{
    kind: 'guest-business-comparison-observed';
    guestCiphertextMatchesEscrow: boolean;
    comparison: GuestKindeBusinessComparison;
    localAccountComparison: GuestKindeLocalBusinessReconciliation | null;
    historicalD1Readback?: Pick<GuestKindeReconciliationProof, 'd1Revision' | 'coverage'>;
    currentD1Checkpoint?: GuestKindeCurrentCheckpointProof;
    savedD1Checkpoint?: GuestKindeCurrentCheckpointProof;
    reconciliationBatch?: GuestKindeReconciliationBatch;
    originalImportRecovery?: GuestOriginalRecoveryState;
    originalImportCanStage?: true;
    reconciliationReadbackCurrent?: true;
    accountModeSelected?: true;
}>;

/**
 * Called after explicitly restoring the original guest
 * session. The source and account escrow have independent device keys; both
 * require their own owner-bound AEAD read, while the Worker must prove that
 * the current Kinde session owns the original OAuth registration intent.
 *
 * The guest Web Lock plus two readbacks fence updated tabs, not old app code.
 * The default comparison and checkpoint action never submit data. Separate
 * explicit actions may stage, resume or finalize only the bound batch.
 */
export async function inspectKindeGuestReconciliationCandidate({
    stillCurrent, send = fetch, browserCookies = () => document.cookie,
    verifyCurrentD1Checkpoint = false, stageForCheckpointDigest, resumeForBatchId,
    selectAccountAfterReadback = false, selectEquivalentForCheckpointDigest, originalImportAction,
}: {
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
    /** Explicit full scan; only encrypted local observation metadata is updated. */
    verifyCurrentD1Checkpoint?: boolean;
    /** A separate explicit confirmation of the displayed, freshly rechecked checkpoint. */
    stageForCheckpointDigest?: string;
    resumeForBatchId?: string;
    selectAccountAfterReadback?: boolean;
    selectEquivalentForCheckpointDigest?: string;
    originalImportAction?: GuestOriginalRecoveryAction;
}): Promise<GuestKindeReconciliationObservation> {
    if (originalImportAction && (verifyCurrentD1Checkpoint || stageForCheckpointDigest !== undefined
        || resumeForBatchId !== undefined || selectAccountAfterReadback || selectEquivalentForCheckpointDigest !== undefined
        || (originalImportAction.kind === 'stage' && !/^[0-9a-f]{64}$/.test(originalImportAction.checkpointDigest))
        || (originalImportAction.kind === 'resume' && !/^[A-Za-z0-9_-]{16,128}$/.test(originalImportAction.batchId))
        || !['stage', 'resume', 'verify'].includes(originalImportAction.kind))) throw new KindeCandidateBoundaryError();
    if (stageForCheckpointDigest !== undefined && (!verifyCurrentD1Checkpoint
        || !/^[0-9a-f]{64}$/.test(stageForCheckpointDigest))) throw new KindeCandidateBoundaryError();
    if (resumeForBatchId !== undefined && (verifyCurrentD1Checkpoint || stageForCheckpointDigest !== undefined
        || !/^[A-Za-z0-9_-]{16,128}$/.test(resumeForBatchId))) throw new KindeCandidateBoundaryError();
    if (selectAccountAfterReadback && resumeForBatchId === undefined) throw new KindeCandidateBoundaryError();
    if (selectEquivalentForCheckpointDigest !== undefined && (!verifyCurrentD1Checkpoint
        || stageForCheckpointDigest !== undefined || resumeForBatchId !== undefined
        || !/^[0-9a-f]{64}$/.test(selectEquivalentForCheckpointDigest))) throw new KindeCandidateBoundaryError();
    const guest = captureSession();
    const guestCurrent = () => stillCurrent() && guest.owner === 'guest'
        && isCurrentSession(guest) && isActiveGuestSession()
        && isGuestKindeTransferHealthConsentClear();
    if (!guestCurrent()) throw new KindeCandidateBoundaryError();
    return withGuestLifecycleLock(async () => {
        if (!guestCurrent()) throw new KindeCandidateBoundaryError();
        const reservation = inspectKindeGuestTransferReservation();
        if (reservation.kind !== 'own-tab' || reservation.expired
            || reservation.intent.mode !== 'register') {
            throw new KindeCandidateBoundaryError();
        }
        const originalIntent = reservation.intent;
        const guestVault = readVaultControl('guest');
        const guestKey = requireUnlockedLocalKey('guest');
        const source = await readLocal('guest');
        const marker = source?.guestKindeHandoff;
        if (!guestCurrent() || !guestVault || guestVault.phase !== 'active'
            || !source || !marker || marker.intentId !== originalIntent.id
            || marker.guestGeneration !== originalIntent.source.guestGeneration
            || marker.guestGeneration !== guest.guestSessionId
            || marker.sourceRevision !== originalIntent.source.sourceRevision
            || marker.vaultEpoch !== guestVault.epoch
            || marker.vaultEpoch !== originalIntent.source.vaultEpoch
            || marker.guestConsentMarker !== originalIntent.source.guestConsentMarker
            || source.revision < marker.stagedRevision
            || !equal(source.guestKindeHandoff, marker)) {
            throw new KindeCandidateBoundaryError();
        }
        const digestBefore = await readGuestKindeSourceCiphertextDigest();
        const fence = captureKindeCandidateSessionFence({
            stillCurrent: guestCurrent, browserCookies,
        });
        const first = await readKindeCandidateAccess({
            stillCurrent: fence.stillCurrent, send, browserCookies,
        });
        if (!fence.stillCurrent() || first.kind !== 'consent-confirmed'
            || first.principal.uid !== marker.targetUid
            || first.principal.fenceEpoch !== marker.fenceEpoch
            || first.principal.healthConsentRevision !== marker.consentRevision) {
            throw new KindeCandidateBoundaryError();
        }
        await assertGuestTransferSessionWitness(originalIntent, first.principal, fence, send);
        const owner = userOwner(first.principal.uid);
        const accountCurrent = () => fence.stillCurrent()
            && accountLocallySafe(owner, first.principal.healthConsentRevision);
        if (!accountCurrent()) throw new KindeCandidateBoundaryError();
        // Read-only unlock: no creation/rotation of account vault or business.
        const grant = await unlockVaultForOwner(owner, accountCurrent);
        const scoped = () => accountCurrent() && grant.isCurrent();
        try {
            if (!scoped()) throw new KindeCandidateBoundaryError();
            const escrow = await readGuestKindeAccountEscrow(owner);
            if (!scoped() || !escrow || escrow.uid !== first.principal.uid
                || !equal(escrow.handoff, marker)) {
                throw new KindeCandidateBoundaryError();
            }
            const catalog = await getCachedCatalog();
            if (!scoped()) throw new KindeCandidateBoundaryError();
            const comparison = compareKindeGuestBusinessSnapshots(
                escrow.data, source.data, catalog,
            );
            const accountArchive = await readLocal(owner);
            if (!scoped()) throw new KindeCandidateBoundaryError();
            const linkedImport = accountArchive?.guestKindeImport;
            if (accountArchive && linkedImport && (!sameGuestKindeImport(linkedImport, importRecordForEscrow(escrow))
                || accountArchive.consentRevision !== first.principal.healthConsentRevision
                || !equal(accountArchive.data.legalConsent, first.legalConsent)
                || accountArchive.cloudIntegrityFence)) {
                throw new KindeCandidateBoundaryError();
            }
            // Only a locally linked import may be compared. Absence of that
            // witness is not evidence that the D1 destination is empty.
            const localAccountComparison = accountArchive && linkedImport
                ? compareKindeGuestBusinessWithLocalAccount(
                    escrow.data, source.data, accountArchive.data, catalog,
                ) : null;
            // Keep the live comparison separate from a past D1 observation.
            // Anything that changed since the saved readback drops that context.
            const proof = accountArchive?.guestKindeReconciliationProof;
            const escrowKey = guestKindeAccountEscrowStorageKey(owner);
            let escrowCiphertext: unknown;
            let historicalD1Readback: GuestKindeReconciliationObservation['historicalD1Readback'];
            let savedD1Checkpoint: GuestKindeCurrentCheckpointProof | undefined;
            if (proof && accountArchive && linkedImport
                && proof.accountRevision === accountArchive.revision
                && proof.guestCiphertextDigest === digestBefore
                && reconciliationProofMatchesAcknowledgement(proof, accountArchive.guestKindeD1Acknowledgement)) {
                escrowCiphertext = await get<unknown>(escrowKey);
                if (typeof escrowCiphertext === 'string') {
                    const [accountDigest, sessionDigest, escrowDigest] = await Promise.all([
                        guestKindeAccountBasisDigest(accountArchive), guestKindeProofDigest(fence.csrfToken),
                        guestKindeProofDigest(escrowCiphertext),
                    ]);
                    if (accountDigest === proof.accountDigest && sessionDigest === proof.sessionDigest
                        && escrowDigest === proof.escrowCiphertextDigest) {
                        historicalD1Readback = { d1Revision: proof.d1Revision, coverage: proof.coverage };
                        savedD1Checkpoint = proof.currentCheckpoint;
                    }
                }
            }

            const readback = createGuestKindeD1ReadFence(scoped, send);
            const cloudAction = verifyCurrentD1Checkpoint || resumeForBatchId !== undefined || originalImportAction !== undefined;
            const checked = cloudAction ? readback.current : scoped;
            const checkedSend = cloudAction ? readback.send : send;
            const batch = guestKindeReconciliationBatchForRecovery(accountArchive);
            let batchAvailable = false;
            if (batch && proof && accountArchive && linkedImport) {
                escrowCiphertext = await get<unknown>(escrowKey);
                batchAvailable = typeof escrowCiphertext === 'string'
                    && proof.guestCiphertextDigest === digestBefore
                    && await guestKindeProofDigest(escrowCiphertext) === proof.escrowCiphertextDigest
                    && await guestKindeProofDigest(fence.csrfToken) === proof.sessionDigest;
            }
            let originalImportRecovery: GuestOriginalRecoveryState | undefined;
            let originalWitnessesMatch = false;
            if (proof?.coverage === 'prefix' && accountArchive && linkedImport
                && proof.uid === linkedImport.uid && proof.intentId === linkedImport.intentId) {
                escrowCiphertext = await get<unknown>(escrowKey);
                originalWitnessesMatch = typeof escrowCiphertext === 'string'
                    && proof.guestCiphertextDigest === digestBefore
                    && await guestKindeProofDigest(escrowCiphertext) === proof.escrowCiphertextDigest
                    && await guestKindeProofDigest(fence.csrfToken) === proof.sessionDigest;
                if (originalWitnessesMatch) originalImportRecovery = originalGuestRecoveryState(accountArchive);
            }
            if (resumeForBatchId !== undefined || originalImportAction) {
                if (!accountArchive || !proof || !checked()
                    || (originalImportAction ? !originalWitnessesMatch
                        : (!batchAvailable || !batch || batch.batchId !== resumeForBatchId
                            || (selectAccountAfterReadback && batch.verifiedRevision === undefined)))) {
                    throw new KindeCandidateBoundaryError();
                }
                const current = () => checked()
                    && equal(inspectKindeGuestTransferReservation(), reservation)
                    && equal(readVaultControl('guest'), guestVault)
                    && requireUnlockedLocalKey('guest') === guestKey;
                const assertWitnesses = async (expected: LocalEnvelope) => {
                    if (!current() || !equal(await readLocal('guest'), source)
                        || await readGuestKindeSourceCiphertextDigest() !== digestBefore
                        || await get<unknown>(escrowKey) !== escrowCiphertext
                        || !equal(await readGuestKindeAccountEscrow(owner), escrow)
                        || !equal(await readLocal(owner), validateLocalEnvelope(expected, owner))
                        || !current()) throw new KindeCandidateBoundaryError();
                };
                const verifyAccess = async () => {
                    const last = await readKindeCandidateAccess({
                        stillCurrent: current, send: checkedSend, browserCookies,
                    });
                    if (!current() || last.kind !== 'consent-confirmed'
                        || !equal(last.principal, first.principal)
                        || !equal(last.legalConsent, first.legalConsent)) throw new KindeCandidateBoundaryError();
                };
                await verifyAccess();
                if (originalImportAction) {
                    const result = await recoverOriginalGuestImport({
                        action: originalImportAction, account: accountArchive, original: escrow.data, guest: source.data,
                        catalog, legalConsent: first.legalConsent, csrfToken: fence.csrfToken,
                        send: checkedSend, current, assertWitnesses, verifyAccess,
                    });
                    const recovery = originalGuestRecoveryState(result.account);
                    const refreshed = result.account.guestKindeReconciliationProof!;
                    return { kind: 'guest-business-comparison-observed',
                        guestCiphertextMatchesEscrow: digestBefore === escrow.guestCiphertextDigest,
                        comparison, localAccountComparison,
                        ...(recovery ? { originalImportRecovery: recovery } : {}),
                        ...(result.checkpoint ? { currentD1Checkpoint: result.checkpoint,
                            historicalD1Readback: { d1Revision: refreshed.d1Revision, coverage: refreshed.coverage },
                            ...(refreshed.coverage === 'prefix' ? { originalImportCanStage: true as const } : {}) } : {}) };
                }
                const result = await resumeGuestKindeReconciliationBatch({
                    account: accountArchive, catalog, legalConsent: first.legalConsent, csrfToken: fence.csrfToken,
                    send: checkedSend, current, assertWitnesses, verifyAccess,
                });
                if (selectAccountAfterReadback) {
                    await finalizeAndSelectReconciledGuestAccount({
                        account: result, source, guestSession: guest, originalEscrowDigest: escrow.guestCiphertextDigest,
                        current, assertWitnesses,
                    });
                }
                const resumedBatch = guestKindeReconciliationBatchForRecovery(result);
                return { kind: 'guest-business-comparison-observed',
                    guestCiphertextMatchesEscrow: digestBefore === escrow.guestCiphertextDigest,
                    comparison, localAccountComparison, reconciliationBatch: resumedBatch,
                    ...(resumedBatch?.verifiedRevision !== undefined ? { reconciliationReadbackCurrent: true as const } : {}),
                    ...(selectAccountAfterReadback ? { accountModeSelected: true as const } : {}) };
            }
            let controlBefore: CloudReplicaControlSnapshot | null = null;
            let currentD1Checkpoint: GuestKindeCurrentCheckpointProof | undefined;
            let originalImportCanStage = false;
            let stagedAccount: LocalEnvelope | undefined;
            const transport = verifyCurrentD1Checkpoint
                ? createCloudflareReplicaTransport(checkedSend) : null;
            if (transport) {
                if (!historicalD1Readback || !accountArchive || !proof || !checked()) {
                    throw new KindeCandidateBoundaryError();
                }
                controlBefore = await transport.control();
                if (!checked() || controlBefore.uid !== first.principal.uid
                    || controlBefore.fenceEpoch !== first.principal.fenceEpoch
                    || controlBefore.consentRevision !== first.principal.healthConsentRevision
                    || controlBefore.revision < historicalD1Readback.d1Revision) {
                    throw new KindeCandidateBoundaryError();
                }
                // Guest-mode reads are permitted only here after the original
                // OAuth intent, both vaults and the historical ACK have matched.
                // Do not weaken the ordinary account-mode checkpoint bridge.
                const adk = await acquireCloudflareAccountKeyCandidate({
                    expected: { uid: first.principal.uid, fenceEpoch: first.principal.fenceEpoch,
                        consentRevision: first.principal.healthConsentRevision },
                    purpose: 'recovery-inspect', stillCurrent: checked,
                    csrfToken: () => fence.csrfToken, send: checkedSend,
                });
                try {
                    const scan = await transport.scanAll(64 * 1024 * 1024);
                    const checkpoint = await readAuthenticatedCloudflareCheckpoint(
                        async () => scan, first.principal.uid,
                        adk, first.principal.healthConsentRevision, checked,
                    );
                    if (!checked() || checkpoint.revision !== controlBefore.revision
                        || checkpoint.fenceEpoch !== controlBefore.fenceEpoch
                        || !checkpoint.documents.size) throw new KindeCandidateBoundaryError();
                    const checkpointDigest = await guestKindeCheckpointDigest(checkpoint, proof.d1Revision);
                    const prior = proof.currentCheckpoint;
                    if (prior && (checkpoint.revision < prior.revision
                        || (checkpoint.revision === prior.revision && checkpointDigest !== prior.checkpointDigest))) {
                        throw new KindeCandidateBoundaryError();
                    }
                    let successor = prior?.originalSuccessor === true;
                    if (proof.coverage === 'prefix' && !accountArchive.cloudflareDelivery) {
                        const originalData = UserDataSchema.parse({ ...structuredClone(escrow.data),
                            legalConsent: first.legalConsent }) as UserData;
                        const exact = proveGuestKindeImportPrefix(accountArchive,
                            originalData, checkpoint, controlBefore, catalog, true);
                        successor = !exact && !!proveGuestKindeImportPrefix(accountArchive,
                            originalData, checkpoint, controlBefore, catalog, true, scan);
                        originalImportCanStage = !!exact || successor;
                    }
                    const reconciliation = compareKindeGuestBusinessWithCloudCheckpoint(
                        escrow.data, source.data, accountArchive, checkpoint, proof.coverage, catalog, successor,
                    );
                    currentD1Checkpoint = { revision: checkpoint.revision,
                        documentCount: checkpoint.documents.size, checkpointDigest, comparison: reconciliation,
                        ...(successor ? { originalSuccessor: true } : {}) };
                    if (stageForCheckpointDigest !== undefined) {
                        if (stageForCheckpointDigest !== checkpointDigest
                            || !equal(proof.currentCheckpoint, currentD1Checkpoint)) {
                            throw new KindeCandidateBoundaryError();
                        }
                        stagedAccount = prepareGuestKindeReconciliationBatch({ account: accountArchive,
                            original: escrow.data, guest: source.data, checkpoint: currentD1Checkpoint, verified: checkpoint, scan,
                            control: controlBefore, catalog, adk, current: checked });
                    }
                } finally {
                    adk.fill(0);
                }
            }

            const last = await readKindeCandidateAccess({
                stillCurrent: checked, send: checkedSend, browserCookies,
            });
            if (!checked() || last.kind !== 'consent-confirmed'
                || !equal(last.principal, first.principal)
                || !equal(last.legalConsent, first.legalConsent)) {
                throw new KindeCandidateBoundaryError();
            }
            if (transport && controlBefore) {
                const controlAfter = await transport.control();
                if (!checked() || !equal(controlAfter, controlBefore)) {
                    throw new KindeCandidateBoundaryError();
                }
            }
            const latestSource = await readLocal('guest');
            const digestAfter = await readGuestKindeSourceCiphertextDigest();
            const latestEscrow = await readGuestKindeAccountEscrow(owner);
            const latestAccount = await readLocal(owner);
            if (historicalD1Readback && await get<unknown>(escrowKey) !== escrowCiphertext) {
                throw new KindeCandidateBoundaryError();
            }
            const latestIntent = inspectKindeGuestTransferReservation();
            if (!checked() || !guestCurrent()
                || latestIntent.kind !== 'own-tab' || latestIntent.expired
                || !equal(latestIntent.intent, originalIntent)
                || !equal(latestSource, source)
                || digestAfter !== digestBefore
                || !equal(latestEscrow, escrow)
                || !equal(latestAccount, accountArchive)
                || !equal(readVaultControl('guest'), guestVault)
                || requireUnlockedLocalKey('guest') !== guestKey) {
                throw new KindeCandidateBoundaryError();
            }
            if (digestBefore === escrow.guestCiphertextDigest
                && comparison.kind !== 'business-identical') {
                // Inconsistent AEAD/escrow provenance, not a conflict that
                // can be resolved by preferring either writer.
                throw new KindeCandidateBoundaryError();
            }
            if (selectEquivalentForCheckpointDigest !== undefined) {
                if (!accountArchive || !proof || !currentD1Checkpoint
                    || !equal(proof.currentCheckpoint, currentD1Checkpoint)
                    || currentD1Checkpoint.checkpointDigest !== selectEquivalentForCheckpointDigest
                    || comparison.kind !== 'business-identical') throw new KindeCandidateBoundaryError();
                const current = () => checked()
                    && equal(inspectKindeGuestTransferReservation(), latestIntent)
                    && equal(readVaultControl('guest'), guestVault)
                    && requireUnlockedLocalKey('guest') === guestKey;
                const assertWitnesses = async (expected: LocalEnvelope) => {
                    if (!current() || !equal(await readLocal('guest'), source)
                        || await readGuestKindeSourceCiphertextDigest() !== digestBefore
                        || await get<unknown>(escrowKey) !== escrowCiphertext
                        || !equal(await readGuestKindeAccountEscrow(owner), escrow)
                        || !equal(await readLocal(owner), validateLocalEnvelope(expected, owner))
                        || !current()) throw new KindeCandidateBoundaryError();
                };
                await finalizeEquivalentGuestAccount({
                    account: accountArchive, source, guestSession: guest, originalEscrowDigest: escrow.guestCiphertextDigest,
                    originalBusiness: escrow.data, checkpoint: currentD1Checkpoint, current, assertWitnesses,
                });
                return { kind: 'guest-business-comparison-observed', guestCiphertextMatchesEscrow: false,
                    comparison, localAccountComparison, accountModeSelected: true };
            }
            if (stagedAccount && accountArchive && proof) {
                const next = stagedAccount;
                if (await readGuestKindeSourceCiphertextDigest() !== digestBefore
                    || await get<unknown>(escrowKey) !== escrowCiphertext || !checked()) {
                    throw new KindeCandidateBoundaryError();
                }
                await updateArchiveRecord<LocalEnvelope>(owner, raw => {
                    if (!checked() || !equal(inspectKindeGuestTransferReservation(), latestIntent)
                        || !equal(readVaultControl('guest'), guestVault)
                        || requireUnlockedLocalKey('guest') !== guestKey
                        || !equal(validateLocalEnvelope(raw, owner), accountArchive)) {
                        throw new KindeCandidateBoundaryError();
                    }
                    return next;
                });
                if (!equal(await readLocal(owner), validateLocalEnvelope(next, owner))
                    || await readGuestKindeSourceCiphertextDigest() !== digestBefore
                    || await get<unknown>(escrowKey) !== escrowCiphertext || !checked()) {
                    throw new KindeCandidateBoundaryError();
                }
            } else if (currentD1Checkpoint && accountArchive && proof && !equal(proof.currentCheckpoint, currentD1Checkpoint)) {
                const revision = accountArchive.revision + 1;
                const updated = parseGuestKindeReconciliationProof({
                    ...proof, accountRevision: revision,
                    accountDigest: await guestKindeAccountBasisDigest(accountArchive, revision),
                    currentCheckpoint: currentD1Checkpoint,
                }, owner);
                // The evidence carries the exact guest/escrow/session digests
                // from the historical proof and never grants a future writer.
                // A race after this CAS makes it stale, not a merge entitlement.
                if (await readGuestKindeSourceCiphertextDigest() !== digestBefore
                    || await get<unknown>(escrowKey) !== escrowCiphertext || !checked()) {
                    throw new KindeCandidateBoundaryError();
                }
                await updateArchiveRecord<LocalEnvelope>(owner, raw => {
                    if (!checked() || !equal(inspectKindeGuestTransferReservation(), latestIntent)
                        || !equal(readVaultControl('guest'), guestVault)
                        || requireUnlockedLocalKey('guest') !== guestKey
                        || !equal(validateLocalEnvelope(raw, owner), accountArchive)) {
                        throw new KindeCandidateBoundaryError();
                    }
                    return { ...accountArchive, revision, guestKindeReconciliationProof: updated };
                });
                const persisted = await readLocal(owner);
                if (!equal(persisted, { ...accountArchive, revision, guestKindeReconciliationProof: updated })
                    || await readGuestKindeSourceCiphertextDigest() !== digestBefore
                    || await get<unknown>(escrowKey) !== escrowCiphertext || !checked()
                    || !equal(inspectKindeGuestTransferReservation(), latestIntent)) {
                    throw new KindeCandidateBoundaryError();
                }
            }
            return {
                kind: 'guest-business-comparison-observed',
                guestCiphertextMatchesEscrow:
                    digestBefore === escrow.guestCiphertextDigest,
                comparison,
                localAccountComparison,
                ...(originalImportRecovery ? { originalImportRecovery } : {}),
                ...(originalImportCanStage ? { originalImportCanStage: true as const } : {}),
                ...(historicalD1Readback && !stagedAccount ? { historicalD1Readback } : {}),
                ...(stagedAccount?.guestKindeReconciliationBatch
                    ? { reconciliationBatch: stagedAccount.guestKindeReconciliationBatch }
                    : batchAvailable && batch ? { reconciliationBatch: batch } : {}),
                ...(!stagedAccount && currentD1Checkpoint ? { currentD1Checkpoint }
                    : savedD1Checkpoint ? { savedD1Checkpoint } : {}),
            };
        } finally {
            grant.release();
        }
    });
}
