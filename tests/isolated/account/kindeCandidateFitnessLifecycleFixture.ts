import { afterEach, beforeEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import type { KindeCandidateFitnessRealm, KindeCandidateFitnessSnapshot } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import type { useKindeAccountSession } from '../../../src/contexts/auth/useKindeAccountSession';
import { openKindeCandidateFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { releaseLegacyTestIdentityReader } from '../../setup';

const uid = 'k_' + 'U'.repeat(43);
export const owner = 'user:' + uid;
const principal = { uid, fenceEpoch: 1, healthConsentRevision: 1, emailVerified: true };
export const snapshot: KindeCandidateFitnessSnapshot = {
    owner,
    principal: { uid, fenceEpoch: 1, healthConsentRevision: 1 },
    data: { profile: { height: '180' } } as KindeCandidateFitnessSnapshot['data'],
};
export const confirmed = (generation = 1) => ({
    view: { phase: 'consent-confirmed', generation, principal },
    recheckSessionDenial: vi.fn(async () => false),
}) as unknown as ReturnType<typeof useKindeAccountSession>;
export const signedOut = () => ({
    view: { phase: 'signed-out', generation: 2 },
}) as unknown as ReturnType<typeof useKindeAccountSession>;

export function mockRealm() {
    const mock = {
        isCurrent: vi.fn(() => true),
        isOfflinePendingCurrent: vi.fn(() => false),
        isConfirmedRefreshCurrent: vi.fn(() => false),
        snapshot: vi.fn(() => snapshot),
        refresh: vi.fn(async () => snapshot),
        retainForeground: vi.fn(() => false),
        revalidateForeground: vi.fn(async () => false),
        submit: vi.fn(async () => ({ kind: 'cloud-acknowledged' as const, operations: 1 })),
        openSupplementDraft: vi.fn<KindeCandidateFitnessRealm['openSupplementDraft']>(),
        saveSupplementDraft: vi.fn<KindeCandidateFitnessRealm['saveSupplementDraft']>(),
        saveSupplementIntakeDraft: vi.fn<KindeCandidateFitnessRealm['saveSupplementIntakeDraft']>(),
        openMealPortionDraft: vi.fn<KindeCandidateFitnessRealm['openMealPortionDraft']>(),
        saveMealPortionDraft: vi.fn<KindeCandidateFitnessRealm['saveMealPortionDraft']>(),
        removeMealPortionDraft: vi.fn<KindeCandidateFitnessRealm['removeMealPortionDraft']>(),
        openCustomFoodDraft: vi.fn<KindeCandidateFitnessRealm['openCustomFoodDraft']>(),
        saveCustomFoodDraft: vi.fn<KindeCandidateFitnessRealm['saveCustomFoodDraft']>(),
        openProfileDraft: vi.fn<KindeCandidateFitnessRealm['openProfileDraft']>(),
        saveProfileDraft: vi.fn<KindeCandidateFitnessRealm['saveProfileDraft']>(),
        openPlanningDraft: vi.fn<KindeCandidateFitnessRealm['openPlanningDraft']>(),
        savePlanningDraft: vi.fn<KindeCandidateFitnessRealm['savePlanningDraft']>(),
        openRoutineDraft: vi.fn<KindeCandidateFitnessRealm['openRoutineDraft']>(),
        saveRoutineDraft: vi.fn<KindeCandidateFitnessRealm['saveRoutineDraft']>(),
        openExerciseDraft: vi.fn<KindeCandidateFitnessRealm['openExerciseDraft']>(),
        saveExerciseDraft: vi.fn<KindeCandidateFitnessRealm['saveExerciseDraft']>(),
        openMeasurementDraft: vi.fn<KindeCandidateFitnessRealm['openMeasurementDraft']>(),
        saveMeasurementDraft: vi.fn<KindeCandidateFitnessRealm['saveMeasurementDraft']>(),
        openSleepDraft: vi.fn<KindeCandidateFitnessRealm['openSleepDraft']>(),
        saveSleepDraft: vi.fn<KindeCandidateFitnessRealm['saveSleepDraft']>(),
        openStepsDraft: vi.fn<KindeCandidateFitnessRealm['openStepsDraft']>(),
        saveStepsDraft: vi.fn<KindeCandidateFitnessRealm['saveStepsDraft']>(),
        openCardioDraft: vi.fn<KindeCandidateFitnessRealm['openCardioDraft']>(),
        saveCardioDraft: vi.fn<KindeCandidateFitnessRealm['saveCardioDraft']>(),
        openCycleDraft: vi.fn<KindeCandidateFitnessRealm['openCycleDraft']>(),
        saveCycleDraft: vi.fn<KindeCandidateFitnessRealm['saveCycleDraft']>(),
        openWorkoutDraft: vi.fn<KindeCandidateFitnessRealm['openWorkoutDraft']>(),
        saveWorkoutDraft: vi.fn<KindeCandidateFitnessRealm['saveWorkoutDraft']>(),
        closeWorkoutDraft: vi.fn<KindeCandidateFitnessRealm['closeWorkoutDraft']>(),
        openHistoryWorkoutDraft: vi.fn<KindeCandidateFitnessRealm['openHistoryWorkoutDraft']>(),
        saveHistoryWorkoutDraft: vi.fn<KindeCandidateFitnessRealm['saveHistoryWorkoutDraft']>(),
        close: vi.fn(),
    };
    return mock;
}

export function registerKindeCandidateFitnessLifecycleFixture() {
    beforeEach(() => {
    releaseLegacyTestIdentityReader();
    localStorage.clear();
    vi.mocked(openKindeCandidateFitnessRealm).mockReset();
});
    afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});
}
