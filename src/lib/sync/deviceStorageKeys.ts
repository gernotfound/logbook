import { storageOwner } from './session';

/** Owner-scoped storage identifiers have no consent, network or provider side effects. */
export const deviceKey = (name: string, owner = storageOwner()) => `logbook:v2:${owner}:${name}`;

/** Protected device records never alias plaintext names from suspended tabs. */
export const protectedDeviceKey = (name: string, owner = storageOwner()) => {
    if (!name || name.startsWith('sealed:')) throw new Error('Chiave dispositivo protetta non valida.');
    return deviceKey('sealed:' + name, owner);
};

/** Session witness and deadline of the last verified access: no workout or health data. */
export const WORKOUT_GRANT_NAME = 'workout-offline-grant';
export const ACTIVE_WORKOUT_DRAFT = 'draft:active-workout';
export const SIGN_OUT_PRESERVED_COPY = 'sign-out-preserved-copy';

// Shared inventory of account catalog/editor records. These keys are raw
// recovery evidence; their inclusion does not grant portable restore.
export const ACCOUNT_EDITOR_DRAFT_KEYS = [
    'draft_routine', 'draft_exercise', 'draft_measurement', 'draft_sleep',
    'draft_training_cycle', 'draft_nutrition_planning', 'draft_profile', 'draft_custom_food', 'draft_meal_portion', 'draft_supplements', ACTIVE_WORKOUT_DRAFT, 'draft:history-workout',
] as const;
