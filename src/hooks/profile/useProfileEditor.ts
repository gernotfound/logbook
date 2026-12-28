import { useRef, useState } from 'react';
import { PROFILE_FIELDS, type ProfileField, type ProfileFieldEdits as FieldEdits, type ProfileDraftInput } from '../../lib/profileDraft';
import { HEIGHT_CM, parseHeightCm } from '../../lib/nutrition/measurementInput';
import type { UserProfile } from '../../types';
import type { DomainOperationBatch } from '../../lib/sync/domainOperations';

/** A session witness captured for one edit, not a reusable owner credential. */
export type ProfileEditWitness = {
    owner: string;
    isCurrent: () => boolean;
};

export type ProfileEditorSource = {
    owner: string | null;
    profile: UserProfile | undefined;
    deviceDraft?: ProfileDraftInput;
    capture: () => ProfileEditWitness | null;
    /** Resolves only once the intent is durable or proven to be a no-op. */
    dispatch: (operation: DomainOperationBatch) => Promise<void>;
};

/**
 * The biometric editor owns only the in-progress form and its revision.
 * Account and guest adapters provide the *one* domain-operation writer for
 * their owner; this module never reads an Auth SDK, Zustand or IndexedDB.
 */
export function useProfileEditor(
    source: ProfileEditorSource,
    showAlert: (message: string) => Promise<unknown>,
) {
    const [draft, setDraft] = useState<{
        witness: ProfileEditWitness;
        edits: FieldEdits;
    } | null>(null);
    const [persisted, setPersisted] = useState<FieldEdits>(() => source.deviceDraft?.initial.edits ?? {});
    const persistedRef = useRef(persisted);
    const saving = useRef(false);
    const currentDraft = draft && source.owner === draft.witness.owner && draft.witness.isCurrent() ? draft : null;
    const value = (field: ProfileField) => (source.deviceDraft ? persisted[field]?.value : currentDraft?.edits[field]?.value) ?? source.profile?.[field] ?? '';

    const update = (field: ProfileField, value: string) => {
        const witness = source.capture();
        if (!witness || witness.owner !== source.owner || !witness.isCurrent()) return;
        if (source.deviceDraft) {
            if (saving.current) return;
            try {
                source.deviceDraft.write(field, value);
                persistedRef.current = { ...persistedRef.current, [field]: { value } };
                setPersisted(persistedRef.current);
            } catch {
                void showAlert('Impossibile conservare la modifica sul dispositivo. La bozza precedente è conservata.');
            }
            return;
        }
        setDraft(previous => ({
            witness,
            edits: {
                ...(previous && previous.witness.owner === witness.owner && previous.witness.isCurrent()
                    ? previous.edits : {}),
                [field]: { value },
            },
        }));
    };

    const handleSaveProfile = async (event?: { preventDefault: () => void }) => {
        event?.preventDefault();
        // The save in progress holds the session: a repeated press is not a failure.
        if (saving.current) return;
        let witness: ProfileEditWitness | null = null;
        try {
            witness = source.capture();
            if (!witness || witness.owner !== source.owner || !witness.isCurrent()) {
                throw new Error('Profilo non attribuito alla sessione corrente.');
            }
            // Only an edited height is checked: clearing it, or saving another field, stays possible.
            const height = (source.deviceDraft ? persistedRef.current : currentDraft?.edits)?.height?.value;
            if (height && parseHeightCm(height) === null) {
                await showAlert(`Inserisci un’altezza valida. Valori ammessi: da ${HEIGHT_CM.min} a ${HEIGHT_CM.max} cm.`);
                return;
            }
            if (source.deviceDraft) {
                if (!Object.keys(persistedRef.current).length) return;
                saving.current = true;
                try {
                    const patch: Partial<UserProfile> = {};
                    for (const name of PROFILE_FIELDS) {
                        const edit = persistedRef.current[name];
                        if (edit) patch[name] = edit.value;
                    }
                    await source.dispatch({ type: 'profile.patch', patch });
                } finally { saving.current = false; }
                return;
            }
            if (!currentDraft) return;
            if (currentDraft.witness.owner !== witness.owner || !currentDraft.witness.isCurrent()) return;
            const submitted = currentDraft.edits;
            const patch: Partial<UserProfile> = {};
            for (const field of PROFILE_FIELDS) {
                const edit = submitted[field];
                if (edit) patch[field] = edit.value;
            }
            await source.dispatch({ type: 'profile.patch', patch });
            const saved = witness;
            if (!saved.isCurrent()) return;
            // Drop only the exact edits accepted by this save. A newer edit,
            // even one with the same value, belongs to a subsequent intent.
            setDraft(previous => {
                if (!saved.isCurrent() || !previous || previous.witness.owner !== saved.owner
                    || !previous.witness.isCurrent()) return previous;
                const edits = { ...previous.edits };
                for (const field of PROFILE_FIELDS) {
                    if (edits[field] === submitted[field]) delete edits[field];
                }
                return PROFILE_FIELDS.some(field => edits[field]) ? { ...previous, edits } : null;
            });
        } catch {
            if (!witness || witness.isCurrent()) {
                await showAlert('Errore durante il salvataggio del profilo.');
            }
        }
    };

    return {
        dob: value('dob'), height: value('height'), gender: value('gender'),
        setDob: (value: string) => update('dob', value),
        setHeight: (value: string) => update('height', value),
        setGender: (value: string) => update('gender', value),
        handleSaveProfile,
        hasDeviceDraft: Boolean(source.deviceDraft && Object.keys(persisted).length),
    };
}
