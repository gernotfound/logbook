import equal from 'fast-deep-equal';
import { withKindeOnlineEditConnection } from './kindeBrowserLifecycle';
import { decodeImport, prepareImport } from '../backup';
import type { UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { sanitizeDocumentValues } from '../utils/object';
import { captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    type KindeCandidateAccess } from './kindeCandidateClient';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
import { prepareKindeCandidateOwner } from '../sync/kindeCandidateOwnerBootstrap';
import { hydrateKindeCandidateArchive } from '../sync/kindeCandidateArchiveHydration';
import { deliverKindeCandidateJournal } from '../sync/kindeCandidateJournalBridge';
import { readLocal } from '../sync/localArchiveBootstrap';
import { commitLocal } from '../sync/localSnapshotCommit';
import { coversVectorClock, type SemanticOperation } from '../sync/semanticProjection';
import { assertDurableProjection } from '../sync/localJournalProjectionIntegrity';
import { userOwner } from '../sync/owner';
import { unlockVaultForOwner, requireUnlockedLocalKey } from '../sync/secureArchiveSession';

type Principal = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>['principal'];
type RestoreOutcome =
    | { kind: 'cancelled' }
    | { kind: 'already-current' }
    | { kind: 'local-metadata-restored' }
    | { kind: 'local-pending'; pendingCount: number }
    | { kind: 'cloud-acknowledged' }
    | { kind: 'cloud-acknowledged-with-other-edits' };
type RestoreOptions = {
    backup: unknown;
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
    confirm?: (summary: string) => Promise<boolean>;
};

function requireCurrent(guard: () => boolean): void {
    if (!guard()) throw new KindeCandidateBoundaryError();
}

const parse = (value: unknown) => UserDataSchema.parse(value) as unknown as UserData;
// IndexedDB seals the JSON form: undefined object properties do not survive encryption.
const canonicalBusiness = (value: UserData) => sanitizeDocumentValues(parse(value));
const sameBusiness = (left: UserData, right: UserData) => equal(canonicalBusiness(left), canonicalBusiness(right));
const includesOperation = (pending: readonly SemanticOperation[], operation: SemanticOperation) =>
    pending.some(candidate => equal(candidate, operation));


/**
 * Candidate-only restore for an already consented Kinde owner. It first
 * bootstraps and reconciles the existing D1 vault, then writes business and
 * semantic journal in ONE encrypted IndexedDB transaction. No imported
 * consent, device drafts, replica identity, old journal or cloud ACK is adopted.
 *
 * A failed delivery leaves the journal/staged ciphertext intact. The next
 * prepareKindeCandidateOwner(drainPendingJournal:true) resumes its original
 * batch before another restore can be prepared. The public fitness Settings
 * invokes this entrypoint only through the consented session action.
 */
export function restoreKindeCandidateBackup(options: RestoreOptions): Promise<RestoreOutcome> {
    return withKindeOnlineEditConnection(connected => applyKindePortableFile(options, 'restore', connected));
}

export function importKindeCandidateBackup(options: RestoreOptions & { confirm: NonNullable<RestoreOptions['confirm']> }): Promise<RestoreOutcome> {
    return withKindeOnlineEditConnection(connected => applyKindePortableFile(options, 'merge', connected));
}

async function applyKindePortableFile({
    backup, expected, stillCurrent, send = fetch, browserCookies = () => document.cookie, confirm,
}: RestoreOptions, mode: 'restore' | 'merge', connected: () => boolean): Promise<RestoreOutcome> {
    requireCurrent(connected);
    const principal = { ...expected };
    const owner = userOwner(principal.uid);
    // Restore keeps its full same-owner coverage requirement. Incremental
    // import accepts the public share format or an attributable own backup,
    // never a foreign or anonymous personal archive.
    if (!backup || typeof backup !== 'object' || Array.isArray(backup)) throw new KindeCandidateBoundaryError();
    const header = backup as { owner?: unknown; type?: unknown };
    if (!(header.type === 'backup' && header.owner === owner)
        && !(mode === 'merge' && header.type === 'share')) throw new KindeCandidateBoundaryError();
    const decoded = decodeImport(backup, owner);
    if (decoded.ownerUnknown || (mode === 'restore' && (decoded.share || decoded.coverage?.scope !== 'cloud-and-device'))
        || (mode === 'merge' && !confirm)) throw new KindeCandidateBoundaryError();

    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => fence.stillCurrent()
        && isKindeAccountLocalFitnessClear(owner, principal.healthConsentRevision);
    requireCurrent(current);
    const request = { expected: principal, stillCurrent: current, send, browserCookies };
    // The bootstrap is responsible for trusted consent, current ADK/AEAD
    // hydration, replica claim and recovery of any prior ambiguous delivery.
    // It releases its own grant; this operation acquires a separate scoped one.
    const ready = await prepareKindeCandidateOwner({
        ...request, drainPendingJournal: true, retainDeviceVault: false,
    });
    requireCurrent(current);
    if (ready.kind !== 'candidate-observed' || ready.journalDrained !== true
        || ready.checkpointRevision === null
        || (ready.replicaOutcome !== 'adopted' && ready.replicaOutcome !== 'already-active')) {
        throw new Error('Ripristino sospeso: replica o precedente journal non riconciliati.');
    }
    const grant = await unlockVaultForOwner(owner, current);
    try {
        // A concurrent tab can invalidate the just-unwrapped key before the
        // first inspection. That inspection must already be under this grant's
        // finally, otherwise the tab retains a decrypted DEK on failure.
        const deviceKey = requireUnlockedLocalKey(owner);
        const scoped = () => {
            try { return current() && grant.isCurrent() && requireUnlockedLocalKey(owner) === deviceKey; }
            catch { return false; }
        };
        requireCurrent(scoped);
        // Refresh against a complete authenticated cloud scan. A concurrent
        // remote edit after this point will still be rejected by the D1 revision
        // guard during delivery, not silently overwritten by a fabricated ACK.
        const hydrated = await hydrateKindeCandidateArchive({
            ...request, stillCurrent: scoped,
        });
        let before = hydrated.envelope;
        const assertClean = (archive: typeof before) => {
            requireCurrent(scoped);
            if (!archive.replica || archive.replica.leaseUntilMs <= Date.now()
                || archive.actorId !== archive.replica.slot
                || archive.consentRevision !== principal.healthConsentRevision
                || archive.pending.length !== 0 || !sameBusiness(archive.data, archive.baseline)
                || archive.cloudIntegrityFence || archive.cloudflareDelivery
                || archive.cloudflareReplicaClaim || archive.cloudflareReplicaRetirement
                || (archive.archivedConsentJournals?.length ?? 0) !== 0) {
                throw new Error('Archivio Kinde non pulito: operazione sospesa senza sostituzioni.');
            }
        };
        assertClean(before);
        const prepared = prepareImport(before.data, decoded.data, mode, decoded.coverage);
        const restored = canonicalBusiness(prepared.data);
        if (confirm) {
            const summary = (mode === 'merge' ? 'Importazione incrementale' : 'Ripristino') + ': '
                + (restored.library?.length ?? 0) + ' esercizi, ' + (restored.routines?.length ?? 0)
                + ' schede, ' + (restored.trainingCycles?.length ?? 0) + ' cicli, '
                + (restored.history?.length ?? 0) + ' allenamenti e '
                + Object.keys(restored.nutrition ?? {}).length + ' giornate dopo l’operazione.\n'
                + prepared.collisions + ' collisioni su identificativi o giornate.\n'
                + (mode === 'merge' ? 'I valori esistenti vengono conservati.' : 'I campi presenti nel file sostituiranno quelli correnti.')
                + '\nConsenso, sessioni e prove di recupero device non vengono importati. Procedere?';
            const accepted = await confirm(summary);
            requireCurrent(scoped);
            if (!accepted) return { kind: 'cancelled' };
            requireCurrent(connected);
            const latest = await readLocal(owner);
            requireCurrent(scoped);
            if (!latest || latest.revision !== before.revision || !sameBusiness(latest.data, before.data)) {
                throw new Error('Archivio cambiato durante l’anteprima. Ripeti l’operazione.');
            }
            // Revalidate the exact preview against the authenticated cloud
            // checkpoint as well as the local revision after the user waits.
            const fresh = await hydrateKindeCandidateArchive({ ...request, stillCurrent: scoped });
            assertClean(fresh.envelope);
            if (fresh.checkpointRevision !== hydrated.checkpointRevision
                || !sameBusiness(fresh.envelope.data, before.data)
                || !equal(fresh.envelope.replica, before.replica)) {
                throw new Error('Archivio cambiato durante l’anteprima. Ripeti l’operazione.');
            }
            before = fresh.envelope;
        }
        const replica = before.replica;
        if (!replica) throw new KindeCandidateBoundaryError();
        await assertDurableProjection(before.data, restored,
            before.actorId, before.actorSeq, before.clock);
        requireCurrent(scoped);
        const operations = await commitLocal(owner, restored, before.data, () => connected() && scoped(),
            before.revision, { pendingConflicts: restored.pendingConflicts });
        requireCurrent(scoped);
        const committed = await readLocal(owner);
        if (!scoped() || !committed || !sameBusiness(committed.data, restored)
            || !operations.every(op => includesOperation(committed.pending, op))) {
            throw new Error('Ripristino locale non verificato: conservare il backup e il journal.');
        }
        if (!operations.length) {
            // pendingConflicts is deliberately device-local. A metadata-only
            // restoration writes an encrypted revision without any cloud dot.
            return sameBusiness(before.data, restored)
                ? { kind: 'already-current' }
                : { kind: 'local-metadata-restored' };
        }

        const delivery = await deliverKindeCandidateJournal({
            stillCurrent: scoped, send, browserCookies,
        });
        requireCurrent(scoped);
        const after = await readLocal(owner);
        requireCurrent(scoped);
        if (!after || after.owner !== owner || after.consentRevision !== before.consentRevision
            || !equal(after.data.legalConsent, before.data.legalConsent)
            || after.replica?.replicaId !== replica.replicaId
            || after.replica.generation !== replica.generation || after.replica.slot !== replica.slot
            || after.cloudIntegrityFence || after.cloudflareReplicaClaim || after.cloudflareReplicaRetirement) {
            throw new KindeCandidateBoundaryError();
        }
        // Another edit can land after the restore's D1 commit, before its
        // receipt is applied locally. Attribute the result to the restore's
        // exact operations, never to the total journal or the latest UI data.
        const waiting = new Set(operations.filter(op => includesOperation(after.pending, op)));
        const covered = (op: SemanticOperation) => {
            const meta = after.syncMetaByDocument[op.docPath];
            return Boolean(meta && coversVectorClock(meta.clock, op.clock));
        };
        if (delivery === 'acknowledged' && waiting.size === 0 && operations.every(covered)) {
            return !after.pending.length && !after.cloudflareDelivery
                && sameBusiness(after.data, restored) && sameBusiness(after.baseline, restored)
                ? { kind: 'cloud-acknowledged' }
                : { kind: 'cloud-acknowledged-with-other-edits' };
        }
        if (waiting.size > 0 && operations.every(op => waiting.has(op) || covered(op))) {
            return { kind: 'local-pending', pendingCount: waiting.size };
        }
        throw new KindeCandidateBoundaryError();
    } finally {
        grant.release();
    }
}
