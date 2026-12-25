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

type ProfileEntry = {
    field: ProfileField; basis: string | null; proposed: string; current: string | null;
    status: 'available' | 'already-current' | 'conflict';
};
export type KindeProfileDraft = ProfileDraftInput & {
    hasRetainedInput: boolean;
    close: () => void; discard: () => void;
};
export type KindeProfileController = KindeCatalogDraftController<KindeProfileDraft>;

function review(edits: Draft['edits'], profile: UserProfile | undefined): ProfileEntry[] {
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
    const device = await openKindeCatalogDraft<Draft>({
        ...scope, key: 'draft_profile', parse: value => schema.parse(value),
        initialize: () => ({ version: 1, submitted: false, edits: {}, selected: null }),
        resetAfterAbort: record => ({ ...record, submitted: false, selected: null }), afterResolution,
    });
    try {
        const original = device.current();
        if (!original.submitted) {
            const edits = { ...original.edits };
            for (const name of PROFILE_FIELDS) {
                const input = edits[name];
                if (input && input.basis !== (data.profile?.[name] ?? null)) delete edits[name];
            }
            const retained = original.retained?.filter(input => input.basis === (data.profile?.[input.field] ?? null));
            if (!equal(edits, original.edits) || retained?.length !== original.retained?.length) {
                await device.discardConflict({ ...original, edits, retained }, Boolean(Object.keys(edits).length || retained?.length));
            }
        }
        const draft = device.current();
        const eligible = (edits: Draft['edits'], current: UserProfile | undefined) =>
            review(edits, current).filter(entry => entry.status !== 'conflict');
        const prepare = (current: UserData) => {
            const submitted = device.editable();
            const entries = eligible(submitted.edits, current.profile);
            if (!entries.length) {
                throw new KindeDraftConflictError('Profilo cambiato: nessuna modifica applicabile. Bozza conservata.');
            }
            const verify = (profile: UserProfile | undefined) => {
                if (!equal(entries, eligible(submitted.edits, profile))) {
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
                initial: { edits: structuredClone(draft.edits), submitted: draft.submitted },
                hasRetainedInput: Boolean(draft.retained?.length),
                write: (name, value) => {
                    const current = device.editable();
                    const basis = data.profile?.[name] ?? null;
                    device.persist({ ...current, edits: { ...current.edits, [name]: { value, basis } } });
                },
                close: device.close, discard: device.discard,
            },
            prepare,
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
