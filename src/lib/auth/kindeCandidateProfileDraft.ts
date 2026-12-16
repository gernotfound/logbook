import equal from 'fast-deep-equal';
import { z } from '../zod';
import { PROFILE_FIELDS, type ProfileField, type ProfileDraftInput } from '../profileDraft';
import type { UserData, UserProfile } from '../../types';
import { openKindeCatalogDraft, KindeDraftConflictError, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const field = z.strictObject({ value: z.string(), basis: z.string().nullable() });
const schema = z.strictObject({
    version: z.literal(1), submitted: z.boolean(),
    edits: z.strictObject({ dob: field.optional(), height: field.optional(), gender: field.optional() }),
    selected: z.array(z.enum(PROFILE_FIELDS)).min(1).nullable(),
    retained: z.array(field.extend({ field: z.enum(PROFILE_FIELDS) })).optional(),
}).refine(record => record.submitted === (record.selected !== null)
    && (record.selected === null || (new Set(record.selected).size === record.selected.length
        && record.selected.every(name => !!record.edits[name]))));
type Draft = z.infer<typeof schema>;

type ProfileRecoveryEntry = {
    field: ProfileField; basis: string | null; proposed: string; current: string | null;
    status: 'available' | 'already-current' | 'conflict';
};
export type ProfileRecoverySelection = { kind: 'profile-recovery'; entries: ProfileRecoveryEntry[] };
export type KindeProfileDraft = ProfileDraftInput & {
    hasRetainedInput: boolean;
    reviewRecovery: () => ProfileRecoveryEntry[];
    close: () => void; discard: () => void;
};
export type KindeProfileController = KindeCatalogDraftController<KindeProfileDraft> & {
    prepareRecovery: (data: UserData, selection: ProfileRecoverySelection) => ReturnType<KindeCatalogDraftController<KindeProfileDraft>['prepare']>;
};

function review(edits: Draft['edits'], profile: UserProfile | undefined): ProfileRecoveryEntry[] {
    return PROFILE_FIELDS.flatMap(name => {
        const edit = edits[name];
        if (!edit) return [];
        const current = profile?.[name] ?? null;
        return [{ field: name, basis: edit.basis, proposed: edit.value, current,
            status: current === edit.value ? 'already-current' as const
                : current === edit.basis ? 'available' as const : 'conflict' as const }];
    });
}

function afterResolution(record: Draft): Draft | null {
    if (!record.submitted || !record.selected) throw new Error('Tentativo profilo non verificabile.');
    const edits = { ...record.edits };
    for (const name of record.selected) delete edits[name];
    return Object.keys(edits).length || record.retained?.length ? { ...record, edits, submitted: false, selected: null } : null;
}

export async function openKindeCandidateProfileDraft(scope: KindeDraftScope, data: UserData): Promise<KindeProfileController> {
    if (!scope.resolveAttempt) throw new Error('Profilo online non disponibile.');
    const device = await openKindeCatalogDraft<Draft>({
        ...scope, key: 'draft_profile', parse: value => schema.parse(value),
        initialize: () => ({ version: 1, submitted: false, edits: {}, selected: null }),
        resetAfterAbort: record => ({ ...record, submitted: false, selected: null }), afterResolution,
    });
    try {
        const draft = device.current();
        const initialReview = review(draft.edits, data.profile);
        const initialEdits = { ...draft.edits };
        const conflicts = initialReview.filter(entry => entry.status === 'conflict');
        if (!draft.submitted) for (const entry of conflicts) delete initialEdits[entry.field];
        const eligible = (edits: Draft['edits'], current: UserProfile | undefined) =>
            review(edits, current).filter(entry => entry.status !== 'conflict');
        const prepare = (current: UserData, selection?: ProfileRecoverySelection) => {
            const submitted = device.editable();
            const entries = structuredClone(selection ? selection.entries : eligible(submitted.edits, current.profile));
            if (!entries.length || new Set(entries.map(entry => entry.field)).size !== entries.length) {
                throw new KindeDraftConflictError('Profilo cambiato: nessuna modifica applicabile. Bozza conservata.');
            }
            const verify = (profile: UserProfile | undefined) => {
                const fresh = eligible(submitted.edits, profile);
                if (selection ? entries.some(entry => !equal(entry, fresh.find(candidate => candidate.field === entry.field)))
                    : !equal(entries, fresh)) {
                    throw new KindeDraftConflictError('Profilo cambiato: bozza conservata.');
                }
            };
            verify(current.profile);
            const patch: Partial<UserProfile> = {};
            for (const entry of entries) patch[entry.field] = entry.proposed;
            return device.prepareCommit(submitted, { type: 'profile.patch', patch }, envelope => {
                verify(envelope.data.profile);
            }, { selected: entries.map(entry => entry.field) });
        };
        return {
            handle: {
                initial: { edits: structuredClone(initialEdits), submitted: draft.submitted },
                hasRetainedInput: Boolean(draft.retained?.length || (!draft.submitted && conflicts.length)),
                write: (name, value) => {
                    const current = device.editable();
                    const previous = current.edits[name];
                    const basis = data.profile?.[name] ?? null;
                    // Reopening never changes the old input. A fresh edit
                    // replaces just this field from the verified view.
                    const retained = previous && previous.basis !== basis && previous.value !== basis
                        ? [...(current.retained ?? []), { field: name, ...previous }]
                        : current.retained;
                    device.persist({ ...current, edits: { ...current.edits, [name]: { value, basis } },
                        ...(retained ? { retained } : {}) });
                },
                reviewRecovery: () => review(device.editable().edits, data.profile),
                matchesBasis: current => eligible(device.current().edits, current).length > 0,
                close: device.close, discard: device.discard,
            },
            prepare: current => prepare(current),
            prepareRecovery: (current, selection) => prepare(current, selection),
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
