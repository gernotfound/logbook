import { z } from '../zod';
import { PROFILE_FIELDS, type ProfileDraftInput } from '../profileDraft';
import type { UserData, UserProfile } from '../../types';
import { openKindeCatalogDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const field = z.strictObject({ value: z.string(), basis: z.string().nullable() });
const schema = z.strictObject({
    version: z.literal(1), submitted: z.boolean(),
    edits: z.strictObject({ dob: field.optional(), height: field.optional(), gender: field.optional() }),
});
type Draft = z.infer<typeof schema>;
export type KindeProfileDraft = ProfileDraftInput & { close: () => void; discard: () => void };

export async function openKindeCandidateProfileDraft(scope: KindeDraftScope, data: UserData): Promise<KindeCatalogDraftController<KindeProfileDraft>> {
    if (!scope.resolveAttempt) throw new Error('Profilo online non disponibile.');
    const device = await openKindeCatalogDraft<Draft>({
        ...scope, key: 'draft_profile', parse: value => schema.parse(value),
        initialize: () => ({ version: 1, submitted: false, edits: {} }),
    });
    try {
        const draft = device.current();
        const matches = (edits: Draft['edits'], current: UserProfile | undefined) =>
            PROFILE_FIELDS.every(name => !edits[name] || edits[name].basis === (current?.[name] ?? null));
        return {
            handle: {
                initial: { edits: structuredClone(draft.edits), submitted: draft.submitted },
                write: (name, value) => {
                    const current = device.editable();
                    // Capture the base of each field on its first edit; reopening
                    // a draft never silently adopts the server's changed value.
                    const basis = current.edits[name] ? current.edits[name].basis : data.profile?.[name] ?? null;
                    device.persist({ ...current, edits: { ...current.edits, [name]: { value, basis } } });
                },
                matchesBasis: current => matches(device.current().edits, current),
                close: device.close, discard: device.discard,
            },
            prepare: current => {
                const submitted = device.editable();
                const patch: Partial<UserProfile> = {};
                for (const name of PROFILE_FIELDS) {
                    const edit = submitted.edits[name];
                    if (edit) patch[name] = edit.value;
                }
                if (!Object.keys(patch).length) throw new Error('Nessuna modifica al profilo.');
                if (!matches(submitted.edits, current.profile)) throw new Error('Profilo cambiato: bozza conservata.');
                return device.prepareCommit(submitted, { type: 'profile.patch', patch }, envelope => {
                    if (!matches(submitted.edits, envelope.data.profile)) throw new Error('Profilo cambiato: bozza conservata.');
                });
            },
        };
    } catch (error) {
        device.close();
        throw error;
    }
}
