import equal from 'fast-deep-equal';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import { readBrowserValueStrict } from './browserStorage';
import { normalizeStorageOwner } from './owner';
import { updateArchiveRecord } from './secureArchiveRepository';
import { validateLocalEnvelope } from './localEnvelopeValidation';

const parse = (value: unknown) => UserDataSchema.parse(value) as unknown as UserData;

export const ownerConsentRevision = (owner: string) => {
    if (!owner.startsWith('user:')) return {};
    // The generation is durably published only after the trusted server check
    // and an atomic pending-journal check. Pure local recovery code must not
    // require a live consent API request just to initialize its archive.
    const raw = readBrowserValueStrict(`logbook:v2:${owner}:health-consent-generation`);
    if (raw === null) return {};
    if (!/^[1-9]\d*$/.test(raw)) throw new Error('Generazione consenso locale non valida');
    const revision = Number(raw);
    if (!Number.isSafeInteger(revision)) throw new Error('Generazione consenso fuori limite');
    return { consentRevision: revision };
};

export async function advanceLocalConsentRevisionIfClean(
    owner: string, revision: number, guard?: () => boolean, erasedBeforeRevision?: number,
): Promise<boolean | 'erased'> {
    owner = normalizeStorageOwner(owner);
    if (!owner.startsWith('user:') || !Number.isSafeInteger(revision) || revision < 1
        || (erasedBeforeRevision !== undefined && (!Number.isSafeInteger(erasedBeforeRevision)
            || erasedBeforeRevision < 1 || erasedBeforeRevision >= revision))) {
        throw new Error('Generazione consenso non valida');
    }
    let ready: boolean | 'erased' = false;
    await updateArchiveRecord<any>(owner, raw => {
        if (guard && !guard()) throw new Error('Sessione cambiata durante la riconciliazione del consenso.');
        const current = validateLocalEnvelope(raw, owner);
        if (!current) { ready = true; return raw; }
        const previous = current.consentRevision ?? 0;
        if (previous > revision) throw new Error('Generazione locale più recente del server');
        if (previous === revision) { ready = true; return raw; }
        // An ACKed journal is not proof that its business data survived a
        // server-confirmed erasure. Keep the original envelope unchanged.
        if (erasedBeforeRevision !== undefined && previous <= erasedBeforeRevision) {
            ready = 'erased';
            return raw;
        }
        // The last original or reconciliation ACK can leave an empty journal
        // before the independent readback and completion. Retain the original
        // generation for recovery and rights, not as an online consent grant.
        if (current.pending.length > 0 || current.guestKindeReconciliationBatch
            || (current.guestKindeImport && !current.guestKindeCompletion)) { ready = false; return raw; }
        ready = true;
        return { ...current, consentRevision: revision, replica: null, revision: current.revision + 1 };
    });
    return ready;
}

export async function revertRejectedConsent(owner: string, expected: UserData['legalConsent'], previous: UserData['legalConsent'], guard: () => boolean): Promise<void> {
    owner = normalizeStorageOwner(owner);
    if (!guard()) throw new Error('Ripristino consenso invalidato dal cambio sessione');
    await updateArchiveRecord<any>(owner, raw => {
        // The vault can stay unlocked across Auth epochs and consent changes.
        // A late failure must not retire another session's durable intent.
        if (!guard()) throw new Error('Ripristino consenso invalidato dal cambio sessione');
        const current = validateLocalEnvelope(raw, owner);
        if (!current || !equal(current.data.legalConsent, expected)) return raw!;
        if (current.cloudflareDelivery) {
            throw new Error('Intento D1 pendente: rollback del consenso sospeso senza alterare il journal.');
        }

        const legalConsentOps = current.pending.filter(op =>
            op.docPath === ''
            && op.path[0] === 'legalConsent'
            && op.actorId === current.actorId
        );
        const rejectedSeq = legalConsentOps.reduce((max, op) => Math.max(max, op.seq), -1);
        // An old rejection must not undo a consent already acknowledged by a concurrent flush.
        if (rejectedSeq < 0) return raw!;
        const pending = current.pending.filter(op => !(
            op.docPath === ''
            && op.path[0] === 'legalConsent'
            && op.actorId === current.actorId
            && op.seq === rejectedSeq
        ));
        const data = parse({ ...current.data, legalConsent: previous });
        // A rollback changes the authenticated envelope and must invalidate
        // previews captured before it, even when unrelated intents remain.
        return { ...current, data, pending, revision: current.revision + 1 };
    });
}
