import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { KindeCandidateActivity } from '../../../src/components/Data/KindeCandidateActivity';
import { KindeCandidateBiometry } from '../../../src/components/Data/KindeCandidateBiometry';
import { KindeCandidateMeasurementTabs } from '../../../src/components/Data/KindeCandidateMeasurements';
import { KindeCandidateSleep } from '../../../src/components/Data/KindeCandidateSleep';
import { KindeCandidateNutritionMeals } from '../../../src/components/Nutrition/KindeCandidateNutritionMeals';
import { KindeCandidateExercises } from '../../../src/components/Training/KindeCandidateExercises';
import { KindeCandidateRoutines } from '../../../src/components/Training/KindeCandidateRoutines';
import { KindeCandidateTrainingCycles } from '../../../src/components/Training/KindeCandidateTrainingCycles';
import { KindeCandidateTrainingHistory } from '../../../src/components/Training/KindeCandidateTrainingHistory';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';
import { UnreadableDeviceRecordError } from '../../../src/lib/sync/scopedDeviceRecord';
import { accountRealm, dialogs, type Realm } from './accountEditorFixture';

const owner = 'user:k_' + 'X'.repeat(43);
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const press = (name: string | RegExp) => act(async () => { fireEvent.click(button(name)); });
let dialog: ReturnType<typeof dialogs>;
beforeEach(() => { dialog = dialogs(); });
afterEach(() => { cleanup(); localStorage.clear(); });

const none = () => {};
const meals = (tab: 'meals' | 'supplements') => (realm: Realm) =>
    <KindeCandidateNutritionMeals realm={realm} tab={tab} diaryId="diary" onSelectMeals={none} onSelectArchive={none} />;

/** A page, the editor it opens, its copy on the device and the button that opens it. */
const onRequest: [string, string, string, (realm: Realm) => ReactElement][] = [
    ['draft_routine', 'openRoutineDraft', 'Riprendi', realm => <KindeCandidateRoutines realm={realm} />],
    ['draft_exercise', 'openExerciseDraft', 'Riprendi', realm => <KindeCandidateExercises realm={realm} />],
    ['draft_training_cycle', 'openCycleDraft', 'Riprendi', realm => <KindeCandidateTrainingCycles realm={realm} />],
    ['draft:history-workout', 'openHistoryWorkoutDraft', 'Riprendi', realm => <KindeCandidateTrainingHistory realm={realm} />],
    ['draft_measurement', 'openMeasurementDraft', 'Riprendi', realm => <KindeCandidateMeasurementTabs realm={realm} dataId="data"
        activeTab="measurements" chosenDate={null} onChooseDate={none} onSelectMeasurements={none} onSelectHistory={none} onSelectSleepDate={none} />],
    ['draft_sleep', 'openSleepDraft', 'Riprendi', realm => <KindeCandidateSleep realm={realm} chosenDate={null} onChooseDate={none} />],
    ['draft:activity-steps:x', 'openStepsDraft', 'Inserisci passi', realm => <KindeCandidateActivity realm={realm} />],
    ['draft:activity-cardio:x', 'openCardioDraft', 'Aggiungi cardio', realm => <KindeCandidateActivity realm={realm} />],
];
const withPage: [string, string, (realm: Realm) => ReactElement][] = [
    ['draft_profile', 'openProfileDraft', realm => <KindeCandidateBiometry realm={realm} />],
    ['draft_custom_food', 'openCustomFoodDraft', meals('meals')],
    ['draft_meal_portion', 'openMealPortionDraft', meals('meals')],
    ['draft_supplements', 'openSupplementDraft', meals('supplements')],
];

function setup(name: string, method: string, page: (realm: Realm) => ReactElement, reason?: Error) {
    const slot = protectedDeviceKey(name, owner);
    localStorage.setItem(slot, 'rovinata');
    const copy = { name, raw: 'rovinata' };
    const drafts = Object.fromEntries(['openCustomFoodDraft', 'openMealPortionDraft', 'openSupplementDraft']
        .map(other => [other, vi.fn(async () => ({ initial: { active: null, form: null, intakes: [], submitted: false }, close: vi.fn(), discard: vi.fn() }))]));
    const open = vi.fn().mockRejectedValue(reason ?? new UnreadableDeviceRecordError(copy));
    const discardUnreadableDraft = vi.fn(async () => { localStorage.removeItem(slot); });
    const account = accountRealm({ library: [], routines: [], trainingCycles: [], history: [], nutrition: {}, customFoods: [], supplements: [], profile: {} },
        { ...drafts, [method]: open, discardUnreadableDraft });
    render(page(account.realm));
    return { ...account, copy, open, discardUnreadableDraft };
}

describe('a copy that can no longer be read', () => {
    it.each(onRequest)('is dropped from its page only after a yes (%s)', async (name, method, opener, page) => {
        const { copy, discardUnreadableDraft } = setup(name, method, page);
        dialog.confirm.mockResolvedValueOnce(false);
        await press(opener);
        expect(dialog.confirm).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('non si può più leggere'),
            'Copia non leggibile', { confirm: 'Elimina la copia', cancel: 'Non ora' });
        expect(discardUnreadableDraft).not.toHaveBeenCalled();
        expect(button(opener).disabled).toBe(false);
        await press(opener);
        expect(discardUnreadableDraft).toHaveBeenCalledExactlyOnceWith(copy);
        expect(dialog.alert).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: 'Riprendi' })).toBeNull();
    });

    it.each(onRequest)('is never blamed when the editor is only busy (%s)', async (name, method, opener, page) => {
        const { discardUnreadableDraft } = setup(name, method, page, new Error('La bozza è aperta in un’altra scheda.'));
        await press(opener);
        expect(dialog.confirm).not.toHaveBeenCalled();
        expect(dialog.alert).toHaveBeenCalledOnce();
        expect(discardUnreadableDraft).not.toHaveBeenCalled();
    });

    it.each(withPage)('frees an editor that opens with its page (%s)', async (name, method, page) => {
        const { copy, open, discardUnreadableDraft } = setup(name, method, page);
        await act(async () => {});
        expect(screen.getByRole('alert').textContent).toContain('non si può più leggere');
        expect(screen.queryByRole('button', { name: 'Riprova' })).toBeNull();
        const before = open.mock.calls.length;
        await press('Elimina la copia');
        expect(dialog.confirm).toHaveBeenCalledOnce();
        expect(discardUnreadableDraft).toHaveBeenCalledExactlyOnceWith(copy);
        expect(open.mock.calls.length).toBe(before + 1);
    });

    it.each(withPage)('only retries when the reason may pass (%s)', async (name, method, page) => {
        setup(name, method, page, new Error('locked'));
        await act(async () => {});
        expect(button('Riprova')).toBeDefined();
        expect(screen.queryByRole('button', { name: 'Elimina la copia' })).toBeNull();
    });

    it('says so when it could not be dropped, and stays silent after the session ended', async () => {
        const { discardUnreadableDraft, endSession } = setup(...(['draft_routine', 'openRoutineDraft', onRequest[0][3]] as const));
        discardUnreadableDraft.mockRejectedValueOnce(new Error('changed'));
        await press('Riprendi');
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('La copia non è stata eliminata. Riprova.');
        expect(button('Riprendi')).toBeDefined();
        dialog.confirm.mockImplementationOnce(async () => { endSession(); return true; });
        await press('Riprendi');
        expect(discardUnreadableDraft).toHaveBeenCalledOnce();
    });
});
