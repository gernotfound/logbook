import type { UserProfile } from '../types';

export const PROFILE_FIELDS = ['dob', 'height', 'gender'] as const;
export type ProfileField = typeof PROFILE_FIELDS[number];
export type ProfileFieldEdits = Partial<Record<ProfileField, { value: string }>>;

export type ProfileDraftInput = {
    initial: { edits: ProfileFieldEdits; submitted: boolean };
    write: (field: ProfileField, value: string) => void;
    matchesBasis: (profile: UserProfile | undefined) => boolean;
};
