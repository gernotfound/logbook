import type { CloudReplicaControlSnapshot } from './cloudReplicaTransport';
import {
    parseCloudflareReplicaRetirementIntent, type CloudflareReplicaRetirementIntent,
} from './cloudReplicaRetirementRecord';
import { normalizeStorageOwner } from './owner';
import type { ReplicaIdentity } from './replicaProtocol';
import { updateArchiveRecord } from './secureArchiveRepository';
import { validateLocalEnvelope } from './localEnvelopeValidation';

type Guard = () => boolean;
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
