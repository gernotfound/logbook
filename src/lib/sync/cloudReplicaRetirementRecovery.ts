import equal from 'fast-deep-equal';
import {
    CloudReplicaMutationReconciliationRequiredError, CloudReplicaTransportError,
    type CloudReplicaControlSnapshot, type CloudReplicaMutationResult, type createCloudflareReplicaTransport,
} from './cloudReplicaTransport';
import {
    parseCloudflareReplicaRetirementIntent, type CloudflareReplicaRetirementIntent,
} from './cloudReplicaRetirementRecord';
import { readLocal } from './localArchiveBootstrap';
import { normalizeStorageOwner } from './owner';
import type { ReplicaIdentity } from './replicaProtocol';
import { updateArchiveRecord } from './secureArchiveRepository';
import { validateLocalEnvelope } from './localEnvelopeValidation';

type Guard = () => boolean;
type Transport = Pick<ReturnType<typeof createCloudflareReplicaTransport>, 'replayStoredRetirement' | 'retirementMutationOutcome' | 'control'>;
const SKEW_MS = 5 * 60 * 1000;
type Confirmation = CloudflareReplicaRetirementIntent['confirmation'];
type Entry = CloudReplicaControlSnapshot['replicas'][string];

function mayRetire(entry: Entry, confirmation: Confirmation): boolean {
    return Number.isSafeInteger(entry.leaseUntilMs) && (confirmation === undefined
        ? entry.leaseUntilMs + SKEW_MS < Date.now()
        : entry.lastSeq === confirmation.lastSeq && entry.checkpointAtMs === confirmation.checkpointAtMs
          && entry.leaseUntilMs === confirmation.leaseUntilMs);
}

function controlOwnerMatches(control: CloudReplicaControlSnapshot, owner: string): boolean {
    return control.uid === owner.slice(5);
}

function current(guard: Guard): void {
    if (!guard()) throw new Error('Retirement D1 invalidato dalla sessione: journal preservato.');
}

function account(ownerInput: string): string {
    const owner = normalizeStorageOwner(ownerInput);
    if (!owner.startsWith('user:') || owner.length <= 5) {
        throw new Error('Retirement D1 riservato a un account verificato.');
    }
    return owner;
}

function sameReplica(a: Pick<ReplicaIdentity, 'slot' | 'replicaId' | 'generation'>,
    b: Pick<ReplicaIdentity, 'slot' | 'replicaId' | 'generation'>): boolean {
    return a.slot === b.slot && a.replicaId === b.replicaId && a.generation === b.generation;
}

/**
 * The request, including the original mutationId, is committed in the
 * owner-encrypted IndexedDB vault BEFORE any network call. Without a witness
 * only expired leases are eligible. Explicit removal pins what was confirmed;
 * neither path proves causal GC safety or knowledge of another local journal.
 */
export async function stageCloudflareReplicaRetirement(
    ownerInput: string,
    control: CloudReplicaControlSnapshot,
    replica: Pick<ReplicaIdentity, 'slot' | 'replicaId' | 'generation'>,
    guard: Guard,
    confirmation?: Confirmation,
): Promise<CloudflareReplicaRetirementIntent> {
    const owner = account(ownerInput);
    current(guard);
    const entry = control.replicas[replica.slot];
    if (!Number.isSafeInteger(control.revision) || control.revision < 0
        || !Number.isSafeInteger(control.fenceEpoch) || control.fenceEpoch < 1
        || !Number.isSafeInteger(control.consentRevision) || control.consentRevision < 1
        || !entry || entry.status !== 'active' || !sameReplica({ ...entry, slot: replica.slot }, replica)
        || !controlOwnerMatches(control, owner)
        || !mayRetire(entry, confirmation)) {
        throw new Error('Replica D1 non ritirabile: rileggere il registro senza modificare il journal.');
    }

    const intent = parseCloudflareReplicaRetirementIntent({
        mutationId: crypto.randomUUID(), expectedRevision: control.revision,
        expectedFenceEpoch: control.fenceEpoch, consentRevision: control.consentRevision,
        replica: { slot: replica.slot, replicaId: replica.replicaId, generation: replica.generation },
        ...(confirmation === undefined ? {} : { confirmation: { ...confirmation } }),
    }, control.consentRevision);
    let staged: CloudflareReplicaRetirementIntent | undefined;
    await updateArchiveRecord<unknown>(owner, raw => {
        current(guard);
        const local = validateLocalEnvelope(raw, owner);
        if (!local || local.guestKindeReconciliationBatch || (local.guestKindeImport && !local.guestKindeCompletion)
            || local.cloudIntegrityFence || local.cloudflareDelivery
            || local.cloudflareReplicaClaim || local.cloudflareReplicaRetirement
            || local.consentRevision !== intent.consentRevision
            || (local.replica !== null && sameReplica(local.replica, intent.replica))) {
            throw new Error('Retirement D1 non installabile: archivio, consenso o sync non coerenti.');
        }
        staged = intent;
        return { ...local, cloudflareReplicaRetirement: intent, revision: local.revision + 1 };
    });
    current(guard);
    if (!staged) throw new Error('Intento retirement D1 non persistito.');
    return staged;
}

/**
 * A 409 is not evidence that the original retirement failed. Only a single
 * primary D1 read proving the original mutation absent AFTER its expected
 * CAS revision has been surpassed may authorize a new retirement request.
 * Membership is checked twice; an expired target must still be expired and
 * an explicitly confirmed target must retain its exact witness. The new
 * mutation replaces the sealed intent BEFORE any retry.
 */
async function rebaseUncommittedRetirement(
    owner: string,
    intent: CloudflareReplicaRetirementIntent,
    transport: Transport,
    csrfToken: string,
    guard: Guard,
): Promise<'retry-staged' | 'reconciliation-required'> {
    const outcome = await transport.retirementMutationOutcome(intent, csrfToken);
    current(guard);
    if (outcome.outcome !== 'not-committed') return 'reconciliation-required';

    const control = await transport.control();
    current(guard);
    const target = control.replicas[intent.replica.slot];
    if (control.revision !== outcome.currentRevision
        || control.revision <= intent.expectedRevision
        || control.fenceEpoch !== intent.expectedFenceEpoch
        || control.consentRevision !== intent.consentRevision
        || !target || target.status !== 'active'
        || !sameReplica({ ...target, slot: intent.replica.slot }, intent.replica)
        || !controlOwnerMatches(control, owner)
        || !mayRetire(target, intent.confirmation)) {
        return 'reconciliation-required';
    }

    const again = await transport.control();
    current(guard);
    if (!equal(control, again)) return 'reconciliation-required';

    const replacement = parseCloudflareReplicaRetirementIntent({
        ...intent, mutationId: crypto.randomUUID(), expectedRevision: control.revision,
    }, intent.consentRevision);
    await updateArchiveRecord<unknown>(owner, raw => {
        current(guard);
        const saved = validateLocalEnvelope(raw, owner);
        if (!saved || (saved.guestKindeImport && !saved.guestKindeCompletion)
            || saved.cloudIntegrityFence || saved.cloudflareDelivery
            || saved.cloudflareReplicaClaim || saved.cloudflareReplicaCancellation
            || saved.consentRevision !== intent.consentRevision
            || !equal(saved.cloudflareReplicaRetirement, intent)
            || (saved.replica !== null && sameReplica(saved.replica, intent.replica))
            || !mayRetire(target, intent.confirmation)) {
            throw new Error('Rebase retirement D1 concorrente o non autorizzato: intent e journal preservati.');
        }
        return { ...saved, cloudflareReplicaRetirement: replacement, revision: saved.revision + 1 };
    });
    current(guard);
    return 'retry-staged';
}

/**
 * A historical receipt is proof that the original retirement committed, but
 * not proof that the target is still retired. An unrelated control revision may
 * advance without invalidating this completed retirement. Require two stable
 * remote reads of the exact retired incarnation before clearing the intent.
 * A strictly newer, different incarnation at the same slot also proves that
 * the original retirement was superseded; it is not a grant or causal GC proof.
 * Never ACK any business journal entry from a membership receipt.
 */
export async function resumeCloudflareReplicaRetirement(
    ownerInput: string,
    transport: Transport,
    csrfToken: string,
    guard: Guard,
): Promise<'idle' | 'retired' | 'superseded' | 'retry-staged' | 'reconciliation-required'> {
    const owner = account(ownerInput);
    current(guard);
    if (!csrfToken) throw new Error('Sessione D1 assente: retirement sospeso.');
    const local = await readLocal(owner);
    current(guard);
    if (!local) throw new Error('Archivio locale assente: retirement sospeso.');
    const intent = local.cloudflareReplicaRetirement;
    if (!intent) return 'idle';
    if (local.guestKindeImport && !local.guestKindeCompletion) return 'reconciliation-required';
    if (local.cloudflareReplicaCancellation) return 'reconciliation-required';
    if (local.cloudIntegrityFence || local.cloudflareDelivery || local.cloudflareReplicaClaim
        || local.consentRevision !== intent.consentRevision
        || (local.replica !== null && sameReplica(local.replica, intent.replica))) {
        throw new Error('Barriera integrità D1: retirement sospeso.');
    }

    let receipt: CloudReplicaMutationResult;
    try {
        receipt = await transport.replayStoredRetirement(intent, csrfToken);
    } catch (error) {
        current(guard);
        if (!(error instanceof CloudReplicaMutationReconciliationRequiredError)) {
            if (error instanceof CloudReplicaTransportError && error.status === 409) {
                return rebaseUncommittedRetirement(owner, intent, transport, csrfToken, guard);
            }
            throw error;
        }
        // The transport already validated the original request/receipt binding.
        // The fresh control below must still prove this exact incarnation retired.
        receipt = error.historicalReceipt;
    }
    current(guard);
    if (receipt.action !== 'retire' || receipt.mutationId !== intent.mutationId
        || receipt.revision !== intent.expectedRevision + 1
        || !sameReplica(receipt.replica, intent.replica)
        || (intent.confirmation !== undefined && (receipt.baseSeq !== intent.confirmation.lastSeq
            || receipt.replica.checkpointAtMs !== intent.confirmation.checkpointAtMs
            || receipt.replica.leaseUntilMs !== intent.confirmation.leaseUntilMs))
        || !Number.isSafeInteger(receipt.currentRevision)
        || receipt.currentRevision < receipt.revision) return 'reconciliation-required';

    const control = await transport.control();
    current(guard);
    const entry = control.replicas[intent.replica.slot];
    const superseded = entry && entry.generation > receipt.replica.generation
        && entry.replicaId !== receipt.replica.replicaId;
    const exactRetirement = entry && entry.status === 'retired'
        && sameReplica({ ...entry, slot: intent.replica.slot }, intent.replica)
        && entry.lastSeq === receipt.baseSeq
        && entry.leaseUntilMs === receipt.replica.leaseUntilMs
        && entry.checkpointAtMs === receipt.replica.checkpointAtMs;
    if (control.revision < receipt.currentRevision
        || control.fenceEpoch !== intent.expectedFenceEpoch
        || control.consentRevision !== intent.consentRevision
        || !controlOwnerMatches(control, owner)
        || (!exactRetirement && !superseded)) {
        return 'reconciliation-required';
    }
    const again = await transport.control();
    current(guard);
    if (!equal(control, again)) return 'reconciliation-required';

    await updateArchiveRecord<unknown>(owner, raw => {
        current(guard);
        const saved = validateLocalEnvelope(raw, owner);
        if (!saved || (saved.guestKindeImport && !saved.guestKindeCompletion)
            || saved.cloudIntegrityFence || saved.cloudflareDelivery
            || saved.cloudflareReplicaClaim || saved.cloudflareReplicaCancellation
            || saved.consentRevision !== intent.consentRevision
            || !equal(saved.cloudflareReplicaRetirement, intent)) {
            throw new Error('Retirement D1 variato durante il salvataggio: journal preservato.');
        }
        return { ...saved, cloudflareReplicaRetirement: undefined, revision: saved.revision + 1 };
    });
    current(guard);
    return superseded ? 'superseded' : 'retired';
}
