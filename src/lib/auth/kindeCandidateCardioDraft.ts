import type { CardioSession, NutritionDay } from '../../types';
import { cardioDraftFromSession, EMPTY_CARDIO_DRAFT, prepareCardioSessionFields, type CardioDraftValues } from '../activityCardioForm';
import { isValidBusinessId } from '../businessIdentity';
import { openScopedDatedDraft } from '../sync/scopedDatedDraft';
import { generateId, getLocalDateString, parseDateInput } from '../utils/date';
import { z } from '../zod';
import { onlineDraftAttemptSchema } from '../sync/onlineDraftAttempt';
import { KindeDraftConflictError, KindeDraftDiscarded, datedDraftCheck, discardOnlineDatedConflict, recoverOnlineDatedDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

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
const draftSchema = fieldsSchema.extend({
    basis: z.string(),
    target: z.string().refine(value => value === '' || isValidBusinessId(value)),
    submitted: z.enum(['yes', 'no']),
    onlineAttempt: z.string().optional(),
});
type CardioDraftRecord = z.infer<typeof draftSchema>;

export type KindeCardioDraft = {
    initial: { date: string; sessionId: string | null; values: CardioDraftValues; submitted: boolean };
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
    const draft = await openScopedDatedDraft({ name, owner, revision, permitted, check: datedDraftCheck(draftSchema) });
    try {
        await recoverOnlineDatedDraft(name, draft, resolveAttempt);
        const requested = findInDay(sessionId, day);
        const basisChanged = (record: Pick<CardioDraftRecord, 'target' | 'basis'>) =>
            JSON.stringify(findInDay(record.target, day) ?? null) !== record.basis;
        const stored = draft.current();
        let fallback = observed(requested);
        if (stored) {
            const record = draftSchema.parse(stored);
            if (record.submitted === 'no' && !record.onlineAttempt && basisChanged(record)) {
                if (sessionId === null) fallback = observed(findInDay(record.target, day));
                await discardOnlineDatedConflict(draft, verifyDraftView);
                if (sessionId !== null && !requested) throw new KindeDraftDiscarded();
            }
        }
        const recovered = draft.current();
        if (sessionId !== null && !requested) {
            throw new Error('Sessione cardio non disponibile per questo giorno.');
        }
        const initial = draftSchema.parse(recovered ?? fallback);
        const showCurrent = initial.submitted === 'no' && basisChanged(initial);
        if (sessionId !== null && initial.target !== sessionId && !showCurrent) {
            throw new Error('Riprendi prima la bozza cardio conservata per questo giorno.');
        }
        const original = findInDay(initial.target, day);
        const existing = showCurrent ? requested ?? original : original;
        const currentBasis = observed(existing);
        const visible = showCurrent ? currentBasis : initial;
        const target = visible.target || null;
        const editable = () => {
            const current = draftSchema.parse(draft.current() ?? initial);
            if (current.submitted === 'yes') throw new Error('Salvataggio già tentato. Verifica l’archivio.');
            return current;
        };
        const { basis: _basis, target: _target, submitted, onlineAttempt: _attempt, ...values } = visible;
        return {
            handle: {
                initial: { date, sessionId: target, values, submitted: submitted === 'yes' },
                write: values => {
                    editable();
                    draft.replace(draftSchema.parse({ ...currentBasis, ...fieldsSchema.parse(values) }));
                },
                discard: draft.discard,
                close: draft.close,
            },
            prepare: () => {
                const current = editable();
                if (basisChanged(current)) {
                    throw new KindeDraftConflictError('Sessione cardio cambiata: bozza cifrata conservata.');
                }
                const prepared = prepareCardioSessionFields(current, date, existing);
                if (!prepared.ok) throw new Error(prepared.message);
                const session: CardioSession = { id: target ?? generateId('cardio'), ...prepared.fields };
                if (existing?.startedAt !== undefined && current.startTime === currentBasis.startTime) {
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
                        register(name, marker => draft.replace({ ...current, submitted: 'yes', onlineAttempt: JSON.stringify(marker) }));
                        return true;
                    },
                    clearAfterCommit: draft.discard,
                    verifyConfirmed: async () => {
                        const marker = draft.current()?.onlineAttempt;
                        return Boolean(marker && await resolveAttempt(name, onlineDraftAttemptSchema.parse(JSON.parse(marker)), true) === 'equivalent');
                    },
                };
            },
        };
    } catch (error) {
        draft.close();
        throw error;
    }
}
