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
import { captureOnlineLocalSession, prepareOnlineFitnessArchive, readOnlineFitnessSnapshot,
    submitOnlineDomainOperations, submitOnlinePortableSnapshot, type OnlineFitnessWriteGuard, type OnlineSessionScope } from '../sync/onlineSessionLocal';
import type { DomainOperationBatch } from '../sync/domainOperations';
import type { CachedGlobalCatalog } from '../../types';
import { createOnlineSessionTransport } from '../sync/onlineSessionTransport';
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
async function withKindeOnlineArchive<T>(
    { expected, stillCurrent, send = fetch, browserCookies = () => document.cookie }: Options,
    visit: (ready: { owner: string; access: Access; snapshot: Snapshot; scope: OnlineSessionScope;
        accountKey: Uint8Array; catalog: CachedGlobalCatalog; transport: ReturnType<typeof createOnlineSessionTransport> }) => Promise<T>,
    editorBase?: EditorBase,
): Promise<{ kind: 'ready'; value: T } | { kind: 'pending' }> {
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
        const grant = await createAndMigrateVault(owner, () => current() && online());
        try {
            const scoped = () => current() && grant.isCurrent();
            requireOnline(scoped);
            const scope = await captureOnlineLocalSession({
                ...principal, recoveryGeneration: first.recoveryGeneration,
            }, scoped, browserCookies, online);
            if (editorBase && scope.sessionWitness !== editorBase.sessionWitness) throw new KindeCandidateBoundaryError();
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
                const result = await prepareOnlineFitnessArchive(scope, first.legalConsent, catalog, accountKey, transport);
                requireOnline(scope.current);
                if (result.kind === 'pending') return result;
                const access = await readPinnedKindeFitnessAccess({
                    expected: principal, send, browserCookies, stillCurrent: () => scope.current() && online(),
                });
                if (access.recoveryGeneration !== first.recoveryGeneration || !access.sessionDeadline
                    || !equal(access.legalConsent, first.legalConsent)) throw new KindeCandidateBoundaryError();
                requireOnline(scope.current);
                // A tab may have committed while the final access read was
                // pending. Do not grant the earlier projection to a new realm.
                const latest = await readOnlineFitnessSnapshot(scope, access.legalConsent, catalog);
                if (!equal(latest, result.snapshot)) throw new KindeCandidateBoundaryError();
                requireOnline(scope.current);
                const value = await visit({ owner, access, snapshot: latest, scope, accountKey, catalog, transport });
                // A durable save's pending/ACK result may survive a wire
                // interruption; only the read-only visitor requires online
                // permission at its return boundary.
                if (!scope.current()) throw new KindeCandidateBoundaryError();
                return { kind: 'ready', value };
            } finally { accountKey.fill(0); }
        } finally { grant.release(); }
    } finally {
        closed = true;
        if (typeof window !== 'undefined') window.removeEventListener('offline', disconnect);
    }
}

export function withKindeOnlineFitnessReadiness<T>(
    options: Options,
    visit: (ready: { owner: string; access: Access; snapshot: Snapshot; sessionWitness: string; isCurrent: () => boolean }) => Promise<T>,
) {
    return withKindeOnlineArchive(options, async ({ owner, access, snapshot, scope }) => {
        const isCurrent = () => scope.current() && scope.online();
        const value = await visit({ owner, access, snapshot, sessionWitness: scope.sessionWitness, isCurrent });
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
        if (result.value === 'acknowledged') return { kind: 'cloud-acknowledged' };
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
