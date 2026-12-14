import equal from 'fast-deep-equal';
import type { DomainOperationBatch } from '../sync/domainOperations';
import { normalizeDomainOperationBatch } from '../sync/domainOperations';
import { commitDomainOperations, type LocalWriteGuard } from '../sync/localDomainCommit';
import { readLocal } from '../sync/localArchiveBootstrap';
import type { LocalEnvelope } from '../sync/localEnvelopeValidation';
import { coversVectorClock, type SemanticOperation } from '../sync/semanticProjection';
import { deliverKindeCandidateJournal } from '../sync/kindeCandidateJournalBridge';
import { CloudReplicaTransportError } from '../sync/cloudReplicaTransport';
import { KindeCandidateBoundaryError, type KindeCandidateAccess } from './kindeCandidateClient';
import { withKindeCandidateLocalReadiness } from './kindeCandidateLocalReadiness';

type Principal = Extract<KindeCandidateAccess, { kind: 'consent-confirmed' }>['principal'];

type CandidateMutationOutcome =
    | { kind: 'cloud-acknowledged'; operations: number }
    | { kind: 'local-pending'; pendingCount: number }
    | { kind: 'local-only' };

const sameOperation = (a: SemanticOperation, b: SemanticOperation) => equal(a, b);

function normalizeKindeFitnessIntents(operation: DomainOperationBatch) {
    // Legal consent is trusted D1 state and cannot enter the fitness journal.
    const intents = normalizeDomainOperationBatch(operation);
    if (!intents.length || intents.some(intent => intent.type === 'legal-consent.set')) {
        throw new KindeCandidateBoundaryError();
    }
    return intents;
}

/**
 * An ordinary Kinde fitness intent is first committed with its semantic
 * journal in one encrypted IndexedDB transaction, then delivered through the
 * verified D1 receipt path. No Firebase store, implicit consent or optimistic
 * network success participates in this candidate-only use case.
 *
 * A new account intent needs connectivity and fresh trusted readiness. A
 * connection failure after local commit does not undo that durable intent.
 */
export async function submitKindeCandidateDomainIntent({
    expected, operation, stillCurrent, beforeCommit, send = fetch, browserCookies = () => document.cookie,
}: {
    expected: Readonly<Principal>;
    operation: DomainOperationBatch;
    stillCurrent: () => boolean;
    beforeCommit?: LocalWriteGuard;
    send?: typeof fetch;
    browserCookies?: () => string;
}): Promise<CandidateMutationOutcome> {
    if (navigator.onLine === false) throw new KindeCandidateBoundaryError();
    const intents = normalizeKindeFitnessIntents(operation);

    return withKindeCandidateLocalReadiness(
        { expected, stillCurrent, send, browserCookies },
        async ({ owner, access, local: initial, isCurrent }) => {
            const assertCurrent = () => { if (!isCurrent()) throw new KindeCandidateBoundaryError(); };
            assertCurrent();
            const replica = initial.replica;
            if (!replica) throw new KindeCandidateBoundaryError();
            const sameWriter = (record: LocalEnvelope | undefined): record is LocalEnvelope => Boolean(
                record && record.owner === owner
                && record.consentRevision === access.principal.healthConsentRevision
                && equal(record.data.legalConsent, access.legalConsent)
                && record.replica && record.actorId === replica.slot
                && record.replica.slot === replica.slot
                && record.replica.replicaId === replica.replicaId
                && record.replica.generation === replica.generation
                && !record.cloudIntegrityFence && !record.cloudflareReplicaRetirement
                && !record.cloudflareReplicaClaim && !record.archivedConsentJournals?.length
                && !(record.guestKindeImport && !record.guestKindeCompletion));

            // Domain intents can merge over other ordinary edits on the same
            // incarnation (including a sealed prefix). A changed writer or
            // integrity/management fence must instead stop the atomic commit.
            const committed = await commitDomainOperations(owner, intents, initial.data,
                record => navigator.onLine !== false && isCurrent() && sameWriter(record)
                    && Boolean(record.replica && record.replica.leaseUntilMs > Date.now())
                    && (!beforeCommit || beforeCommit(record)));
            assertCurrent();
            const durable = await readLocal(owner);
            assertCurrent();
            if (!sameWriter(durable)) throw new KindeCandidateBoundaryError();

            const allPending = (ops: readonly SemanticOperation[], pending: readonly SemanticOperation[]) =>
                ops.every(op => pending.some(candidate => sameOperation(candidate, op)));
            if (!allPending(committed.operations, durable.pending)) {
                // A concurrent writer/ACK may have moved the frontier. Never
                // claim a local journal or reissue the same user intention.
                throw new KindeCandidateBoundaryError();
            }
            if (committed.operations.length === 0) return { kind: 'local-only' };

            let outcome: Awaited<ReturnType<typeof deliverKindeCandidateJournal>> | undefined;
            try {
                outcome = await deliverKindeCandidateJournal({
                    expected: access.principal, stillCurrent: isCurrent, send, browserCookies,
                });
            } catch (error) {
                assertCurrent();
                // A terminal auth/consent refusal or invalid local state is NOT
                // a retryable transport outage, even if the journal survives.
                if (!(error instanceof CloudReplicaTransportError)
                    || (error.status !== 0 && ![408, 429, 500, 502, 503, 504].includes(error.status))) {
                    throw error;
                }
                // A lost HTTP response could mean D1 committed. Classify as
                // local-pending ONLY when the exact semantic journal still
                // exists; otherwise preserve the error for a fresh readback.
                const recovered = await readLocal(owner);
                assertCurrent();
                if (!sameWriter(recovered)
                    || !allPending(committed.operations, recovered.pending)) throw error;
                return { kind: 'local-pending', pendingCount: recovered.pending.length };
            }

            assertCurrent();
            const final = await readLocal(owner);
            assertCurrent();
            if (!sameWriter(final)) throw new KindeCandidateBoundaryError();

            const covered = (op: SemanticOperation) => {
                const meta = final.syncMetaByDocument[op.docPath];
                return Boolean(meta && coversVectorClock(meta.clock, op.clock));
            };
            const waiting = committed.operations.filter(op =>
                final.pending.some(candidate => sameOperation(candidate, op)));
            if (outcome === 'acknowledged' && waiting.length === 0
                && !final.cloudflareDelivery && committed.operations.every(covered)) {
                // The delivery path already verified and persisted the exact
                // D1 receipt. A single ACK never means all future edits drained.
                return { kind: 'cloud-acknowledged', operations: committed.operations.length };
            }
            if (waiting.length > 0 && committed.operations.every(op =>
                waiting.some(pending => sameOperation(pending, op)) || covered(op))) {
                return { kind: 'local-pending', pendingCount: final.pending.length };
            }
            // Even 'idle' after a concurrent ACK is not proof that THIS
            // invocation delivered its intent; ask the caller to reconcile.
            throw new KindeCandidateBoundaryError();
        },
    );
}
