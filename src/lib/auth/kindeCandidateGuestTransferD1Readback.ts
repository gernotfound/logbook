import equal from 'fast-deep-equal';
import type { CachedGlobalCatalog, UserData } from '../../types';
import { createGuestKindeD1ReadFence } from './kindeCandidateGuestTransferD1ReadFence';
import { UserDataSchema } from '../schema';
import { sanitizeDocumentValues } from '../utils/object';
import { getCachedCatalog } from '../catalog/catalogService';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { importRecordForEscrow, sameGuestKindeImport } from '../sync/guestKindeAccountImportRecord';
import { readGuestKindeSourceCiphertextDigest } from '../sync/guestKindeSourceCiphertext';
import { inspectKindeCandidateCloudCheckpoint } from '../sync/kindeCandidateCheckpointBridge';
import type { AuthenticatedCloudflareCheckpoint } from '../sync/cloudReplicaCheckpoint';
import { createCloudflareReplicaTransport, type CloudReplicaCompleteScan, type CloudReplicaControlSnapshot } from '../sync/cloudReplicaTransport';
import { projectDocuments } from '../sync/documentProjection';
import { enforceMonthlyEntityTombstones } from '../sync/monthlyEntityTombstones';
import { diffDocuments } from '../sync/semanticProjection';
import { sequenceOperationsForBoundedTransactions } from '../sync/syncBatching';
import { proveGuestKindeImportPrefix } from '../sync/guestKindeImportPrefixProof';
import { provesGuestKindeOriginalSuccessor } from '../sync/guestKindeOriginalSuccessor';
import { normalizeGuestImportReadbackBusiness } from '../sync/guestKindeImportBusinessEquivalence';
import { readLocal } from '../sync/localArchiveBootstrap';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { parseSyncMeta } from '../sync/semanticProjection';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
import { userOwner } from '../sync/owner';
import { unlockVaultForOwner } from '../sync/secureArchiveSession';
import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    readKindeCandidateAccess, type KindeCandidateAccess,
} from './kindeCandidateClient';

type Confirmed = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>;
type Principal = Confirmed['principal'];

export type KindeGuestImportD1Readback =
    | { kind: 'account-ack-required' }
    // Local guest consent is withdrawn or cannot be read. An existing account
    // ACK is still retained, but this is not a D1 recovery confirmation.
    | { kind: 'guest-source-consent-unavailable' }
    | { kind: 'account-prefix-confirmed-guest-intact' | 'account-prefix-confirmed-guest-diverged'; revision: number; confirmedDocumentCount: number; remainingDocumentCount: number; remainingBatchCount: number }
    | { kind: 'reconciliation-required' }
    | { kind: 'account-readback-confirmed-guest-intact'; revision: number; documentCount: number }
    | { kind: 'account-readback-confirmed-guest-diverged'; revision: number; documentCount: number };

/**
 * Independent account evidence after a receipt has been ACKed locally:
 * compare a NEW complete ADK-authenticated D1 scan against both the account
 * baseline and the original guest escrow, including every causal document.
 * This is a temporary observation, never a guest cutover or purge capability.
 */
export function matchesOriginalImport(
    local: LocalEnvelope,
    source: UserData,
    checkpoint: AuthenticatedCloudflareCheckpoint,
    control: CloudReplicaControlSnapshot,
    catalog: CachedGlobalCatalog,
    allowUnchangedAdvancedCheckpoint = false,
    successorScan?: CloudReplicaCompleteScan,
): boolean {
    const ack = local.guestKindeD1Acknowledgement;
    const replica = local.replica;
    if (!ack || !replica || !local.guestKindeImport
        || local.guestKindeImport.uid !== ack.uid
        || local.guestKindeImport.sourceDigest !== ack.sourceDigest
        || local.guestKindeImport.intentId !== ack.intentId
        || local.consentRevision !== ack.consentRevision
        || ack.replica.slot !== replica.slot
        || ack.replica.replicaId !== replica.replicaId
        || ack.replica.generation !== replica.generation
        || local.pending.length !== 0 || local.cloudflareDelivery
        || local.cloudIntegrityFence || local.cloudflareReplicaClaim
        || local.cloudflareReplicaRetirement || local.cloudflareReplicaCancellation
        || !equal(
            sanitizeDocumentValues(local.data),
            sanitizeDocumentValues(source),
        )
        || control.uid !== ack.uid || control.revision < ack.revision
        || (!allowUnchangedAdvancedCheckpoint && control.revision !== ack.revision)
        || control.fenceEpoch !== ack.fenceEpoch
        || control.consentRevision !== ack.consentRevision
        || checkpoint.revision !== control.revision
        || checkpoint.fenceEpoch !== ack.fenceEpoch
        || checkpoint.consentRevision !== ack.consentRevision) {
        return false;
    }

    const active = control.replicas[ack.replica.slot];
    if (!active || active.status !== 'active'
        || active.replicaId !== ack.replica.replicaId
        || active.generation !== ack.replica.generation
        || active.lastSeq !== ack.lastSeq) {
        return false;
    }

    const localDocuments = projectDocuments(local.baseline, catalog);
    const accountDocuments = projectDocuments(local.data, catalog);
    const originalDocuments = projectDocuments(source, catalog);
    const empty = UserDataSchema.parse({ legalConsent: source.legalConsent }) as UserData;
    const from = projectDocuments(empty, catalog);
    const actor = replica.slot;
    const firstClock = { [actor]: 1 };
    const changes = enforceMonthlyEntityTombstones(
        from, originalDocuments,
        diffDocuments(from, originalDocuments, actor, 1, firstClock),
        actor, 1, firstClock,
    );
    const compiled = sequenceOperationsForBoundedTransactions(changes, actor, 0, {});
    const expectedSeqByPath = new Map<string, number>(
        compiled.operations.map(op => [op.docPath, op.seq]),
    );
    if (!localDocuments.size || (!successorScan && checkpoint.documents.size !== localDocuments.size)
        || accountDocuments.size !== localDocuments.size
        || originalDocuments.size !== localDocuments.size
        || Object.keys(local.syncMetaByDocument).length !== localDocuments.size
        || expectedSeqByPath.size !== localDocuments.size
        || compiled.actorSeq !== ack.lastSeq
        || compiled.actorSeq !== local.actorSeq
        || !equal(compiled.clock, local.clock)) {
        return false;
    }
    for (const [path, business] of originalDocuments) {
        const observed = checkpoint.documents.get(path);
        const localBusiness = localDocuments.get(path);
        const localMeta = local.syncMetaByDocument[path];
        if (!observed || !localBusiness || !localMeta
            || !equal(accountDocuments.get(path), business)) return false;
        // The schema-evolution gateway exposes metadata as unknown until
        // the causal protocol validator has admitted its full shape.
        let remoteMeta;
        try {
            remoteMeta = parseSyncMeta(successorScan ? localMeta : observed.sync);
        } catch {
            return false;
        }
        const writer = remoteMeta.writer;
        const observedBusiness = normalizeGuestImportReadbackBusiness(
            path, observed.business, business,
        );
        if (!writer
            || !equal(business, localBusiness)
            || (!successorScan && !equal(observedBusiness, business))
            || !equal(remoteMeta, localMeta)
            || writer.slot !== ack.replica.slot
            || writer.replicaId !== ack.replica.replicaId
            || writer.generation !== ack.replica.generation
            || writer.seq !== expectedSeqByPath.get(path)
            || writer.consentRevision !== ack.consentRevision) {
            return false;
        }
    }
    return !successorScan || provesGuestKindeOriginalSuccessor(
        local, originalDocuments, expectedSeqByPath, checkpoint, successorScan,
    );
}

/**
 * Read-only post-ACK candidate. A hash-bound receipt is necessary, but an
 * ACK alone cannot establish cloud recoverability. Never mutate D1, either
 * local owner archive, escrow, session grants or guest ciphertext here.
 * Source changes during the scan remain visible and block any future cutover.
 */
export async function inspectKindeGuestImportD1Readback({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<KindeGuestImportD1Readback> {
    const owner = userOwner(expected.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => fence.stillCurrent()
        && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision);
    const requireCurrent = () => {
        if (!current()) throw new KindeCandidateBoundaryError();
    };
    requireCurrent();
    const request = { stillCurrent: current, send, browserCookies };
    const first = await readKindeCandidateAccess(request);
    if (first.kind !== 'consent-confirmed'
        || !equal(first.principal, expected)) throw new KindeCandidateBoundaryError();
    requireCurrent();

    // A readback cannot create a fresh vault over absent or corrupt ciphertext.
    const grant = await unlockVaultForOwner(owner, current);
    const scoped = () => current() && grant.isCurrent();
    const requireScoped = () => {
        if (!scoped()) throw new KindeCandidateBoundaryError();
    };
    const readback = createGuestKindeD1ReadFence(scoped, send);
    try {
        requireScoped();
        const escrow = await readGuestKindeAccountEscrow(owner);
        const local = await readLocal(owner);
        requireScoped();
        if (!escrow || !local?.guestKindeImport
            || escrow.uid !== expected.uid
            || escrow.handoff.fenceEpoch !== expected.fenceEpoch
            || escrow.handoff.consentRevision !== expected.healthConsentRevision
            || !sameGuestKindeImport(local.guestKindeImport, importRecordForEscrow(escrow))
            || local.consentRevision !== expected.healthConsentRevision
            || !equal(local.data.legalConsent, first.legalConsent)) {
            throw new KindeCandidateBoundaryError();
        }
        if (!local.guestKindeD1Acknowledgement) {
            return { kind: 'account-ack-required' };
        }
        const ack = local.guestKindeD1Acknowledgement;
        if (ack.fenceEpoch !== expected.fenceEpoch || ack.consentRevision !== expected.healthConsentRevision) {
            throw new KindeCandidateBoundaryError();
        }
        if (!readback.current()) {
            requireScoped();
            return { kind: 'guest-source-consent-unavailable' };
        }
        const source = UserDataSchema.parse({
            ...structuredClone(escrow.data), legalConsent: first.legalConsent,
        }) as UserData;
        const guestDigestBefore = await readGuestKindeSourceCiphertextDigest();
        const catalog = await getCachedCatalog();
        requireScoped();
        if (!readback.current()) {
            return { kind: 'guest-source-consent-unavailable' };
        }
        const transport = createCloudflareReplicaTransport(readback.send);
        const control = await transport.control();
        requireScoped();
        if (!readback.current()) {
            return { kind: 'guest-source-consent-unavailable' };
        }
        if (control.uid !== expected.uid
            || control.revision !== ack.revision
            || control.fenceEpoch !== expected.fenceEpoch
            || control.consentRevision !== expected.healthConsentRevision) {
            return { kind: 'reconciliation-required' };
        }
        const observation = await inspectKindeCandidateCloudCheckpoint({
            expected, stillCurrent: readback.current, send: readback.send,
            browserCookies, keyPurpose: 'recovery-inspect',
        });
        requireScoped();
        if (!equal(observation.principal, expected)
            || !equal(observation.legalConsent, first.legalConsent)) {
            throw new KindeCandidateBoundaryError();
        }
        const again = await transport.control();
        const last = await readKindeCandidateAccess({
            ...request, send: readback.send, stillCurrent: readback.current,
        });
        requireScoped();
        if (last.kind !== 'consent-confirmed' || !equal(last.principal, expected)
            || !equal(last.legalConsent, first.legalConsent)) {
            throw new KindeCandidateBoundaryError();
        }
        if (!readback.current()) {
            return { kind: 'guest-source-consent-unavailable' };
        }
        // Observe local witnesses after the final network wait, not before it.
        // This is still a snapshot, not an atomic lock across D1 and the device.
        const guestDigestAfter = await readGuestKindeSourceCiphertextDigest();
        const afterLocal = await readLocal(owner);
        requireScoped();
        if (!readback.current()) {
            return { kind: 'guest-source-consent-unavailable' };
        }
        if (!equal(control, again) || !equal(local, afterLocal)) {
            return { kind: 'reconciliation-required' };
        }
        const intact = guestDigestBefore === escrow.guestCiphertextDigest
            && guestDigestAfter === escrow.guestCiphertextDigest;
        if (local.pending.length) {
            const prefix = proveGuestKindeImportPrefix(
                local, source, observation.checkpoint, control, catalog,
            );
            if (!prefix) return { kind: 'reconciliation-required' };
            return {
                kind: intact
                    ? 'account-prefix-confirmed-guest-intact'
                    : 'account-prefix-confirmed-guest-diverged',
                ...prefix,
            };
        }
        if (!matchesOriginalImport(local, source, observation.checkpoint, control, catalog)) {
            return { kind: 'reconciliation-required' };
        }
        return {
            kind: intact ? 'account-readback-confirmed-guest-intact'
                : 'account-readback-confirmed-guest-diverged',
            revision: ack.revision,
            documentCount: observation.checkpoint.documents.size,
        };
    } catch (error) {
        if (readback.guestConsentLostWhileCurrent()) {
            return { kind: 'guest-source-consent-unavailable' };
        }
        throw error;
    } finally {
        grant.release();
    }
}
