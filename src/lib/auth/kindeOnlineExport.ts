import equal from 'fast-deep-equal';
import { createBackup, decodeImport, prepareImport } from '../backup';
import { readStableDeviceRecovery } from '../backupDeviceSnapshot';
import { getCachedCatalog } from '../catalog/catalogService';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { captureKindeCandidateSessionFence, KindeCandidateBoundaryError, readPinnedKindeFitnessAccess } from './kindeCandidateClient';
import { isKindeSessionDeadlineCurrent } from './kindeCandidateSessionDeadline';
import { withKindeOnlineEditConnection } from './kindeBrowserLifecycle';
import { requestKindeCandidateJsonDownload } from './kindeCandidateJsonDownload';
import { acquireCloudflareAccountKeyCandidate } from '../sync/cloudflareAccountKeyCandidate';
import { authenticatedIdentitySource } from '../sync/authenticatedIdentitySource';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
import { userOwner } from '../sync/owner';
import { requireUnlockedLocalKey } from '../sync/secureArchiveSession';
import { observeArchiveRecord } from '../sync/secureArchiveRepository';
import { validateLocalEnvelope } from '../sync/localEnvelopeValidation';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { captureOnlineLocalSession, comparablePortableBusiness, onlineBusiness,
    parseOnlineRecoveryArchive, readCompleteOnlineSnapshot, type OnlineSessionScope } from '../sync/onlineSessionLocal';
import { createOnlineSessionTransport } from '../sync/onlineSessionTransport';
import { observeOnlineWriteProtocol } from '../sync/onlineSessionConversion';

type Options = Parameters<typeof readPinnedKindeFitnessAccess>[0];
type Mode = 'portable' | 'separate-evidence' | 'device-evidence';
const MAX_JSON_BYTES = 64 * 1024 * 1024;
type ExportResult = { filename: string; json: string };

function fail(): never {
    throw new KindeCandidateBoundaryError();
}

async function observeDevice(scope: OnlineSessionScope) {
    if (!scope.current() || !scope.online()) fail();
    const record = await observeArchiveRecord(scope.owner);
    const raw = record?.value;
    const online = raw && typeof raw === 'object' && 'version' in raw && raw.version === 6
        ? parseOnlineRecoveryArchive(raw, scope) : undefined;
    const legacy = raw !== undefined && !online ? validateLocalEnvelope(raw, scope.owner) : undefined;
    if (raw !== undefined && !online && (!legacy || legacy.consentRevision !== scope.consentRevision)) fail();
    const escrow = await readGuestKindeAccountEscrow(scope.owner);
    if (escrow && escrow.handoff.consentRevision !== scope.consentRevision) fail();
    const device = readStableDeviceRecovery(scope.owner);
    if (!scope.current() || !scope.online()) fail();
    return { record, online, legacy, escrow, device };
}

type Device = Awaited<ReturnType<typeof observeDevice>>;
function assertNoUnresolvedIntent(device: Device) {
    const { online, legacy, escrow } = device;
    // A P3 record left after the remote switch is evidence, not the current
    // authoritative local copy. Do not silently interpret it as a V6 backup.
    if (legacy || online?.pending || online?.recovery?.length || online?.guestImport?.state === 'staged') fail();
    const original = online?.legacyRecovery && validateLocalEnvelope(online.legacyRecovery, online.owner);
    if (original && (original.pending.length || original.cloudflareDelivery || original.cloudflareReplicaClaim
        || original.cloudflareReplicaRetirement || original.cloudflareReplicaCancellation
        || original.cloudIntegrityFence || original.archivedConsentJournals?.length
        || original.retiredReplicaConflictCapsule || original.retiredReplicaTransferDraft
        || original.data.pendingConflicts || (original.guestKindeImport && !original.guestKindeCompletion))) fail();
    if (escrow) {
        const marker = online?.guestImport ?? original?.guestKindeCompletion ?? original?.guestKindeEmptyRegistration;
        if (!marker || marker.intentId !== escrow.handoff.intentId
            || marker.sourceDigest !== escrow.handoff.sourceDigest
            || marker.guestGeneration !== escrow.handoff.guestGeneration
            || marker.guestCiphertextDigest !== escrow.guestCiphertextDigest) fail();
    }
}

function serialize(payload: unknown) {
    const json = JSON.stringify(payload, null, 2);
    if (typeof json !== 'string' || new TextEncoder().encode(json).byteLength > MAX_JSON_BYTES) fail();
    return json;
}

/** Explicit, read-only export. Borrow the already-unlocked DEK and acquire
 * only an existing ADK (recovery-inspect). Never bootstrap, refresh, claim,
 * resume a pending write or manufacture a complete backup from local evidence.
 * Local-only evidence can be saved independently of an unavailable cloud scan,
 * but still requires current trusted account consent and the original vault. */
async function prepareOnlineExport(options: Options, mode: Mode): Promise<ExportResult> {
    return withKindeOnlineEditConnection(async connected => {
        const expected = { ...options.expected };
        const owner = userOwner(expected.uid);
        const send = options.send ?? fetch;
        const browserCookies = options.browserCookies ?? (() => document.cookie);
        const fence = captureKindeCandidateSessionFence({ stillCurrent: options.stillCurrent, browserCookies });
        const key = requireUnlockedLocalKey(owner);
        const current = () => {
            try {
                return connected() && fence.stillCurrent() && !authenticatedIdentitySource.hasReader()
                    && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision)
                    && requireUnlockedLocalKey(owner) === key;
            } catch { return false; }
        };
        const access = await readPinnedKindeFitnessAccess({ expected, send, browserCookies, stillCurrent: current });
        if (access.recoveryGeneration === undefined || !current()) fail();
        const scope = await captureOnlineLocalSession({ ...expected, recoveryGeneration: access.recoveryGeneration },
            () => current() && isKindeSessionDeadlineCurrent(access.sessionDeadline), browserCookies, connected);
        const check = () => { if (!scope.current() || !scope.online()) fail(); };
        const startedAt = new Date().toISOString();
        const before = await observeDevice(scope);
        const assertStable = async () => {
            check();
            const after = await observeDevice(scope);
            if (!equal(before, after)) fail();
            check();
        };
        const recheck = async () => {
            const last = await readPinnedKindeFitnessAccess({ expected, send, browserCookies, stillCurrent: scope.current });
            if (last.recoveryGeneration !== scope.recoveryGeneration || !equal(last.legalConsent, access.legalConsent)) fail();
            check();
        };
        const local = { envelope: before.record?.value ?? null, recovery: before.device, guestEscrow: before.escrow };
        const exportedAt = new Date().toISOString();
        const evidence = {
            format: 'thelogbook-online-recovery-evidence', version: 1, syncProtocolVersion: 4,
            owner, exportedAt, coverage: { scope: mode === 'device-evidence' ? 'device-only' : 'separate-cloud-and-device-evidence',
                restorableBackup: false, atomicAcrossSources: false },
            device: local,
        };
        if (mode === 'device-evidence') {
            if (!before.record && !before.escrow && !Object.keys(before.device).length) fail();
            const json = serialize(evidence);
            await recheck();
            await assertStable();
            return { filename: 'thelogbook_recupero_dispositivo_' + exportedAt.slice(0, 10) + '.json', json };
        }
        if (mode === 'portable') assertNoUnresolvedIntent(before);
        const accountKey = await acquireCloudflareAccountKeyCandidate({
            expected: { uid: scope.uid, fenceEpoch: scope.fenceEpoch, consentRevision: scope.consentRevision },
            purpose: 'recovery-inspect', stillCurrent: scope.current, csrfToken: () => scope.csrfToken, send,
        });
        try {
            check();
            const transport = createOnlineSessionTransport(send);
            const snapshot = await readCompleteOnlineSnapshot(scope, accountKey, transport);
            // Preserve each document with its real revision and business data.
            // No causal fields from P3 or unconfirmed local values are invented.
            const cloud = { revision: snapshot.revision, fenceEpoch: scope.fenceEpoch,
                consentRevision: scope.consentRevision, recoveryGeneration: scope.recoveryGeneration,
                documents: snapshot.documents };
            let json: string;
            if (mode === 'portable') {
                if (before.online && (before.online.serverRevision !== snapshot.revision
                    || !equal([...before.online.documents].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
                        snapshot.documents))) fail();
                const catalog = await getCachedCatalog();
                check();
                const data = onlineBusiness(snapshot, access.legalConsent, catalog);
                const months = [...new Set(snapshot.documents.filter(doc => doc.path !== '').map(doc => doc.path.split('/')[1]))].sort();
                const backup = createBackup(data, owner, {
                    scope: 'cloud-and-device', months, readStartedAt: startedAt, readCompletedAt: new Date().toISOString(),
                }, { envelope: local.envelope, device: local.recovery, guestEscrow: local.guestEscrow,
                    cloudDocuments: Object.fromEntries(snapshot.documents.map(doc => [doc.path, doc])),
                    cloudCheckpoint: { revision: cloud.revision, fenceEpoch: cloud.fenceEpoch,
                        consentRevision: cloud.consentRevision, recoveryGeneration: cloud.recoveryGeneration },
                }, 4);
                const decoded = decodeImport(backup, owner);
                const clean = UserDataSchema.parse({ legalConsent: access.legalConsent }) as unknown as UserData;
                const rehearsal = prepareImport(clean, decoded.data, 'restore', decoded.coverage);
                if (!equal(comparablePortableBusiness(rehearsal.data), comparablePortableBusiness(data))) fail();
                json = serialize(backup);
            } else {
                json = serialize({ ...evidence, cloud, coverage: { ...evidence.coverage, cloudCompleteAtObservedRevision: true } });
            }
            // Pin the observed head again after serialization. A concurrent
            // server edit or Recovery generation change invalidates this file.
            const head = await observeOnlineWriteProtocol(scope, transport);
            if (head.writeProtocol !== 4 || head.revision !== snapshot.revision) fail();
            await recheck();
            await assertStable();
            return { filename: (mode === 'portable' ? 'thelogbook_backup_' : 'thelogbook_recupero_')
                + exportedAt.slice(0, 10) + '.json', json };
        } finally { accountKey.fill(0); }
    });
}

export function prepareKindeOnlinePortableBackupJson(options: Options) {
    return prepareOnlineExport(options, 'portable');
}
export function prepareKindeOnlineRecoveryEvidenceJson(options: Options) {
    return prepareOnlineExport(options, 'separate-evidence');
}
export function prepareKindeOnlineDeviceEvidenceJson(options: Options) {
    return prepareOnlineExport(options, 'device-evidence');
}

export function requestKindeOnlineExportDownload(options: Options, mode: Mode) {
    const browserCookies = options.browserCookies ?? (() => document.cookie);
    return requestKindeCandidateJsonDownload({
        browserCookies, stillCurrent: options.stillCurrent,
        prepare: stillCurrent => prepareOnlineExport({ ...options, browserCookies, stillCurrent }, mode),
    });
}
