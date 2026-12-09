import { storageOwner } from './session';
import { equivalentWorkoutSnapshot } from './workoutSnapshotEquality';
import type { WorkoutSession } from '../../types';
import { requireHealthConsentWritable } from '../healthConsent';
import { readDeviceValueStrict, writeDeviceValue } from './deviceStorage';
import { commitDomainOperations, readLocal, WorkoutIntentConflictError, type LocalWriteGuard } from './localRepository';
import { assertWorkoutSessionIdentities } from './domainOperations/validation';
import {
    MAX_SEQUENCE, slotName, validatedWorkout, parseIntent, readRecoverySlots,
    readWorkoutDeviceIntent, unwrapWorkoutDeviceSnapshot,
    readDeviceConsentRevision, assertWorkoutSnapshotEpoch,
    type PlainWorkoutSnapshot, type WorkoutDeviceIntent,
} from './workoutDeviceIntentRecords';

export {
    readDeviceConsentRevision,
    assertWorkoutSnapshotEpoch,
    readWorkoutDeviceIntent,
    unwrapWorkoutDeviceSnapshot,
} from './workoutDeviceIntentRecords';
export type { WorkoutDeviceIntent } from './workoutDeviceIntentRecords';

/** Never delete an independent edit: only a proved committed ancestry is pruned. */
export async function releaseCommittedWorkoutSlot(
    owner: string,
    intent: Pick<WorkoutDeviceIntent, 'generation' | 'sequence' | 'intentId' | 'parentIntentId' | 'ancestorIds'>,
): Promise<void> {
    const envelope = await readLocal(owner);
    const marker = envelope?.lastWorkoutDeviceIntent;
    if (marker?.generation !== intent.generation || marker.sequence !== intent.sequence
        || marker.intentId !== intent.intentId) return;
    const slots = new Map(readRecoverySlots(owner).map(slot => [slot.intent.intentId, slot]));
    const visited = new Set<string>();
    const toRelease: Array<{ name: string; intent: WorkoutDeviceIntent }> = [];
    let id: string | undefined = intent.intentId;
    let parent: string | undefined = intent.parentIntentId;
    while (id && !visited.has(id)) {
        visited.add(id);
        const slot = slots.get(id);
        if (slot) {
            if (slot.intent.generation !== intent.generation) throw new WorkoutIntentConflictError('Catena copie workout incoerente.');
            parent = slot.intent.parentIntentId;
            // This key is immutable; no editor can reuse it for a future edit.
            toRelease.push(slot);
        }
        id = parent;
        parent = undefined;
    }
    for (const ancestorId of intent.ancestorIds ?? []) {
        if (visited.has(ancestorId)) continue;
        const slot = slots.get(ancestorId);
        if (!slot) continue;
        if (slot.intent.generation !== intent.generation) throw new WorkoutIntentConflictError('Ascendenza workout non valida.');
        toRelease.push(slot);
    }
    // Remove oldest ancestors first and the committed head LAST. A partial
    // localStorage failure must leave the newest authenticated witness for retry.
    // Validate the entire chain before beginning the non-transactional cleanup.
    for (const slot of toRelease.reverse()) writeDeviceValue(slot.name, null, owner);
}
/** A single device record carries both workout and origin epoch; no two-key torn witness. */
export function persistPlainWorkoutSnapshot(workout: WorkoutSession | null, owner = storageOwner()): void {
    const current = readDeviceConsentRevision(owner);
    if (owner.startsWith('user:')) {
        const old = readDeviceValueStrict('workout', owner);
        // No durable copy exists to modify: a no-op clear must not require
        // account consent before an account's initial health-data acceptance.
        if (current === undefined) {
            if (workout === null && old === null) return;
            throw new Error('Generazione consenso workout non verificabile: nessuno snapshot creato.');
        }
        if (old !== null) {
            let value: unknown;
            try { value = JSON.parse(old); }
            catch { throw new Error('Snapshot workout esistente corrotto: copia preservata.'); }
            const source = unwrapWorkoutDeviceSnapshot(value, owner);
            assertWorkoutSnapshotEpoch(owner, source.consentRevision);
            if (!source.isIntent) {
                // Replacing even an authenticated plain draft must not erase an
                // invalid instance identity before explicit data recovery.
                try { assertWorkoutSessionIdentities(source.workout as WorkoutSession, 'Snapshot workout esistente'); }
                catch { throw new Error('Snapshot workout esistente con identificativi non validi: copia preservata.'); }
            }
        }
    }
    if (owner.startsWith('user:') && workout !== null) {
        // A device writer must not create a new account snapshot that boot
        // would immediately quarantine as an unidentifiable persisted record.
        assertWorkoutSessionIdentities(workout, 'Nuovo snapshot workout');
    }
    const value = workout === null ? null : current === undefined
        ? JSON.stringify(workout)
        : JSON.stringify({
            __logbookWorkoutSnapshot: 1, owner, consentRevision: current, workout,
        } satisfies PlainWorkoutSnapshot);
    writeDeviceValue('workout', value, owner);
}

export function saveWorkoutDeviceIntent(
    owner: string,
    previous: WorkoutSession | null,
    workout: WorkoutSession,
    observedBase: WorkoutSession | null,
): WorkoutDeviceIntent {
    // Every new authenticated device edit must carry the consent witness
    // before either the private slot or the shared key can be written.
    const epoch = readDeviceConsentRevision(owner);
    if (owner.startsWith('user:') && epoch === undefined) {
        throw new Error('Generazione consenso workout non verificabile: nessun intento creato.');
    }
    const existing = readWorkoutDeviceIntent(owner);
    if (existing && existing.consentRevision !== epoch) {
        throw new Error('Workout appartenente a un consenso precedente: copia dispositivo preservata.');
    }
    if (!existing) {
        const raw = readDeviceValueStrict('workout', owner);
        if (raw !== null) {
            const source = unwrapWorkoutDeviceSnapshot(JSON.parse(raw) as unknown, owner);
            assertWorkoutSnapshotEpoch(owner, source.consentRevision);
            const previousSnapshot = validatedWorkout(source.workout, false);
            if (!equivalentWorkoutSnapshot(previousSnapshot, previous)) {
                throw new Error('Snapshot workout cambiato da un’altra scheda: dati preservati.');
            }
        }
    }
    if (existing && !equivalentWorkoutSnapshot(existing.workout, previous)) {
        throw new Error('Workout modificato da un’altra scheda: recupero protetto senza sovrascrivere i dati.');
    }
    if (existing && existing.sequence >= MAX_SEQUENCE) throw new Error('Contatore recupero workout esaurito.');
    const token = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte => byte.toString(16).padStart(2, '0')).join('');
    const generation = existing?.generation ?? token();
    const intent: WorkoutDeviceIntent = {
        __logbookWorkoutIntent: 1, owner, generation,
        sequence: (existing?.sequence ?? 0) + 1,
        ...(epoch !== undefined ? { consentRevision: epoch } : {}),
        intentId: token(),
        ...(existing ? {
            parentIntentId: existing.intentId,
            ancestorIds: [existing.intentId, ...(existing.ancestorIds ?? [])].slice(0, 64),
        } : {}),
        baseline: existing ? existing.baseline : observedBase,
        workout,
    };
    // Persist the private copy FIRST. If another tab races on the shared key
    // or this second write fails, the new workout still survives the crash.
    writeDeviceValue(slotName(intent.intentId), JSON.stringify(intent), owner);
    writeDeviceValue('workout', JSON.stringify(intent), owner);
    return intent;
}

/**
 * Auth-confirmed boot boundary: replay only this device's proved, newer intent.
 * No cloud call or second queue. The domain transaction atomically writes data,
 * semantic journal AND the applied intent generation/sequence.
 */
export async function recoverWorkoutDeviceIntent(owner: string, guard: LocalWriteGuard): Promise<void> {
    if (!owner.startsWith('user:')) return;
    const shared = readWorkoutDeviceIntent(owner);
    if (!guard()) throw new Error('Sessione cambiata durante il recupero del workout.');
    const slots = readRecoverySlots(owner);
    if (!shared && slots.length === 0) return;
    requireHealthConsentWritable(owner);
    const envelope = await readLocal(owner);
    if (!guard()) throw new Error('Sessione cambiata durante il recupero del workout.');
    if (!envelope) throw new Error('Workout locale presente senza archivio principale verificabile. Dati preservati.');

    const applied = envelope.lastWorkoutDeviceIntent;
    if (applied?.intentId) {
        const committed = slots.find(slot => slot.intent.intentId === applied.intentId);
        if (committed) await releaseCommittedWorkoutSlot(owner, committed.intent);
    }
    const unresolved = readRecoverySlots(owner);
    const byId = new Map(unresolved.map(slot => [slot.intent.intentId, slot.intent]));
    const parents = new Set(unresolved.flatMap(slot => slot.intent.parentIntentId ? [slot.intent.parentIntentId] : []));
    const heads = unresolved.filter(slot => !parents.has(slot.intent.intentId));
    if (heads.length > 1 || (unresolved.length > 0 && heads.length !== 1)) {
        throw new WorkoutIntentConflictError('Più schede hanno modifiche workout non riconciliate. Le copie sono preservate.');
    }
    const candidate = heads[0]?.intent ?? shared;
    if (!candidate) return;
    const descendsFrom = (ancestorId: string): boolean => {
        if (candidate.ancestorIds?.includes(ancestorId)) return true;
        let cursor: WorkoutDeviceIntent | undefined = candidate;
        const seen = new Set<string>();
        while (cursor?.parentIntentId && !seen.has(cursor.parentIntentId)) {
            if (cursor.parentIntentId === ancestorId) return true;
            seen.add(cursor.parentIntentId);
            cursor = byId.get(cursor.parentIntentId);
        }
        return false;
    };
    if (shared && candidate !== shared && shared.intentId !== candidate.intentId) {
        if (shared.generation !== candidate.generation || shared.sequence >= candidate.sequence
            || !descendsFrom(shared.intentId)) {
            throw new WorkoutIntentConflictError('Snapshot workout di più schede divergenti. Copie preservate.');
        }
    }
    if (applied?.generation === candidate.generation && applied.sequence < candidate.sequence
        && !descendsFrom(applied.intentId)) {
        throw new WorkoutIntentConflictError('Modifica workout senza ascendenza verificabile: copie preservate.');
    }
    const intent = candidate;
    if (envelope.lastClosedWorkoutId === intent.workout.id || envelope.closedWorkoutIds?.includes(intent.workout.id!)) {
        // The journal has committed the closure. The obsolete device record
        // cannot resurrect a completed or deleted workout.
        return;
    }
    if (applied?.generation === intent.generation) {
        if (applied.sequence > intent.sequence) {
            if (unresolved.length) {
                throw new WorkoutIntentConflictError('Intento workout di un’altra scheda non riconciliato. Copia privata preservata.');
            }
            return;
        }
        if (applied.sequence === intent.sequence) {
            // A concurrent tab can publish different workout bytes with the same
            // generation/sequence. Sequence equality alone is not idempotence.
            if (applied.intentId !== intent.intentId) {
                throw new WorkoutIntentConflictError('Conflitto tra modifiche concorrenti del workout: snapshot device preservato.');
            }
            return;
        }
    }

    if (applied?.generation !== intent.generation && !equivalentWorkoutSnapshot(envelope.data.activeWorkout, intent.baseline)) {
        if (equivalentWorkoutSnapshot(envelope.data.activeWorkout, intent.workout)) return;
        throw new Error('Recupero workout sospeso: lo stato locale è cambiato in un’altra scheda. La copia originale è preservata.');
    }
    // A private uncommitted edit cannot acquire provenance from the
    // destination envelope: the original consent revision must match.
    const activeRevision = envelope.consentRevision ?? 0;
    if (intent.consentRevision !== activeRevision) {
        throw new Error('Workout di una generazione di consenso non verificabile: copia di recupero preservata.');
    }
    // readLocal(), catalog loading and other tabs can interleave after the
    // previous inventory. Revalidate the exact candidate and all siblings in
    // the synchronous IndexedDB update callback, immediately before journal
    // publication. A newly arrived independent edit must remain uncommitted
    // rather than silently selecting the stale winner.
    const witnessImage = unresolved.map(slot => [slot.name, JSON.stringify(slot.intent)]);
    const sharedImage = JSON.stringify(shared);
    const guardAndVerifyWitnesses: LocalWriteGuard = () => {
        if (!guard()) return false;
        const current = readRecoverySlots(owner);
        if (JSON.stringify(readWorkoutDeviceIntent(owner)) !== sharedImage
            || current.length !== witnessImage.length
            || current.some((slot, index) => slot.name !== witnessImage[index][0]
                || JSON.stringify(slot.intent) !== witnessImage[index][1])) {
            throw new WorkoutIntentConflictError(
                'Copie workout cambiate prima del commit locale: nessun replay eseguito, dati preservati.',
            );
        }
        return true;
    };
    await commitDomainOperations(owner, { type: 'active-workout.set', workout: intent.workout }, envelope.data, guardAndVerifyWitnesses,
        { generation: intent.generation, sequence: intent.sequence, consentRevision: intent.consentRevision, intentId: intent.intentId,
            parentIntentId: intent.parentIntentId, ancestorIds: intent.ancestorIds, baseline: intent.baseline });
    if (!guard()) throw new Error('Sessione cambiata durante il recupero del workout.');
    // Repair the shared snapshot if this tab crashed after writing its private
    // slot but before publishing the common device key.
    const latestRaw = readDeviceValueStrict('workout', owner);
    const latestShared = latestRaw === null ? null : readWorkoutDeviceIntent(owner);
    // A plain workout is NOT an absent device snapshot. Another tab may have
    // saved a device-only draft after the journal commit; it has no immutable
    // per-edit witness and must never be overwritten by the repair.
    if (latestRaw !== null && !latestShared) {
        throw new WorkoutIntentConflictError('Snapshot workout concorrente senza intento: originale preservato.');
    }
    if (latestShared && latestShared.intentId === intent.intentId
        && JSON.stringify(latestShared) !== JSON.stringify(intent)) {
        throw new WorkoutIntentConflictError('Snapshot workout concorrente con identità riutilizzata: originale preservato.');
    }
    if (!latestShared || latestShared.intentId !== intent.intentId) {
        if (latestShared) {
            // Supersede only an older ancestor with an authenticated private copy.
            if (latestShared.generation !== intent.generation
                || latestShared.sequence >= intent.sequence
                || !intent.ancestorIds?.includes(latestShared.intentId)) {
                throw new WorkoutIntentConflictError('Snapshot concorrente durante il recupero. Copia privata preservata.');
            }
            const ancestorRaw = readDeviceValueStrict(slotName(latestShared.intentId), owner);
            let ancestor: WorkoutDeviceIntent | null = null;
            if (ancestorRaw !== null) {
                try { ancestor = parseIntent(JSON.parse(ancestorRaw) as unknown, owner); }
                catch { /* An unreadable ancestor cannot justify replacing the shared copy. */ }
            }
            if (!ancestor || JSON.stringify(ancestor) !== JSON.stringify(latestShared)) {
                throw new WorkoutIntentConflictError('Snapshot workout senza copia indipendente verificabile: originale preservato.');
            }
        }
        // Detect an observable change after the proof above. localStorage is
        // not transactional across tabs; never claim this is a cross-tab CAS.
        if (readDeviceValueStrict('workout', owner) !== latestRaw) {
            throw new WorkoutIntentConflictError('Snapshot workout cambiato durante la riparazione: originale preservato.');
        }
        writeDeviceValue('workout', JSON.stringify(intent), owner);
    }
    // Cleanup failure only retains an authenticated duplicate, never loses a journal.
    try { await releaseCommittedWorkoutSlot(owner, intent); } catch { /* keep the backup */ }
}
