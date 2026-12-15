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
    submitOnlineDomainOperations, type OnlineFitnessWriteGuard, type OnlineSessionScope } from '../sync/onlineSessionLocal';
import type { DomainOperationBatch } from '../sync/domainOperations';
import type { CachedGlobalCatalog } from '../../types';
import { createOnlineSessionTransport } from '../sync/onlineSessionTransport';
import { userOwner } from '../sync/owner';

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
