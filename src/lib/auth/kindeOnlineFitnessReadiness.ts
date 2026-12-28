import equal from 'fast-deep-equal';
import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError, KindeCandidateIncompleteBodyError,
    readPinnedKindeFitnessAccess, type KindeCandidateAccess,
} from './kindeCandidateClient';
import { isKindeSessionDeadlineCurrent, kindeServerNow, type KindeSessionDeadline } from './kindeCandidateSessionDeadline';
import { getCachedCatalog } from '../catalog/catalogService';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
import { acquireCloudflareAccountKeyCandidate } from '../sync/cloudflareAccountKeyCandidate';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { unlockVaultForOwner } from '../sync/secureArchiveSession';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { assertGuestKindeSourceCiphertextUnchanged, assertGuestKindeTransferredSourceSettled, inspectGuestKindeSourceCiphertextStatus } from '../sync/guestKindeSourceCiphertext';
import { createGuestKindeD1ReadFence } from './kindeCandidateGuestTransferD1ReadFence';
import { assertGuestTransferSessionWitness } from './kindeCandidateGuestTransferPreflight';
import {
    captureOnlineLocalSession, observeOnlineLocalArchive, OnlineDeliveryUnavailableError, requireRecoverableArchive,
    type OnlineSessionScope,
} from '../sync/onlineSessionLocal';
import { prepareOnlineFitnessArchive, readOnlineFitnessSnapshot, readOnlineHeadAhead } from '../sync/onlineSessionRefresh';
import {
    keepUnsentDomainOperations, submitOnlineDomainOperations, submitOnlinePortableSnapshot, type OnlineFitnessWriteGuard,
} from '../sync/onlineSessionSave';
import {
    runOnlineGuestImport, inspectOnlineGuestTransferReadback, type OnlineGuestImportOutcome, type OnlineGuestRestartWitness,
} from '../sync/onlineGuestImport';
import { inspectOnlineDraftAttempt } from '../sync/onlineSessionRecovery';
import { IMPORT_CHANGED_MEANWHILE, readingShareFile, UserMessageError } from '../userMessage';
import type { DomainOperationBatch } from '../sync/domainOperations';
import type { OnlineDraftAttempt, OnlineDraftOutcome } from '../sync/onlineDraftAttempt';
import type { CachedGlobalCatalog, LegalConsent, UserData } from '../../types';
import { createOnlineSessionTransport } from '../sync/onlineSessionTransport';
import { activateFreshOnlineAccount, observeOnlineWriteProtocol } from '../sync/onlineSessionConversion';
import { userOwner } from '../sync/owner';
import { decodeShareImport, prepareShareImport } from '../backup';
import { withKindeOnlineEditConnection } from './kindeBrowserLifecycle';

type Access = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>;
type Options = {
    expected: Readonly<Access['principal']>;
    stillCurrent: () => boolean;
    send?: typeof fetch;
    browserCookies?: () => string;
};
type Snapshot = Awaited<ReturnType<typeof readOnlineFitnessSnapshot>>;
type EditorBase = Readonly<{ revision: number; recoveryGeneration: number; sessionWitness: string }>;

/** Scoped readiness for the public P4 account realm. Use the resulting proof
 * only for the owner and session verified by this operation.
 * A new trusted read is required after an observed disconnect, including an
 * offline/online bounce during bootstrap. The ADK never leaves this operation. */
type ScopedOnlineAccess = {
    owner: string; first: Access; scope: OnlineSessionScope; accountKey: Uint8Array;
    catalog: CachedGlobalCatalog; transport: ReturnType<typeof createOnlineSessionTransport>;
    /** Requested together with the key, only to reuse the verified archive. */
    head: ReturnType<typeof readOnlineHeadAhead>;
    recheckAccess: () => Promise<Access>;
    authorizeGuestAdmission: (intentId: string) => Promise<void>;
};

async function withKindeOnlineScope<T>(
    { expected, stillCurrent, send = fetch, browserCookies = () => document.cookie }: Options,
    visit: (ready: ScopedOnlineAccess) => Promise<T>,
    editorBase?: EditorBase, mode: 'fitness' | 'guest-import' | 'guest-recovery' = 'fitness',
    reuseVerifiedArchive = false,
): Promise<T> {
    const principal = { ...expected };
    const owner = userOwner(principal.uid);
    const fence = captureKindeCandidateSessionFence({ stillCurrent, browserCookies });
    let closed = false;
    let interrupted = false;
    let deadline: KindeSessionDeadline | undefined;
    const disconnect = () => { interrupted = true; };
    const online = () => {
        if (navigator.onLine === false) interrupted = true;
        return !interrupted;
    };
    const current = () => {
        try {
            return !closed && fence.stillCurrent()
                && isKindeAccountLocalFitnessClear(owner, principal.healthConsentRevision)
                && (!deadline || isKindeSessionDeadlineCurrent(deadline));
        } catch { return false; }
    };
    const requireOnline = (scoped: () => boolean) => {
        if (!scoped() || !online()) throw new KindeCandidateBoundaryError();
    };
    if (typeof window !== 'undefined') window.addEventListener('offline', disconnect);
    try {
        requireOnline(current);
        const first = await readPinnedKindeFitnessAccess({
            expected: principal, send, browserCookies, stillCurrent: () => current() && online(),
        });
        if (first.recoveryGeneration === undefined || !first.sessionDeadline
            || (editorBase && editorBase.recoveryGeneration !== first.recoveryGeneration)) throw new KindeCandidateBoundaryError();
        deadline = first.sessionDeadline;
        const serverClock = first.sessionDeadline;
        requireOnline(current);
        // Guest import must already have the independently encrypted escrow.
        const grant = await (mode === 'fitness' ? createAndMigrateVault : unlockVaultForOwner)(owner, () => current() && online());
        try {
            const scoped = () => current() && grant.isCurrent();
            requireOnline(scoped);
            const scope = await captureOnlineLocalSession({
                ...principal, recoveryGeneration: first.recoveryGeneration,
            }, scoped, browserCookies, online, () => kindeServerNow(serverClock));
            if (editorBase && scope.sessionWitness !== editorBase.sessionWitness) throw new KindeCandidateBoundaryError();
            // Reject unsupported local account formats before obtaining a cloud
            // key or invoking any fitness/guest writer. The shared vault is
            // still used for key provisioning.
            const existing = (await observeOnlineLocalArchive(scope))?.archive;
            requireOnline(scope.current);
            if (existing) requireRecoverableArchive(existing, scope);
            const authorizeGuestAdmission = async (intentId: string) => {
                if (mode === 'fitness' || principal.healthConsentRevision !== 1) throw new KindeCandidateBoundaryError();
                await assertGuestTransferSessionWitness({ id: intentId }, principal,
                    { csrfToken: scope.csrfToken, stillCurrent: () => scope.current() && online() }, send);
                requireOnline(scope.current);
            };
            if (mode !== 'fitness') {
                const escrow = await readGuestKindeAccountEscrow(owner);
                if (!escrow || escrow.uid !== principal.uid || escrow.handoff.fenceEpoch !== principal.fenceEpoch
                    || escrow.handoff.consentRevision !== principal.healthConsentRevision) throw new KindeCandidateBoundaryError();
                await authorizeGuestAdmission(escrow.handoff.intentId);
                if (mode === 'guest-import') {
                    const existingImport = existing?.guestImport;
                    if (existingImport?.state === 'complete' || existingImport?.state === 'empty') {
                        await assertGuestKindeTransferredSourceSettled(escrow.guestCiphertextDigest, scope.current);
                    } else {
                        await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scope.current);
                    }
                }
                requireOnline(scope.current);
            }
            const transport = createOnlineSessionTransport(send);
            const keyRequest = acquireCloudflareAccountKeyCandidate({
                expected: { uid: principal.uid, fenceEpoch: principal.fenceEpoch,
                    consentRevision: principal.healthConsentRevision },
                purpose: mode === 'guest-recovery' ? 'recovery-inspect' : 'sync', stillCurrent: () => scope.current() && online(),
                csrfToken: () => scope.csrfToken, send,
            });
            const head = reuseVerifiedArchive && existing ? readOnlineHeadAhead(scope, existing, transport) : undefined;
            const accountKey = await keyRequest;
            try {
                requireOnline(scope.current);
                const catalog = await getCachedCatalog();
                requireOnline(scope.current);
                const recheckAccess = async () => {
                    const access = await readPinnedKindeFitnessAccess({
                        expected: principal, send, browserCookies, stillCurrent: () => scope.current() && online(),
                    });
                    if (access.recoveryGeneration !== first.recoveryGeneration || !access.sessionDeadline
                        || !equal(access.legalConsent, first.legalConsent)) throw new KindeCandidateBoundaryError();
                    requireOnline(scope.current);
                    return access;
                };
                const result = await visit({ owner, first, scope, accountKey, catalog, transport, head,
                    recheckAccess, authorizeGuestAdmission });
                if (!scope.current()) throw new KindeCandidateBoundaryError();
                return result;
            } finally { accountKey.fill(0); }
        } finally { grant.release(); }
    } finally {
        closed = true;
        if (typeof window !== 'undefined') window.removeEventListener('offline', disconnect);
    }
}

type VerifiedView = { owner: string; access: Access; snapshot: Snapshot; sessionWitness: string; isCurrent: () => boolean };

async function withKindeOnlineArchive<T>(
    options: Options,
    visit: (ready: { owner: string; access: Access; snapshot: Snapshot; scope: OnlineSessionScope;
        accountKey: Uint8Array; catalog: CachedGlobalCatalog; transport: ReturnType<typeof createOnlineSessionTransport>;
        recheckAccess: () => Promise<Access> }) => Promise<T>,
    editorBase?: EditorBase, initializeFresh = false, reuseVerifiedArchive = false,
): Promise<{ kind: 'ready'; value: T } | { kind: 'pending' }> {
    return withKindeOnlineScope(options, async ({ owner, first, scope, accountKey, catalog, transport, head, recheckAccess }) => {
        const activateEmpty = initializeFresh ? async (assertPristineDevice: () => Promise<void>) => {
            const status = await observeOnlineWriteProtocol(scope, transport);
            // A new device of a P4 owner uses the ordinary complete scan;
            // it must not be required to have an empty server archive.
            if (status.writeProtocol === 4) return;
            if (status.revision !== 0) throw new KindeCandidateBoundaryError();
            await assertPristineDevice();
            const send = options.send ?? fetch;
            const guardedSend: typeof fetch = async (input, init) => {
                await assertPristineDevice();
                return send(input, init);
            };
            await activateFreshOnlineAccount(scope, accountKey, createOnlineSessionTransport(guardedSend));
        } : undefined;
        const result = await prepareOnlineFitnessArchive(scope, first.legalConsent, catalog, accountKey, transport, activateEmpty,
            { reuseVerifiedArchive, head });
        if (!scope.current() || !scope.online()) throw new KindeCandidateBoundaryError();
        if (result.kind === 'pending') return result;
        const access = await recheckAccess();
        // A tab may have committed while the final access read was pending.
        const latest = await readOnlineFitnessSnapshot(scope, access.legalConsent, catalog);
        if (!equal(latest, result.snapshot) || !scope.current() || !scope.online()) throw new KindeCandidateBoundaryError();
        return { kind: 'ready', value: await visit({ owner, access, snapshot: latest, scope, accountKey, catalog, transport, recheckAccess }) };
    }, editorBase, 'fitness', reuseVerifiedArchive);
}

/** Explicit guest registration transfer, not ordinary fitness readiness.
 * Only a verified pristine destination may activate P4 before import.
 * The guest lifecycle lock and source guard cover activation too. */
export function runKindeOnlineGuestImport(options: Options & { restart?: OnlineGuestRestartWitness }): Promise<OnlineGuestImportOutcome> {
    return withKindeOnlineScope(options, async ({ first, scope, accountKey, catalog, transport, recheckAccess, authorizeGuestAdmission }) => {
        await recheckAccess();
        const result = await runOnlineGuestImport(scope, first.legalConsent, catalog, accountKey, transport,
            authorizeGuestAdmission, async (guestScope, assertSource) => {
                const send = options.send ?? fetch;
                const guardedSend: typeof fetch = async (input, init) => {
                    await assertSource();
                    return send(input, init);
                };
                await activateFreshOnlineAccount(guestScope, accountKey, createOnlineSessionTransport(guardedSend));
            }, options.restart);
        if (result.kind !== 'receipt-recovery-required') await recheckAccess();
        return result;
    }, undefined, 'guest-import');
}

/** An explicitly requested read-only proof for a changed guest. This mode
 * cannot provision keys, activate a destination or retry the staged batch. */
export function proveKindeOnlineDivergentGuest(options: Options & { intentId: string }) {
    const fence = createGuestKindeD1ReadFence(options.stillCurrent, options.send ?? fetch);
    return withKindeOnlineScope({ ...options, stillCurrent: fence.current, send: fence.send },
        async ({ scope, accountKey, transport, recheckAccess, authorizeGuestAdmission }) => {
            const escrow = await readGuestKindeAccountEscrow(scope.owner);
            if (!escrow || escrow.handoff.intentId !== options.intentId) throw new KindeCandidateBoundaryError();
            await authorizeGuestAdmission(options.intentId);
            const current = () => scope.current() && scope.online();
            if (await inspectGuestKindeSourceCiphertextStatus(escrow.guestCiphertextDigest, current) !== 'changed-requires-new-choice') {
                throw new KindeCandidateBoundaryError();
            }
            await inspectOnlineGuestTransferReadback(scope, escrow, accountKey, transport);
            await recheckAccess();
            await authorizeGuestAdmission(options.intentId);
            if (!equal(await readGuestKindeAccountEscrow(scope.owner), escrow) || !current()) throw new KindeCandidateBoundaryError();
            return escrow.handoff;
        }, undefined, 'guest-recovery');
}

export function withKindeOnlineFitnessReadiness<T>(
    options: Options,
    visit: (ready: VerifiedView & {
        inspectDraftAttempt: (name: string, marker: OnlineDraftAttempt) => Promise<OnlineDraftOutcome> }) => Promise<T>,
    initializeFresh = false, reuseVerifiedArchive = false,
) {
    return withKindeOnlineArchive(options, async ({ owner, access, snapshot, scope }) => {
        const isCurrent = () => scope.current() && scope.online();
        const inspectDraftAttempt = async (name: string, marker: OnlineDraftAttempt) => {
            if (!isCurrent()) throw new KindeCandidateBoundaryError();
            const result = await inspectOnlineDraftAttempt(scope, name, marker, snapshot);
            if (!isCurrent()) throw new KindeCandidateBoundaryError();
            return result;
        };
        const value = await visit({ owner, access, snapshot, sessionWitness: scope.sessionWitness, isCurrent, inspectDraftAttempt });
        if (!isCurrent()) throw new KindeCandidateBoundaryError();
        return value;
    }, undefined, initializeFresh, reuseVerifiedArchive);
}

/** Remembers whether the server was not reached, or ended this session because
 * of a login elsewhere. Any other refusal concerns the save itself. */
function observeConnection(send: typeof fetch = fetch) {
    let failed = false;
    const observed: typeof fetch = async (input, init) => {
        try {
            const response = await send(input, init);
            if ([401, 408, 429].includes(response.status) || response.status >= 500) failed = true;
            return response;
        } catch (error) {
            failed = true;
            throw error;
        }
    };
    return { send: observed, failed: (error: unknown) => failed || navigator.onLine === false
        || error instanceof KindeCandidateIncompleteBodyError || error instanceof OnlineDeliveryUnavailableError };
}

async function keepUnsentIntent<T>({ expected, stillCurrent, browserCookies }: Options, base: EditorBase,
    writtenAt: number | undefined, keep: (scope: OnlineSessionScope) => Promise<T>) {
    const grant = await unlockVaultForOwner(userOwner(expected.uid), stillCurrent);
    try {
        // Purely local: no connection is needed, only the session that wrote it.
        const scope = await captureOnlineLocalSession({ ...expected, recoveryGeneration: base.recoveryGeneration },
            () => stillCurrent() && grant.isCurrent(), browserCookies, () => true, writtenAt === undefined ? undefined : () => writtenAt);
        if (scope.sessionWitness !== base.sessionWitness) throw new KindeCandidateBoundaryError();
        return await keep(scope);
    } finally { grant.release(); }
}

/** A revision can recur after Recovery; the editor's session and generation
 * must also match before readiness can hydrate or retry any pending work.
 * Readiness-pending means no new intent was submitted by this invocation. */
export async function submitKindeOnlineDomainIntent<T = never>({
    expectedBase, operation, beforeCommit, shown, writtenAt, legalConsent, confirmed, ...options
}: Options & { expectedBase: EditorBase; operation: DomainOperationBatch; beforeCommit?: OnlineFitnessWriteGuard;
    /** What the editor was showing, when its input depends on it. A direct
     * command applies to the current data, with its own expected values. */
    shown?: UserData; writtenAt?: number;
    /** Verified consent of the open diary. With it, a save that the connection
     * stops before sending is kept on the device instead of being lost. */
    legalConsent?: LegalConsent;
    /** Describes the saved diary in the scope that saved it, after a new access
     * check. Absent from the result when that check fails: the save stands. */
    confirmed?: (ready: VerifiedView) => Promise<T> }) {
    const base = { ...expectedBase };
    const captured = structuredClone(operation);
    const context = { shown, writtenAt };
    const connection = observeConnection(options.send);
    let delivered = false;
    let result: Awaited<ReturnType<typeof withKindeOnlineArchive<{
        kind: Awaited<ReturnType<typeof submitOnlineDomainOperations>>; view?: T }>>>;
    try {
        result = await withKindeOnlineArchive({ ...options, send: connection.send }, async ready => {
            const { owner, scope, snapshot, access, catalog, accountKey, transport, recheckAccess } = ready;
            const kind = await submitOnlineDomainOperations(scope, snapshot.revision, captured, access.legalConsent,
                catalog, accountKey, transport, beforeCommit, context);
            delivered = true;
            if (!confirmed || (kind !== 'acknowledged' && kind !== 'unchanged')) return { kind };
            try {
                // The commit receipt named this revision as the live head.
                const latest = await recheckAccess();
                return { kind, view: await confirmed({ owner, access: latest, sessionWitness: scope.sessionWitness,
                    snapshot: await readOnlineFitnessSnapshot(scope, latest.legalConsent, catalog),
                    isCurrent: () => scope.current() && scope.online() }) };
            } catch { return { kind }; }
        }, base, false, true);
    } catch (error) {
        // Once delivered, a lost connection is no reason to keep the same save again.
        if (delivered || !legalConsent || !connection.failed(error)) throw error;
        return { kind: await keepUnsentIntent(options, base, writtenAt, scope =>
            getCachedCatalog().then(catalog => keepUnsentDomainOperations(scope, captured, legalConsent, catalog, beforeCommit, context)))
            // The save may already be durable, or no longer be applicable: the first failure explains it.
            .catch(() => { throw error; }) };
    }
    return result.kind === 'pending' ? { kind: 'readiness-pending' as const } : result.value;
}


type ShareImportOptions = Options & { file: unknown; confirm: (summary: string) => Promise<boolean> };
type ShareImportOutcome = { kind: 'cancelled' | 'already-current' | 'cloud-acknowledged' }
    | { kind: 'local-pending'; pendingCount: number };

/** Preview and confirmation use separate scoped grants. No ADK or DEK grant
 * remains held while the user decides. Revalidate the exact server revision,
 * Recovery generation, session witness and business projection before the
 * one durable snapshot intent; never re-run the merge on a newer baseline. */
export function importKindeOnlineShare(options: ShareImportOptions): Promise<ShareImportOutcome> {
    return withKindeOnlineEditConnection(async connected => {
        if (!connected() || typeof options.confirm !== 'function') throw new KindeCandidateBoundaryError();
        const expected = { ...options.expected };
        const fence = captureKindeCandidateSessionFence(options);
        const request = { expected, send: options.send, browserCookies: options.browserCookies,
            stillCurrent: fence.stillCurrent };
        const shared = readingShareFile(() => decodeShareImport(options.file));
        const preview = await withKindeOnlineFitnessReadiness(request, async ready => {
            const { data: desired, collisions } = readingShareFile(() => prepareShareImport(ready.snapshot.data, shared));
            const summary = 'Dopo l’importazione avrai ' + (desired.library?.length ?? 0) + ' esercizi, '
                + (desired.routines?.length ?? 0) + ' schede e ' + (desired.trainingCycles?.length ?? 0) + ' pianificazioni.\n'
                + collisions + ' elementi già presenti con contenuto diverso: saranno conservati i tuoi.\nProcedere?';
            if (ready.access.recoveryGeneration === undefined) throw new KindeCandidateBoundaryError();
            return { base: { revision: ready.snapshot.revision, recoveryGeneration: ready.access.recoveryGeneration,
                sessionWitness: ready.sessionWitness }, data: ready.snapshot.data, desired, summary };
        });
        if (preview.kind !== 'ready') throw new KindeCandidateBoundaryError();
        if (!fence.stillCurrent() || !connected()) throw new KindeCandidateBoundaryError();
        const accepted = await options.confirm(preview.value.summary);
        if (!fence.stillCurrent()) throw new KindeCandidateBoundaryError();
        if (!accepted) return { kind: 'cancelled' };
        if (!connected()) throw new KindeCandidateBoundaryError();
        const { base, data, desired } = preview.value;
        const result = await withKindeOnlineArchive(request, async ({ scope, snapshot, access, catalog, accountKey, transport }) => {
            if (!connected() || snapshot.revision !== base.revision || !equal(snapshot.data, data)) {
                throw new UserMessageError(IMPORT_CHANGED_MEANWHILE);
            }
            return submitOnlinePortableSnapshot(scope, base.revision, data, desired, access.legalConsent,
                catalog, accountKey, transport);
        }, base);
        // Readiness-pending refers to a pre-existing intent, never this file.
        if (result.kind !== 'ready') throw new KindeCandidateBoundaryError();
        if (result.value === 'unchanged') return { kind: 'already-current' };
        if (result.value === 'acknowledged' || result.value === 'acknowledged-refresh-required') return { kind: 'cloud-acknowledged' };
        if (result.value === 'pending') return { kind: 'local-pending', pendingCount: 1 };
        throw new KindeCandidateBoundaryError();
    });
}
