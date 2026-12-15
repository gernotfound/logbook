import equal from 'fast-deep-equal';
import {
    captureKindeCandidateSessionFence, KindeCandidateBoundaryError,
    readPinnedKindeFitnessAccess, type KindeCandidateAccess,
} from './kindeCandidateClient';
import { isKindeSessionDeadlineCurrent, type KindeSessionDeadline } from './kindeCandidateSessionDeadline';
import { getCachedCatalog } from '../catalog/catalogService';
import { authenticatedIdentitySource } from '../sync/authenticatedIdentitySource';
import { isKindeAccountLocalFitnessClear } from '../sync/kindeOwnerLocalFitnessFence';
import { acquireCloudflareAccountKeyCandidate } from '../sync/cloudflareAccountKeyCandidate';
import { createAndMigrateVault } from '../sync/secureArchiveMigration';
import { unlockVaultForOwner } from '../sync/secureArchiveSession';
import { readGuestKindeAccountEscrow } from '../sync/guestKindeAccountEscrowRepository';
import { assertGuestKindeSourceCiphertextUnchanged } from '../sync/guestKindeSourceCiphertext';
import { assertGuestTransferSessionWitness } from './kindeCandidateGuestTransferPreflight';
import { captureOnlineLocalSession, prepareOnlineFitnessArchive, readOnlineFitnessSnapshot,
    submitOnlineDomainOperations, submitOnlinePortableSnapshot, runOnlineGuestImport, inspectOnlineDraftAttempt,
    previewOnlineRecovery, submitOnlineRecoverySelection,
    type OnlineGuestImportOutcome, type OnlineFitnessWriteGuard, type OnlineSessionScope } from '../sync/onlineSessionLocal';
import type { DomainOperationBatch } from '../sync/domainOperations';
import type { OnlineDraftAttempt, OnlineDraftAttemptState } from '../sync/onlineDraftAttempt';
import type { CachedGlobalCatalog } from '../../types';
import { createOnlineSessionTransport } from '../sync/onlineSessionTransport';
import { convertOnlineCloudArchive } from '../sync/onlineSessionConversion';
import { createCloudflareReplicaTransport } from '../sync/cloudReplicaTransport';
import { userOwner } from '../sync/owner';
import { prepareImport, type ImportMode } from '../backup';
import { decodeKindePortableFile, summarizeKindePortableFile } from './kindePortableFile';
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

/** Scoped P4 readiness for the replacement account runtime. This is not a
 * global owner grant or a switch from P3; the coordinated cutover must select
 * it only once all readers, guest transfer, rights and writers support P4.
 * A new trusted read is required after an observed disconnect, including an
 * offline/online bounce during bootstrap. The ADK never leaves this operation. */
type ScopedOnlineAccess = {
    owner: string; first: Access; scope: OnlineSessionScope; accountKey: Uint8Array;
    catalog: CachedGlobalCatalog; transport: ReturnType<typeof createOnlineSessionTransport>;
    recheckAccess: () => Promise<Access>;
    authorizeGuestAdmission: (intentId: string) => Promise<void>;
};

async function withKindeOnlineScope<T>(
    { expected, stillCurrent, send = fetch, browserCookies = () => document.cookie }: Options,
    visit: (ready: ScopedOnlineAccess) => Promise<T>,
    editorBase?: EditorBase, mode: 'fitness' | 'guest-import' = 'fitness',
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
            return !closed && fence.stillCurrent() && !authenticatedIdentitySource.hasReader()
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
        requireOnline(current);
        // Guest import must already have the independently encrypted escrow.
        const grant = await (mode === 'guest-import' ? unlockVaultForOwner : createAndMigrateVault)(owner, () => current() && online());
        try {
            const scoped = () => current() && grant.isCurrent();
            requireOnline(scoped);
            const scope = await captureOnlineLocalSession({
                ...principal, recoveryGeneration: first.recoveryGeneration,
            }, scoped, browserCookies, online);
            if (editorBase && scope.sessionWitness !== editorBase.sessionWitness) throw new KindeCandidateBoundaryError();
            const authorizeGuestAdmission = async (intentId: string) => {
                if (mode !== 'guest-import' || principal.healthConsentRevision !== 1) throw new KindeCandidateBoundaryError();
                await assertGuestTransferSessionWitness({ id: intentId }, principal,
                    { csrfToken: scope.csrfToken, stillCurrent: () => scope.current() && online() }, send);
                requireOnline(scope.current);
            };
            if (mode === 'guest-import') {
                const escrow = await readGuestKindeAccountEscrow(owner);
                if (!escrow || escrow.uid !== principal.uid || escrow.handoff.fenceEpoch !== principal.fenceEpoch
                    || escrow.handoff.consentRevision !== principal.healthConsentRevision) throw new KindeCandidateBoundaryError();
                await authorizeGuestAdmission(escrow.handoff.intentId);
                await assertGuestKindeSourceCiphertextUnchanged(escrow.guestCiphertextDigest, scope.current);
                requireOnline(scope.current);
            }
            const accountKey = await acquireCloudflareAccountKeyCandidate({
                expected: { uid: principal.uid, fenceEpoch: principal.fenceEpoch,
                    consentRevision: principal.healthConsentRevision },
                purpose: 'sync', stillCurrent: () => scope.current() && online(),
                csrfToken: () => scope.csrfToken, send,
            });
            try {
                requireOnline(scope.current);
                const catalog = await getCachedCatalog();
                requireOnline(scope.current);
                const transport = createOnlineSessionTransport(send);
                const recheckAccess = async () => {
                    const access = await readPinnedKindeFitnessAccess({
                        expected: principal, send, browserCookies, stillCurrent: () => scope.current() && online(),
                    });
                    if (access.recoveryGeneration !== first.recoveryGeneration || !access.sessionDeadline
                        || !equal(access.legalConsent, first.legalConsent)) throw new KindeCandidateBoundaryError();
                    requireOnline(scope.current);
                    return access;
                };
                const result = await visit({ owner, first, scope, accountKey, catalog, transport,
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

async function withKindeOnlineArchive<T>(
    options: Options,
    visit: (ready: { owner: string; access: Access; snapshot: Snapshot; scope: OnlineSessionScope;
        accountKey: Uint8Array; catalog: CachedGlobalCatalog; transport: ReturnType<typeof createOnlineSessionTransport> }) => Promise<T>,
    editorBase?: EditorBase,
): Promise<{ kind: 'ready'; value: T } | { kind: 'pending' }> {
    return withKindeOnlineScope(options, async ({ owner, first, scope, accountKey, catalog, transport, recheckAccess }) => {
        const result = await prepareOnlineFitnessArchive(scope, first.legalConsent, catalog, accountKey, transport);
        if (!scope.current() || !scope.online()) throw new KindeCandidateBoundaryError();
        if (result.kind === 'pending') return result;
        const access = await recheckAccess();
        // A tab may have committed while the final access read was pending.
        const latest = await readOnlineFitnessSnapshot(scope, access.legalConsent, catalog);
        if (!equal(latest, result.snapshot) || !scope.current() || !scope.online()) throw new KindeCandidateBoundaryError();
        return { kind: 'ready', value: await visit({ owner, access, snapshot: latest, scope, accountKey, catalog, transport }) };
    }, editorBase);
}

/** Explicit guest registration transfer, not ordinary fitness readiness.
 * Only this admission may convert its unused P3 destination before import.
 * The guest lifecycle lock and source guard cover the protocol switch too. */
export function runKindeOnlineGuestImport(options: Options): Promise<OnlineGuestImportOutcome> {
    return withKindeOnlineScope(options, async ({ first, scope, accountKey, catalog, transport, recheckAccess, authorizeGuestAdmission }) => {
        await recheckAccess();
        const result = await runOnlineGuestImport(scope, first.legalConsent, catalog, accountKey, transport,
            authorizeGuestAdmission, async (guestScope, assertSource) => {
                const send = options.send ?? fetch;
                const guardedSend: typeof fetch = async (input, init) => {
                    await assertSource();
                    return send(input, init);
                };
                await convertOnlineCloudArchive(guestScope, accountKey, createOnlineSessionTransport(guardedSend),
                    maxBytes => createCloudflareReplicaTransport(guardedSend).scanAll(maxBytes), { pristineOnly: true });
            });
        if (result.kind !== 'receipt-recovery-required') await recheckAccess();
        return result;
    }, undefined, 'guest-import');
}

export function withKindeOnlineFitnessReadiness<T>(
    options: Options,
    visit: (ready: { owner: string; access: Access; snapshot: Snapshot; sessionWitness: string; isCurrent: () => boolean;
        inspectDraftAttempt: (name: string, marker: OnlineDraftAttempt) => Promise<OnlineDraftAttemptState> }) => Promise<T>,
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
    });
}

/** A revision can recur after Recovery; the editor's session and generation
 * must also match before readiness can hydrate or retry any pending work.
 * Readiness-pending means no new intent was submitted by this invocation. */
export async function submitKindeOnlineDomainIntent({
    expectedBase, operation, beforeCommit, ...options
}: Options & { expectedBase: EditorBase; operation: DomainOperationBatch; beforeCommit?: OnlineFitnessWriteGuard }) {
    const base = { ...expectedBase };
    const captured = structuredClone(operation);
    const result = await withKindeOnlineArchive(options, async ({ scope, snapshot, access, catalog, accountKey, transport }) => {
        if (snapshot.revision !== base.revision) throw new KindeCandidateBoundaryError();
        return submitOnlineDomainOperations(scope, base.revision, captured, access.legalConsent,
            catalog, accountKey, transport, beforeCommit);
    }, base);
    return result.kind === 'pending' ? { kind: 'readiness-pending' as const } : { kind: result.value };
}


type PortableOptions = Options & { backup: unknown; confirm: (summary: string) => Promise<boolean> };
type PortableOutcome = { kind: 'cancelled' | 'already-current' | 'cloud-acknowledged' }
    | { kind: 'local-pending'; pendingCount: number };

/** Preview and confirmation use separate scoped grants. No ADK or DEK grant
 * remains held while the user decides. Revalidate the exact server revision,
 * Recovery generation, session witness and business projection before the
 * one durable snapshot intent; never re-run the merge on a newer baseline. */
function applyKindeOnlinePortableFile(options: PortableOptions, mode: ImportMode): Promise<PortableOutcome> {
    return withKindeOnlineEditConnection(async connected => {
        if (!connected() || typeof options.confirm !== 'function') throw new KindeCandidateBoundaryError();
        const expected = { ...options.expected };
        const owner = userOwner(expected.uid);
        const fence = captureKindeCandidateSessionFence(options);
        const request = { expected, send: options.send, browserCookies: options.browserCookies,
            stillCurrent: fence.stillCurrent };
        const decoded = decodeKindePortableFile(options.backup, owner, mode, true);
        const preview = await withKindeOnlineFitnessReadiness(request, async ready => {
            const prepared = prepareImport(ready.snapshot.data, decoded.data, mode, decoded.coverage);
            // Old distributed conflict alternatives are evidence, not current
            // business or permission to replay. Explicitly disclose this
            // exclusion; the source file retains the original alternative.
            const { pendingConflicts, ...desired } = prepared.data;
            const summary = summarizeKindePortableFile(mode, desired, prepared.collisions)
                + (pendingConflicts?.nutritionPlanning
                    ? '\nIl file contiene anche una proposta nutrizionale in conflitto del sistema precedente: resta nel file originale e non sarà applicata.'
                    : '');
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
                throw new Error('Archivio cambiato durante l’anteprima. Ripeti l’operazione.');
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

export function restoreKindeOnlineBackup(options: PortableOptions) {
    return applyKindeOnlinePortableFile(options, 'restore');
}

export function importKindeOnlineBackup(options: PortableOptions) {
    return applyKindeOnlinePortableFile(options, 'merge');
}

/** The chooser sees only the business differences, never keys, session
 * credentials or a writable archive. Release both grants during the choice
 * and re-pin the exact session, head, source and all three images before apply. */
export function recoverKindeOnlineSelection(options: Options & {
    choose: (preview: Pick<Awaited<ReturnType<typeof previewOnlineRecovery>>, 'sources' | 'legacyEvidence'>) =>
        Promise<{ sourceId: string; choices: unknown } | null>;
}) {
    return withKindeOnlineEditConnection(async connected => {
        const fence = captureKindeCandidateSessionFence(options);
        const request = { ...options, expected: { ...options.expected }, stillCurrent: () => connected() && fence.stillCurrent() };
        const preview = await withKindeOnlineArchive(request, async ({ scope, snapshot, access, catalog, accountKey }) => {
            const { sources, legacyEvidence } = await previewOnlineRecovery(scope, snapshot.revision, access.legalConsent, catalog, accountKey);
            return { sources, legacyEvidence, base: { revision: snapshot.revision,
                recoveryGeneration: scope.recoveryGeneration, sessionWitness: scope.sessionWitness } };
        });
        if (preview.kind !== 'ready' || !request.stillCurrent()) throw new KindeCandidateBoundaryError();
        const { base, sources, legacyEvidence } = preview.value;
        const chosen = await options.choose(structuredClone({ sources, legacyEvidence }));
        if (!request.stillCurrent()) throw new KindeCandidateBoundaryError();
        if (chosen === null) return { kind: 'cancelled' as const };
        const source = sources.find(item => item.sourceId === chosen.sourceId);
        if (!source) throw new KindeCandidateBoundaryError();
        const choices = structuredClone(chosen.choices);
        const result = await withKindeOnlineArchive(request, async ({ scope, snapshot, access, catalog, accountKey, transport }) => {
            if (snapshot.revision !== base.revision) throw new KindeCandidateBoundaryError();
            return submitOnlineRecoverySelection(scope, base.revision, source, choices, access.legalConsent, catalog, accountKey, transport);
        }, base);
        if (result.kind !== 'ready') throw new KindeCandidateBoundaryError();
        if (result.value === 'unchanged') return { kind: 'resolved-without-cloud-write' as const };
        if (result.value === 'acknowledged' || result.value === 'acknowledged-refresh-required') return { kind: 'cloud-acknowledged' as const };
        if (result.value === 'pending') return { kind: 'local-pending' as const, pendingCount: 1 };
        throw new KindeCandidateBoundaryError();
    });
}
