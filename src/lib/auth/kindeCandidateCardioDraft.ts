import type { CardioSession, NutritionDay } from '../../types';
import { cardioDraftFromSession, EMPTY_CARDIO_DRAFT, prepareCardioSessionFields, type CardioDraftValues } from '../activityCardioForm';
import { isValidBusinessId } from '../businessIdentity';
import { openScopedDatedDraft } from '../sync/scopedDatedDraft';
import { generateId, getLocalDateString, parseDateInput } from '../utils/date';
import { z } from '../zod';
import { onlineDraftAttemptSchema } from '../sync/onlineDraftAttempt';
import { KindeDraftConflictError, KindeDraftDiscarded, discardOnlineDatedConflict, recoverOnlineDatedDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const fieldsSchema = z.strictObject({
    modality: z.string(),
    durationMinutes: z.string(),
    intensity: z.string(),
    structure: z.string(),
    averageHeartRate: z.string(),
    distanceKm: z.string(),
    notes: z.string(),
    startTime: z.string(),
});
const snapshotSchema = fieldsSchema.extend({
    basis: z.string(),
    target: z.string().refine(value => value === '' || isValidBusinessId(value)),
});
const draftSchema = snapshotSchema.extend({
    submitted: z.enum(['yes', 'no']),
    onlineAttempt: z.string().optional(),
    onlineRetained: z.string().optional(),
    evidenceOnly: z.literal('yes').optional(),
});
const retainedSchema = z.array(snapshotSchema);
type CardioDraftRecord = z.infer<typeof draftSchema>;
const retainedFrom = (record: CardioDraftRecord) => record.onlineRetained
    ? retainedSchema.parse(JSON.parse(record.onlineRetained)) : [];

export type KindeCardioDraft = {
    initial: { date: string; sessionId: string | null; values: CardioDraftValues; submitted: boolean; stale: boolean };
    hasRetainedInput: boolean;
    write: (values: CardioDraftValues) => void;
    discard: () => void;
    close: () => void;
};

export async function openKindeCandidateCardioDraft({
    owner, revision, permitted, resolveAttempt, verifyDraftView, date, sessionId, day,
}: KindeDraftScope & {
    date: string;
    sessionId: string | null;
    day?: NutritionDay;
}): Promise<KindeCatalogDraftController<KindeCardioDraft>> {
    if (parseDateInput(date) !== date || date > getLocalDateString()) throw new Error('Data attività non valida.');
    if (sessionId !== null && !isValidBusinessId(sessionId)) throw new Error('Sessione cardio non valida.');
    const findInDay = (id: string | null, source?: NutritionDay) => source?.cardioSessions?.find(session => session.id === id);
    const observed = (session?: CardioSession): CardioDraftRecord => ({
        ...(session ? cardioDraftFromSession(session) : EMPTY_CARDIO_DRAFT),
        basis: JSON.stringify(session ?? null), submitted: 'no', target: session?.id ?? '',
    });

    // The target stays inside the encrypted daily record. Retention remains
    // device-only even when the editor starts working on a different session.
    const name = 'draft:activity-cardio:' + date;
    const draft = await openScopedDatedDraft({ name, owner, revision, permitted });
    try {
        const afterResolution = (values: Record<string, string>) => {
            const record = draftSchema.parse(values);
            return retainedFrom(record).length && record.onlineRetained
                ? { ...observed(findInDay(record.target, day)), onlineRetained: record.onlineRetained, evidenceOnly: 'yes' } : null;
        };
        await recoverOnlineDatedDraft(name, draft, resolveAttempt, afterResolution);
        const requested = findInDay(sessionId, day);
        const basisChanged = (record: Pick<CardioDraftRecord, 'target' | 'basis'>) =>
            JSON.stringify(findInDay(record.target, day) ?? null) !== record.basis;
        const stored = draft.current();
        let fallback = observed(requested);
        if (verifyDraftView && stored) {
            const record = draftSchema.parse(stored);
            if (record.submitted === 'no' && !record.onlineAttempt) {
                const earlier = retainedFrom(record);
                const retained = earlier.filter(input => !basisChanged(input));
                const diverged = record.evidenceOnly !== 'yes' && basisChanged(record);
                if (diverged || retained.length !== earlier.length) {
                    if (diverged && sessionId === null) fallback = observed(findInDay(record.target, day));
                    const next = diverged ? fallback : record;
                    const { onlineRetained: _old, ...fields } = next;
                    const remaining = retained.length ? { ...fields, onlineRetained: JSON.stringify(retained) } : fields;
                    await discardOnlineDatedConflict(draft, verifyDraftView,
                        retained.length || (!diverged && record.evidenceOnly !== 'yes') ? remaining : undefined);
                    if (diverged && sessionId !== null && !requested) throw new KindeDraftDiscarded();
                }
            }
        }
        const recovered = draft.current();
        if (sessionId !== null && !requested && (resolveAttempt || recovered === null)) {
            throw new Error('Sessione cardio non disponibile per questo giorno.');
        }
        const initial = draftSchema.parse(recovered ?? fallback);
        const diverges = (record: CardioDraftRecord) => record.evidenceOnly !== 'yes' && basisChanged(record);
        const showCurrent = !!resolveAttempt && initial.submitted === 'no'
            && (initial.evidenceOnly === 'yes' || diverges(initial));
        if (sessionId !== null && initial.target !== sessionId && !showCurrent) {
            throw new Error('Riprendi prima la bozza cardio conservata per questo giorno.');
        }
        const original = findInDay(initial.target, day);
        const existing = showCurrent ? requested ?? (initial.evidenceOnly === 'yes' ? undefined : original) : original;
        const currentBasis = observed(existing);
        const visible = showCurrent ? currentBasis : initial;
        const target = visible.target || null;
        const stale = !resolveAttempt && basisChanged(initial);
        const editable = () => {
            const current = draftSchema.parse(draft.current() ?? initial);
            if (current.submitted === 'yes') throw new Error('Salvataggio già tentato. Verifica l’archivio.');
            if (stale) throw new Error('Sessione originale cambiata: bozza cifrata conservata.');
            return current;
        };
        const { basis: _basis, target: _target, submitted, onlineAttempt: _attempt,
            onlineRetained: _retained, evidenceOnly: _evidence, ...values } = visible;
        return {
            handle: {
                initial: { date, sessionId: target, values, submitted: submitted === 'yes', stale },
                hasRetainedInput: !!resolveAttempt && (retainedFrom(initial).length > 0 || showCurrent),
                write: values => {
                    const active = editable();
                    const fields = fieldsSchema.parse(values);
                    if (!resolveAttempt) {
                        draft.replace(draftSchema.parse({ ...active, ...fields }));
                        return;
                    }
                    const retained = retainedFrom(active);
                    draft.replace(draftSchema.parse({ ...currentBasis, ...fields,
                        ...(retained.length ? { onlineRetained: JSON.stringify(retained) } : {}) }));
                },
                discard: draft.discard,
                close: draft.close,
            },
            prepare: () => {
                const current = editable();
                if (resolveAttempt && (current.evidenceOnly === 'yes' || diverges(current))) {
                    throw new KindeDraftConflictError('Sessione cardio cambiata: bozza cifrata conservata.');
                }
                const prepared = prepareCardioSessionFields(current, date, existing);
                if (!prepared.ok) throw new Error(prepared.message);
                const session: CardioSession = { id: target ?? generateId('cardio'), ...prepared.fields };
                if (resolveAttempt && existing?.startedAt !== undefined && current.startTime === currentBasis.startTime) {
                    session.startedAt = existing.startedAt;
                }
                return {
                    operation: { type: 'cardio-session.upsert', date, session },
                    beforeCommit: (envelope, register) => {
                        if (envelope?.owner !== owner || envelope.consentRevision !== revision) return false;
                        const latestDay = envelope.data.nutrition?.[date];
                        if (JSON.stringify(findInDay(target, latestDay) ?? null) !== current.basis
                            || (target === null && latestDay?.cardioSessions?.some(item => item.id === session.id))) {
                            throw new KindeDraftConflictError('Sessione cardio cambiata: bozza cifrata conservata.');
                        }
                        if (JSON.stringify(editable()) !== JSON.stringify(current)) return false;
                        if (register) register(name, marker => draft.replace({ ...current, submitted: 'yes', onlineAttempt: JSON.stringify(marker) }));
                        else {
                            if (resolveAttempt) throw new Error('Tentativo Protocollo 4 privo di prova atomica.');
                            draft.replace({ ...current, submitted: 'yes' });
                        }
                        return true;
                    },
                    clearAfterCommit: () => {
                        const current = draft.current();
                        const remaining = resolveAttempt && current ? afterResolution(current) : null;
                        if (!remaining) { draft.discard(); return; }
                        draft.replace(remaining);
                        draft.close();
                    },
                    verifyConfirmed: async () => {
                        const marker = draft.current()?.onlineAttempt;
                        return Boolean(resolveAttempt && marker && await resolveAttempt(name, onlineDraftAttemptSchema.parse(JSON.parse(marker)), true) === 'equivalent');
                    },
                };
            },
        };
    } catch (error) {
        draft.close();
        throw error;
    }
}
