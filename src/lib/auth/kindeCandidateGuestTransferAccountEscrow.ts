import equal from 'fast-deep-equal';
import { withKindeOnlineEditConnection } from './kindeBrowserLifecycle';
import { del, get } from 'idb-keyval';
import type { UserData } from '../../types';
import { UserDataSchema } from '../schema';
import { hasUserData } from '../merge';
import { getCachedCatalog } from '../catalog/catalogService';
import { applyRemoteDocuments, type DocumentData } from '../sync/documentProjection';
import { inspectKindeCandidateCloudCheckpoint } from '../sync/kindeCandidateCheckpointBridge';
import { commitLocal } from '../sync/localSnapshotCommit';
import { assertDurableProjection } from '../sync/localJournalProjectionIntegrity';
import {
    readGuestKindeSourceCiphertextDigest, assertGuestKindeSourceCiphertextUnchanged,
    inspectGuestKindeSourceCiphertextStatus,
    isGuestKindeTransferHealthConsentClear,
} from '../sync/guestKindeSourceCiphertext';
import { sanitizeDocumentValues } from '../utils/object';
import { importRecordForEscrow, sameGuestKindeImport } from '../sync/guestKindeAccountImportRecord';
import { inspectKindeGuestTransferCollision } from './kindeCandidateGuestTransferCollision';
import { readBrowserValueStrict } from '../sync/browserStorage';
import { isAccountDeletionPending } from '../sync/accountGate';
import { guestKindeAccountEscrowStorageKey, type GuestKindeAccountEscrowRecord } from '../sync/guestKindeAccountEscrowRecord';
import {
    readGuestKindeAccountEscrow, stageGuestKindeAccountEscrow,
} from '../sync/guestKindeAccountEscrowRepository';
import { withGuestLifecycleLock } from '../sync/guestLifecycleLock';
import { readLocal } from '../sync/localArchiveBootstrap';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
import { userOwner } from '../sync/owner';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { captureSession, isActiveGuestSession, isCurrentSession } from '../sync/session';
import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    readKindeCandidateAccess, type KindeCandidateAccess,
} from './kindeCandidateClient';
import { readKindeGuestTransferIntentForOwnTab } from './kindeCandidateGuestTransferIntent';
import { assertGuestTransferSessionWitness } from './kindeCandidateGuestTransferPreflight';
import { inspectStagedKindeGuestHandoff } from './kindeCandidateGuestTransferHandoff';

type Confirmed = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>;
type Principal = Confirmed['principal'];

function verifyAccess(
    access: KindeCandidateAccess, expected: Principal, legal?: Confirmed['legalConsent'],
): asserts access is Confirmed {
    if (access.kind !== 'consent-confirmed'
        || !equal(access.principal, expected)
        || (legal !== undefined && !equal(access.legalConsent, legal))) {
        throw new KindeCandidateBoundaryError();
    }
}

/** Pre-cutover account escrow safety: does not treat guest mode as account fitness permission. */
export function accountLocallySafe(owner: string, revision: number): boolean {
    try {
        if (isAccountDeletionPending(owner)
            || readBrowserValueStrict(`logbook:v2:${owner}:health-consent-withdrawal`) !== null) return false;
        const generation = readBrowserValueStrict(`logbook:v2:${owner}:health-consent-generation`);
        return generation === null || generation === String(revision);
    } catch { return false; }
}

/**
 * Prepare the ACCOUNT-owned escrow while the guest still exists and is active.
 * This initial pre-cutover preparation writes no account business envelope
 * or journal and cannot claim a replica
 * or send health data to D1. The owner DEK is independent of the guest DEK.
 *
 * The escrow is an immutable encrypted witness, not a transfer grant. A future
 * owner switch MUST independently ensure the guest snapshot was frozen and a
 * verified account checkpoint/consent is still current. No owner switch is
 * implemented here.
 */
export async function stageKindeGuestAccountEscrow({
    stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<Readonly<GuestKindeAccountEscrowRecord>> {
    const guest = captureSession();
    const guestCurrent = () => {
        try {
            return stillCurrent() && guest.owner === 'guest'
                && isCurrentSession(guest) && isActiveGuestSession()
                && readBrowserValueStrict('logbook:v2:guest:health-consent-withdrawal') === null;
        } catch { return false; }
    };
    const fence = captureKindeCandidateSessionFence({ stillCurrent: guestCurrent, browserCookies });
    if (!fence.stillCurrent()) throw new KindeCandidateBoundaryError();

    const pre = await inspectStagedKindeGuestHandoff(fence.stillCurrent);
    if (pre.kind !== 'staged' || pre.source !== 'intact') throw new KindeCandidateBoundaryError();
    const marker = pre.record;
    const intent = readKindeGuestTransferIntentForOwnTab();
    if (!intent || intent.mode !== 'register' || intent.id !== marker.intentId
        || !equal(intent.source, {
            guestGeneration: marker.guestGeneration,
            sourceRevision: marker.sourceRevision,
            vaultEpoch: marker.vaultEpoch,
            guestConsentMarker: marker.guestConsentMarker,
        })) throw new KindeCandidateBoundaryError();

    const request = { stillCurrent: fence.stillCurrent, send, browserCookies };
    const first = await readKindeCandidateAccess(request);
    if (first.kind !== 'consent-confirmed'
        || first.principal.uid !== marker.targetUid
        || first.principal.fenceEpoch !== marker.fenceEpoch
        || first.principal.healthConsentRevision !== marker.consentRevision) {
        throw new KindeCandidateBoundaryError();
    }
    await assertGuestTransferSessionWitness(intent, first.principal, fence, send);
    const owner = userOwner(first.principal.uid);
    const safe = () => fence.stillCurrent()
        && accountLocallySafe(owner, first.principal.healthConsentRevision);
    if (!safe()) throw new KindeCandidateBoundaryError();

    // Provision only the destination DEVICE vault; this does not initialize
    // account fitness data, a causal actor, a consent grant or replica state.
    const grant = await createAndMigrateVault(owner, safe);
    const scoped = () => safe() && grant.isCurrent();
    try {
        if (!scoped()) throw new KindeCandidateBoundaryError();
        const second = await readKindeCandidateAccess({
            stillCurrent: scoped, send, browserCookies,
        });
        verifyAccess(second, first.principal, first.legalConsent);

        const saved = await withGuestLifecycleLock(async () => {
            if (!scoped()) throw new KindeCandidateBoundaryError();
            const guestDigest = await readGuestKindeSourceCiphertextDigest();
            const check = await inspectStagedGuestWhileLocked();
            if (!scoped() || guestDigest !== await readGuestKindeSourceCiphertextDigest()
                || !check || !equal(check.guestKindeHandoff, marker)
                || check.revision !== marker.stagedRevision) {
                throw new KindeCandidateBoundaryError();
            }
            const data = structuredClone(check.data);
            delete data.legalConsent;
            const candidate: GuestKindeAccountEscrowRecord = {
                format: 2, owner, uid: first.principal.uid,
                handoff: { ...marker }, guestCiphertextDigest: guestDigest,
                // The authenticated source is JSON data; do not carry
                // undefined or guest legal-consent fields into the destination.
                data: JSON.parse(JSON.stringify(data)) as UserData,
                writtenAt: new Date().toISOString(),
            };
            const durable = await stageGuestKindeAccountEscrow(owner, candidate, scoped);
            await assertGuestKindeSourceCiphertextUnchanged(guestDigest, scoped);
            return durable;
        });
        const after = await inspectStagedKindeGuestHandoff(scoped);
        if (after.kind !== 'staged' || after.source !== 'intact'
            || !equal(after.record, marker)) {
            // Escrow may be durable but stale; preserve it for explicit
            // recovery, never claim a successful transfer.
            throw new KindeCandidateBoundaryError();
        }
        const checked = await readGuestKindeAccountEscrow(owner);
        await assertGuestKindeSourceCiphertextUnchanged(saved.guestCiphertextDigest, scoped);
        if (!scoped() || !checked || !equal(checked, saved)) {
            throw new KindeCandidateBoundaryError();
        }
        return checked;
    } finally {
        grant.release();
    }
}

/** Internal checked guest read; call only under the guest lifecycle Web Lock.
 * Its source must still be revalidated after the owner escrow write. */
async function inspectStagedGuestWhileLocked() {
    return readLocal('guest');
}

export type KindeAccountGuestEscrowObservation =
    | { kind: 'absent' }
    | { kind: 'sealed-account-escrow'; owner: string; uid: string;
        intentId: string; sourceDigest: string;
        source: 'intact' | 'changed-requires-new-choice' | 'absent'; business: UserData };

/**
 * Read the escrow AFTER an authenticated owner switch / reload. A new
 * Kinde session and independently trusted account consent are required,
 * as well as an unlocked owner device vault. This read is not authorization
 * to import, replay, acknowledge or purge any guest records.
 */
export async function inspectKindeGuestAccountEscrow({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<KindeAccountGuestEscrowObservation> {
    const owner = userOwner(expected.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => fence.stillCurrent()
        && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision);
    if (!current()) throw new KindeCandidateBoundaryError();
    const first = await readKindeCandidateAccess({
        stillCurrent: current, send, browserCookies,
    });
    verifyAccess(first, expected);
    if (!current()) throw new KindeCandidateBoundaryError();
    const grant = await createAndMigrateVault(owner, current);
    const scoped = () => current() && grant.isCurrent();
    try {
        if (!scoped()) throw new KindeCandidateBoundaryError();
        const stored = await readGuestKindeAccountEscrow(owner);
        if (!scoped()) throw new KindeCandidateBoundaryError();
        const second = await readKindeCandidateAccess({
            stillCurrent: scoped, send, browserCookies,
        });
        verifyAccess(second, expected, first.legalConsent);
        if (!stored) return { kind: 'absent' };
        if (stored.uid !== expected.uid
            || stored.handoff.fenceEpoch !== expected.fenceEpoch
            || stored.handoff.consentRevision !== expected.healthConsentRevision) {
            throw new KindeCandidateBoundaryError();
        }
        const source = await inspectGuestKindeSourceCiphertextStatus(
            stored.guestCiphertextDigest, scoped,
        );
        if (!scoped()) throw new KindeCandidateBoundaryError();
        return {
            kind: 'sealed-account-escrow', source,
            owner, uid: stored.uid, intentId: stored.handoff.intentId,
            sourceDigest: stored.handoff.sourceDigest,
            business: structuredClone(stored.data),
        };
    } finally {
        grant.release();
    }
}

/**
 * Explicit cancellation of the ACCOUNT encrypted escrow while the guest is
 * still active. The guest record is deliberately not removed here: its own
 * separately confirmed retirement must follow. A lost delete response is
 * safely repeatable because the guest lifecycle lock serializes staging and
 * cancellation, and the original guest archive remains unchanged.
 *
 * This requires independently trusted Kinde account consent/identity, never
 * the guest legal consent. Revoked/deleting accounts use the rights/erasure
 * route instead; this candidate helper does not bypass that boundary.
 */
export async function retireKindeGuestAccountEscrowExplicitly({
    intentId, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: {
    intentId: string;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<void> {
    if (!/^[0-9a-f]{32}$/.test(intentId)) throw new KindeCandidateBoundaryError();
    const session = captureSession();
    const currentGuest = () => stillCurrent() && session.owner === 'guest'
        && isCurrentSession(session) && isActiveGuestSession();
    const fence = captureKindeCandidateSessionFence({
        stillCurrent: currentGuest, browserCookies,
    });
    const guest = await readLocal('guest');
    const marker = guest?.guestKindeHandoff;
    if (!fence.stillCurrent() || !marker || marker.intentId !== intentId
        || marker.guestGeneration !== session.guestSessionId) {
        throw new KindeCandidateBoundaryError();
    }
    const owner = userOwner(marker.targetUid);
    const safe = () => fence.stillCurrent()
        && accountLocallySafe(owner, marker.consentRevision);
    if (!safe()) throw new KindeCandidateBoundaryError();
    const first = await readKindeCandidateAccess({
        stillCurrent: safe, send, browserCookies,
    });
    if (first.kind !== 'consent-confirmed'
        || first.principal.uid !== marker.targetUid
        || first.principal.fenceEpoch !== marker.fenceEpoch
        || first.principal.healthConsentRevision !== marker.consentRevision) {
        throw new KindeCandidateBoundaryError();
    }
    const grant = await createAndMigrateVault(owner, safe);
    const scoped = () => safe() && grant.isCurrent();
    try {
        if (!scoped()) throw new KindeCandidateBoundaryError();
        const second = await readKindeCandidateAccess({
            stillCurrent: scoped, send, browserCookies,
        });
        verifyAccess(second, first.principal, first.legalConsent);
        await withGuestLifecycleLock(async () => {
            if (!scoped()) throw new KindeCandidateBoundaryError();
            const now = await readLocal('guest');
            if (!scoped() || !now?.guestKindeHandoff
                || !equal(now.guestKindeHandoff, marker)) {
                throw new KindeCandidateBoundaryError();
            }
            const escrow = await readGuestKindeAccountEscrow(owner);
            const account = await readLocal(owner);
            if (!scoped()) throw new KindeCandidateBoundaryError();
            // Both the staged import and a confirmed empty registration
            // depend on this immutable encrypted source escrow. Neither may
            // be represented as an uncommitted attempt during cancellation.
            if (account?.guestKindeImport) {
                throw new Error('Dati guest già importati localmente: annullamento escrow vietato.');
            }
            if (account?.guestKindeEmptyRegistration) {
                throw new Error('Registrazione guest già confermata: annullamento escrow vietato.');
            }
            if (escrow && (escrow.uid !== marker.targetUid
                || !equal(escrow.handoff, marker))) {
                throw new KindeCandidateBoundaryError();
            }
            if (escrow) {
                const escrowKey = guestKindeAccountEscrowStorageKey(owner);
                // No other candidate stage can race: both operations hold
                // the same origin-scoped guest lifecycle Web Lock.
                if (await get<unknown>(escrowKey) === undefined || !scoped()) {
                    throw new KindeCandidateBoundaryError();
                }
                await del(escrowKey);
                if (!scoped() || await get<unknown>(escrowKey) !== undefined) {
                    throw new Error('Ritiro escrow Kinde non confermato: conservare il guest.');
                }
            }
        });
        if (!scoped()) throw new KindeCandidateBoundaryError();
    } finally {
        grant.release();
    }
}

/**
 * Stage an explicitly requested guest snapshot in the ACCOUNT business and
 * causal journal in ONE IndexedDB transaction. Prerequisite: the existing
 * Kinde bootstrap has hydrated a full authenticated D1 checkpoint and
 * obtained an active replica lease. No cloud send or guest cleanup occurs.
 *
 * The original guest could have changed since escrow staging. Until a
 * separate source-fence and authentic D1 ACK are proven, this is strictly
 * a recoverable LOCAL import of the immutable escrow snapshot, never a
 * complete guest->account cutover.
 */
export function stageKindeGuestAccountBusinessImport(options: {
    expected: Readonly<Principal>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<'staged-locally' | 'already-staged'> {
    return withKindeOnlineEditConnection(connected => stageAccountBusinessImport(options, connected));
}

async function stageAccountBusinessImport({
    expected, stillCurrent, send = fetch, browserCookies = () => document.cookie,
}: Parameters<typeof stageKindeGuestAccountBusinessImport>[0], connected: () => boolean): Promise<'staged-locally' | 'already-staged'> {
    if (!connected()) throw new KindeCandidateBoundaryError();
    const owner = userOwner(expected.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    const current = () => fence.stillCurrent()
        && isKindeAccountLocalFitnessClear(owner, expected.healthConsentRevision);
    if (!current()) throw new KindeCandidateBoundaryError();
    const request = { stillCurrent: current, send, browserCookies };
    const first = await readKindeCandidateAccess(request);
    verifyAccess(first, expected);
    if (!current()) throw new KindeCandidateBoundaryError();
    const grant = await createAndMigrateVault(owner, current);
    const scoped = () => current() && grant.isCurrent();
    try {
        if (!scoped()) throw new KindeCandidateBoundaryError();
        const escrow = await readGuestKindeAccountEscrow(owner);
        if (!scoped() || !escrow || escrow.uid !== expected.uid
            || escrow.handoff.fenceEpoch !== expected.fenceEpoch
            || escrow.handoff.consentRevision !== expected.healthConsentRevision
            || !hasUserData(escrow.data)) throw new KindeCandidateBoundaryError();
        await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
        const record = importRecordForEscrow(escrow);
        const initial = await readLocal(owner);
        if (!scoped() || !initial) throw new KindeCandidateBoundaryError();
        if (initial.guestKindeImport) {
            if (!sameGuestKindeImport(initial.guestKindeImport, record)) {
                throw new KindeCandidateBoundaryError();
            }
            const confirmed = await readKindeCandidateAccess({ ...request, stillCurrent: scoped });
            verifyAccess(confirmed, expected, first.legalConsent);
            const latestEscrow = await readGuestKindeAccountEscrow(owner);
            const latest = await readLocal(owner);
            await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
            if (!scoped() || !equal(latestEscrow, escrow) || !latest?.guestKindeImport
                || !sameGuestKindeImport(latest.guestKindeImport, record)) {
                throw new KindeCandidateBoundaryError();
            }
            return 'already-staged';
        }
        const observed = await inspectKindeCandidateCloudCheckpoint({
            expected, stillCurrent: scoped, send, browserCookies,
            keyPurpose: 'recovery-inspect',
        });
        if (!scoped() || !equal(observed.legalConsent, first.legalConsent)) {
            throw new KindeCandidateBoundaryError();
        }
        const catalog = await getCachedCatalog();
        const documents = new Map<string, DocumentData>();
        for (const [path, document] of observed.checkpoint.documents) {
            documents.set(path, document.business);
        }
        const remote = applyRemoteDocuments(
            UserDataSchema.parse({}) as UserData, documents, catalog,
        );
        // A D1 conflict can materialize on another device even while local
        // ciphertext is empty; never overwrite it with an implicit guest-first
        // import. The eventual D1 commit still performs its own CAS.
        // Empty *business* is not an empty causal history: an authenticated
        // root/month that was subsequently cleared can still carry field stamps
        // and deletions. The first import is admitted only on a document-free
        // D1 checkpoint; any other account needs explicit reconciliation.
        if (observed.checkpoint.documents.size !== 0 || hasUserData(remote)) {
            throw new Error('Account D1 con documenti o storia causale: scelta esplicita necessaria.');
        }
        const baseline = { ...remote, legalConsent: first.legalConsent };
        const source = {
            kind: 'source-observed' as const,
            witness: {
                guestGeneration: escrow.handoff.guestGeneration,
                sourceRevision: escrow.handoff.sourceRevision,
                vaultEpoch: escrow.handoff.vaultEpoch,
                guestConsentMarker: escrow.handoff.guestConsentMarker,
            },
            data: escrow.data,
        };
        const importCurrent = () => connected() && scoped() && isGuestKindeTransferHealthConsentClear();
        const assertDestination = (account: LocalEnvelope) => {
            if (!importCurrent() || !equal(account.baseline, baseline)
                || inspectKindeGuestTransferCollision({
                    source, account, access: first,
                }).kind !== 'empty-account-observed'
                || !account.replica || account.actorId !== account.replica.slot
                || account.replica.leaseUntilMs <= Date.now()) {
                throw new KindeCandidateBoundaryError();
            }
        };
        const verified = await readKindeCandidateAccess({ ...request, stillCurrent: scoped });
        verifyAccess(verified, expected, first.legalConsent);
        if (!scoped()) throw new KindeCandidateBoundaryError();
        assertDestination(initial);
        const data = UserDataSchema.parse({
            ...structuredClone(escrow.data),
            legalConsent: first.legalConsent,
        }) as UserData;
        // A nonempty causal diff is insufficient: fields outside the journal
        // projection must not disappear behind a durable import witness.
        // Perform the same lossless rehearsal used for account backup restore.
        await assertDurableProjection(initial.data, data, initial.actorId,
            initial.actorSeq, initial.clock, false);
        // Escrow retirement uses the same cross-tab Web Lock. Its earlier
        // read can become stale during D1 inspection: check the immutable copy
        // again under the lock and hold it through the account IDB commit.
        return await withGuestLifecycleLock<'staged-locally'>(async () => {
            if (!scoped()) throw new KindeCandidateBoundaryError();
            const currentEscrow = await readGuestKindeAccountEscrow(owner);
            if (!scoped() || !currentEscrow || !equal(currentEscrow, escrow)) {
                throw new Error('Escrow Kinde ritirato o sostituito: importazione non salvata.');
            }
            await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
            // The guard is checked inside the actual IndexedDB callback,
            // including the idempotent no-op path after another tab imported.
            await commitLocal(owner, data, initial.data, importCurrent, initial.revision,
                undefined, { record, assertReady: assertDestination });
            const saved = await readLocal(owner);
            await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scoped);
            if (!scoped() || !saved?.guestKindeImport
                || !sameGuestKindeImport(saved.guestKindeImport, record)
                || !equal(sanitizeDocumentValues(saved.data),
                    sanitizeDocumentValues(data))) {
                throw new KindeCandidateBoundaryError();
            }
            return 'staged-locally';
        });
    } finally {
        grant.release();
    }
}
