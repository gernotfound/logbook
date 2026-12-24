import { describe, expect, it } from 'vitest';
import { captureActivitySteps } from '../../src/lib/activity';
import { applyDomainOperations, type DomainOperation } from '../../src/lib/sync/domainOperations';
import { projectDocuments } from '../../src/lib/sync/documentProjection';
import type { CardioModality, LoggedMealItem, UserData, WorkoutSession } from '../../src/types';
import { base, catalog, compile } from './domainFixture';

const date = '2026-09-15';
const other = '2026-09-16';
const cardio = (id: string, modality: CardioModality = 'run') => ({ id, modality, durationMinutes: 30 });
const intake = (id: string, supplementId: string, amount: number) => ({ id, supplementId, amount, time: 8 });
const meal = (id: string, kcal = 100): LoggedMealItem => ({ id, name: id, meal: 'pranzo', quantity: 100, kcal, carbs: 10, pro: 5, fat: 2 });
const workout = (id: string, fields: Partial<WorkoutSession> = {}): WorkoutSession => ({ id, date, exercises: [], ...fields });
const archive = () => base({
    profile: { height: '170' },
    library: [{ id: 'row', name: 'Rematore', setsCount: 3, sets: [] }, { id: 'bench', name: 'Panca', setsCount: 3, sets: [] }],
    routines: [{ id: 'r1', name: 'Bassa', exercises: [{ exId: 'row', setsCount: 3 }] }, { id: 'r2', name: 'Alta', exercises: [{ exId: 'bench', setsCount: 3 }] }],
    trainingCycles: ['c1', 'c2'].map(id => ({ id, name: id, durationWeeks: 4, sessionsPerWeek: 1, routines: [{ routineId: 'r1', frequencyPerWeek: 1 }] })),
    activeCycleId: 'c1',
    supplements: [{ id: 's1', name: 'Creatina', unit: 'g', target: 5 }, { id: 's2', name: 'Magnesio', unit: 'mg' }],
    customFoods: [{ id: 'f1', name: 'Riso', kcal: 350, carbs: 78, pro: 7, fat: 1, isCustom: true }, { id: 'f2', name: 'Pane', kcal: 260, carbs: 50, pro: 8, fat: 2, isCustom: true }],
    history: [workout('w1'), workout('w2', { date: '2026-08-31' })],
    activeWorkout: workout('live'),
    activePains: ['knee'],
    catalogOverrides: { exercises: { x1: { name: 'Mio nome' } }, foods: { y1: { name: 'Mio cibo' } }, hiddenExerciseIds: ['h1', 'h2'], hiddenFoodIds: ['g1', 'g2'] },
    nutrition: {
        [date]: { date, weight: 80, steps: 5000, stepsSource: 'imported', stepsCapturedAt: 9, kcal: 200, carbs: 20, pro: 10, fat: 4, meals: [meal('m1'), meal('m2')],
            cardioSessions: [cardio('k1'), cardio('k2')], supplementsIntake: [intake('i1', 's1', 5), intake('i2', 's2', 200)] },
        [other]: { date: other, weight: 81, kcal: 0, carbs: 0, pro: 0, fat: 0, meals: [] },
    },
} as unknown as Partial<UserData>);
const ids = (items: ReadonlyArray<{ id?: string | number }> | undefined) => items?.map(item => item.id);
const today = (data: UserData) => data.nutrition![date];

type Case = [name: string, operation: DomainOperation, documents: string[], changed: string[], check: (after: UserData) => void];

// Every change must reach its own documents, leave all the other fields alone and be rebuilt identically elsewhere.
it.each<Case>([
    ['a day is deleted', { type: 'nutrition-day.delete', date }, ['nutrition_months/2026-09'], ['nutrition'],
        data => expect(Object.keys(data.nutrition!)).toEqual([other])],
    ['steps are typed over imported ones', { type: 'activity-steps.set', date, steps: 0 }, ['nutrition_months/2026-09'], ['nutrition'],
        data => { expect(today(data)).toMatchObject({ steps: 0, stepsSource: 'manual', weight: 80 }); expect(today(data)).not.toHaveProperty('stepsCapturedAt'); }],
    ['imported steps keep their time', { type: 'activity-steps.set', date: '2026-10-01', steps: 7000, source: 'imported', capturedAt: 0 }, ['nutrition_months/2026-10'], ['nutrition'],
        data => expect(data.nutrition!['2026-10-01']).toMatchObject({ steps: 7000, stepsSource: 'imported', stepsCapturedAt: 0, kcal: 0 })],
    ['confirmed steps are removed', { type: 'activity-steps.clear', date, expected: captureActivitySteps({ steps: 5000, stepsSource: 'imported', stepsCapturedAt: 9 } as never) }, ['nutrition_months/2026-09'], ['nutrition'],
        data => { for (const field of ['steps', 'stepsSource', 'stepsCapturedAt']) expect(today(data)).not.toHaveProperty(field); expect(today(data).weight).toBe(80); }],
    ['a cardio session is replaced', { type: 'cardio-session.upsert', date, session: cardio('k2', 'swim') }, ['nutrition_months/2026-09'], ['nutrition'],
        data => expect(today(data).cardioSessions?.map(item => item.modality)).toEqual(['run', 'swim'])],
    ['a cardio session is deleted', { type: 'cardio-session.delete', date, sessionId: 'k1', expected: cardio('k1') }, ['nutrition_months/2026-09'], ['nutrition'],
        data => { expect(ids(today(data).cardioSessions)).toEqual(['k2']); expect(today(data).weight).toBe(80); }],
    ['a logged food changes quantity', { type: 'nutrition-meal.edit', date, mealId: 'm2', quantity: 0 }, ['nutrition_months/2026-09'], ['nutrition'],
        data => { expect(today(data).meals).toEqual([meal('m1'), { ...meal('m2'), quantity: 0 }]); expect(today(data).weight).toBe(80); }],
    ['a logged food moves to another meal', { type: 'nutrition-meal.edit', date, mealId: 'm2', meal: 'cena' }, ['nutrition_months/2026-09'], ['nutrition'],
        data => expect(today(data).meals).toEqual([meal('m1'), { ...meal('m2'), meal: 'cena' }])],
    ['a logged food is deleted', { type: 'nutrition-meal.delete', date, mealId: 'm1' }, ['nutrition_months/2026-09'], ['nutrition'],
        data => { expect(ids(today(data).meals)).toEqual(['m2']); expect(today(data).kcal).toBeLessThan(200); expect(today(data).weight).toBe(80); }],
    ['an intake is added', { type: 'supplement-intake.add', date: other, intake: intake('i3', 's1', 0.5) }, ['nutrition_months/2026-09'], ['nutrition'],
        data => { expect(data.nutrition![other]).toMatchObject({ weight: 81, supplementsIntake: [{ id: 'i3', amount: 0.5 }] }); expect(today(data).supplementsIntake).toHaveLength(2); }],
    ['an intake is deleted', { type: 'supplement-intake.delete', date, intakeId: 'i1' }, ['nutrition_months/2026-09'], ['nutrition'],
        data => { expect(ids(today(data).supplementsIntake)).toEqual(['i2']); expect(today(data).weight).toBe(80); }],
    ['a supplement is edited', { type: 'supplement.edit', supplement: { id: 's2', name: 'Magnesio citrato', unit: 'mg', target: 300 } }, [''], ['supplements'],
        data => expect(data.supplements?.map(item => item.name)).toEqual(['Creatina', 'Magnesio citrato'])],
    ['a supplement is deleted, its intakes stay', { type: 'supplement.delete', id: 's1' }, [''], ['supplements'],
        data => expect(ids(data.supplements)).toEqual(['s2'])],
    ['a routine is created in alphabetical order', { type: 'routine.create', routine: { id: 'r3', name: 'Braccia', exercises: [] } }, [''], ['routines'],
        data => expect(data.routines?.map(item => item.name)).toEqual(['Alta', 'Bassa', 'Braccia'])],
    ['a routine is edited where it is', { type: 'routine.edit', id: 'r2', name: 'Zeta', exercises: [{ exId: 'row', setsCount: 4 }] }, [''], ['routines'],
        data => expect(data.routines).toMatchObject([{ id: 'r1', name: 'Bassa' }, { id: 'r2', name: 'Zeta', exercises: [{ exId: 'row', setsCount: 4 }] }])],
    ['a routine is deleted', { type: 'routine.delete', id: 'r1' }, [''], ['routines'], data => expect(ids(data.routines)).toEqual(['r2'])],
    ['a cycle that is not active is removed', { type: 'training-cycle.remove', expected: archive().trainingCycles![1], expectedActiveId: 'c1' }, [''], ['trainingCycles'],
        data => { expect(ids(data.trainingCycles)).toEqual(['c1']); expect(data.activeCycleId).toBe('c1'); }],
    ['a new cycle does not replace the active one', { type: 'training-cycle.upsert', cycle: { ...archive().trainingCycles![0], id: 'c3' }, expected: null }, [''], ['trainingCycles'],
        data => { expect(ids(data.trainingCycles)).toEqual(['c1', 'c2', 'c3']); expect(data.activeCycleId).toBe('c1'); }],
    ['a past workout is edited where it is', { type: 'history.upsert', workout: workout('w2', { date: '2026-08-31', moodRating: 5 }) }, ['history_months/2026-08'], ['history'],
        data => { expect(ids(data.history)).toEqual(['w1', 'w2']); expect(data.history![1].moodRating).toBe(5); }],
    ['a past workout without a date uses its start time', { type: 'history.upsert', workout: { id: 'w3', globalStartTime: new Date(2026, 6, 4, 12).getTime(), exercises: [] } }, ['history_months/2026-07'], ['history'],
        data => expect(ids(data.history)).toEqual(['w3', 'w1', 'w2'])],
    ['a past workout is deleted', { type: 'history.delete', id: 'w2' }, ['history_months/2026-08'], ['history'], data => expect(ids(data.history)).toEqual(['w1'])],
    ['a finished workout goes first and closes the live one', { type: 'workout.complete', workout: workout('live', { date: '2026-10-01' }), expectedActiveWorkoutId: 'live', activePains: ['elbow'] },
        ['', 'history_months/2026-10'], ['history', 'activeWorkout', 'activePains'],
        data => { expect(ids(data.history)).toEqual(['live', 'w1', 'w2']); expect(data.activeWorkout).toBeNull(); expect(data.activePains).toEqual(['elbow']); }],
    ['an exercise is saved as personal, in alphabetical order', { type: 'exercise.upsert', exercise: { id: 'curl', name: 'Curl', setsCount: 3, sets: [] } }, [''], ['library'],
        data => { expect(ids(data.library)).toEqual(['curl', 'bench', 'row']); expect(data.library![0].isDefault).toBe(false); }],
    ['a food is edited', { type: 'food.edit', food: { ...archive().customFoods![1], id: 'f2', kcal: 270 } }, [''], ['customFoods'],
        data => expect(data.customFoods?.map(item => [item.id, item.kcal, item.isCustom])).toEqual([['f1', 350, true], ['f2', 270, true]])],
    ['a food is deleted', { type: 'food.delete', id: 'f1' }, [''], ['customFoods'], data => expect(ids(data.customFoods)).toEqual(['f2'])],
    ['a catalog exercise is hidden', { type: 'catalog.exercise.visibility', id: 'h3', hidden: true }, [''], ['catalogOverrides'],
        data => expect(data.catalogOverrides).toEqual({ ...archive().catalogOverrides, hiddenExerciseIds: ['h1', 'h2', 'h3'] })],
    ['a catalog exercise is shown again', { type: 'catalog.exercise.visibility', id: 'h1', hidden: false }, [''], ['catalogOverrides'],
        data => expect(data.catalogOverrides).toEqual({ ...archive().catalogOverrides, hiddenExerciseIds: ['h2'] })],
    ['a catalog food is hidden', { type: 'catalog.food.visibility', id: 'g3', hidden: true }, [''], ['catalogOverrides'],
        data => expect(data.catalogOverrides).toEqual({ ...archive().catalogOverrides, hiddenFoodIds: ['g1', 'g2', 'g3'] })],
    ['a catalog food is shown again', { type: 'catalog.food.visibility', id: 'g1', hidden: false }, [''], ['catalogOverrides'],
        data => expect(data.catalogOverrides).toEqual({ ...archive().catalogOverrides, hiddenFoodIds: ['g2'] })],
    ['the last change to a catalog exercise is undone', { type: 'catalog.exercise.patch', id: 'x1', patch: { name: undefined } }, [''], ['catalogOverrides'],
        data => expect(data.catalogOverrides).toEqual({ ...archive().catalogOverrides, exercises: {} })],
    ['the last change to a catalog food is undone', { type: 'catalog.food.patch', id: 'y1', patch: { name: undefined } }, [''], ['catalogOverrides'],
        data => expect(data.catalogOverrides).toEqual({ ...archive().catalogOverrides, foods: {} })],
    ['a second catalog food is changed', { type: 'catalog.food.patch', id: 'y2', patch: { name: 'Altro' } }, [''], ['catalogOverrides'],
        data => expect(data.catalogOverrides?.foods).toEqual({ y1: { name: 'Mio cibo' }, y2: { name: 'Altro' } })],
])('%s', (_name, operation, documents, changed, check) => {
    const before = archive();
    const { after, operations, replay } = compile(before, operation);
    check(after);
    expect([...new Set(operations.map(item => item.docPath))].sort()).toEqual(documents);
    const untouched = (data: UserData) => Object.fromEntries(Object.entries(data).filter(([key]) => !changed.includes(key)));
    expect(untouched(after)).toEqual(untouched(before));
    const expected = projectDocuments(after, catalog);
    // A month left empty has no document, and the exercise archive is sorted again when it is shown.
    const content = (document: Record<string, unknown> | undefined) => ({ ...document, library: [...(document?.library as { id: string }[] ?? [])].sort((a, b) => a.id.localeCompare(b.id)) });
    for (const path of documents) expect(content(replay.get(path))).toEqual(content(expected.get(path)));
});

describe('refused changes', () => {
    it.each<[string, DomainOperation, string]>([
        ['steps with decimals', { type: 'activity-steps.set', date, steps: 1.5 }, 'Passi'],
        ['steps below zero', { type: 'activity-steps.set', date, steps: -1 }, 'Passi'],
        ['steps with an impossible time', { type: 'activity-steps.set', date, steps: 1, capturedAt: -1 }, 'timestamp'],
        ['steps changed after the confirmation', { type: 'activity-steps.clear', date, expected: { steps: 4999 } as never }, 'cambiati dopo la conferma'],
        ['a cardio session changed after the confirmation', { type: 'cardio-session.delete', date, sessionId: 'k1', expected: cardio('k1', 'bike') }, 'cambiata dopo la conferma'],
        ['a cardio session already gone', { type: 'cardio-session.delete', date: '2026-10-01', sessionId: 'k1', expected: cardio('k1') }, 'cambiata dopo la conferma'],
        ['a food no longer in the day', { type: 'nutrition-meal.edit', date, mealId: 'gone', quantity: 1 }, 'non più presente nella giornata'],
        ['a food of a day that does not exist', { type: 'nutrition-meal.edit', date: '2026-10-01', mealId: 'm1', quantity: 1 }, 'non più presente nella giornata'],
        ['a quantity below zero', { type: 'nutrition-meal.edit', date, mealId: 'm1', quantity: -1 }, 'Quantità'],
        ['a quantity that is not a number', { type: 'nutrition-meal.edit', date, mealId: 'm1', quantity: Number.NaN }, 'Quantità'],
        ['an empty meal type', { type: 'nutrition-meal.edit', date, mealId: 'm1', meal: ' ' }, 'Tipo di pasto'],
        ['an intake of nothing', { type: 'supplement-intake.add', date, intake: intake('i3', 's1', 0) }, 'positiva'],
        ['an intake without end', { type: 'supplement-intake.add', date, intake: intake('i3', 's1', Number.POSITIVE_INFINITY) }, 'positiva'],
        ['an intake of a deleted supplement', { type: 'supplement-intake.add', date, intake: intake('i3', 'gone', 1) }, 'non più presente nella libreria'],
        ['the edit of a deleted supplement', { type: 'supplement.edit', supplement: { id: 'gone', name: 'X', unit: 'g' } }, 'non più presente nella libreria'],
        ['a supplement without a name', { type: 'supplement.upsert', supplement: { id: 's3', name: ' ', unit: 'g' } }, 'obbligatori'],
        ['a supplement without a unit', { type: 'supplement.upsert', supplement: { id: 's3', name: 'X', unit: '' } }, 'obbligatori'],
        ['a supplement with a dose of zero', { type: 'supplement.upsert', supplement: { id: 's3', name: 'X', unit: 'g', portion: 0 } }, 'positive'],
        ['the edit of a deleted food', { type: 'food.edit', food: { ...archive().customFoods![0], id: 'gone' } }, 'non più presente nell’archivio'],
        ['a routine with a used id', { type: 'routine.create', routine: { id: 'r1', name: 'X', exercises: [] } }, 'già esistente'],
        ['a routine with the same exercise twice', { type: 'routine.edit', id: 'r1', name: 'X', exercises: [{ exId: 'row', setsCount: 1 }, { exId: 'row', setsCount: 2 }] }, 'duplicato'],
        ['the edit of a deleted routine', { type: 'routine.edit', id: 'gone', name: 'X', exercises: [] }, 'Routine non trovata'],
        ['a cycle saved under another identity', { type: 'training-cycle.upsert', cycle: { ...archive().trainingCycles![0], id: 'c3' }, expected: archive().trainingCycles![0] }, 'Identità'],
        ['a copy of a cycle without a real creation time', { type: 'training-cycle.duplicate', source: archive().trainingCycles![0], id: 'c3', createdAt: -1 }, 'creazione'],
        ['the removal of a cycle after the active one changed', { type: 'training-cycle.remove', expected: archive().trainingCycles![0], expectedActiveId: 'c2' }, 'attivo è cambiato'],
        ['a finished workout that is not the expected one', { type: 'workout.complete', workout: workout('w9'), expectedActiveWorkoutId: 'live', activePains: [] }, 'sessione attesa'],
        ['a finished workout that is not the live one', { type: 'workout.complete', workout: workout('w9'), expectedActiveWorkoutId: 'w9', activePains: [] }, 'sessione attiva'],
        ['a day that does not exist', { type: 'nutrition-day.delete', date: '2026-02-30' }, 'Data dominio'],
        ['a date with something around it', { type: 'nutrition-day.delete', date: `${date}T00` }, 'Data dominio'],
        ['a past workout without a date', { type: 'history.upsert', workout: { id: 'w3', exercises: [] } }, 'Data dominio'],
        ['two equal sets in one exercise', { type: 'active-workout.set', workout: workout('live', { exercises: [{ id: 'e', exId: 'row', sessionNote: '', sets: [{ id: 's', kg: '', reps: '' }, { id: 's', kg: '', reps: '' }] }] }) }, 'duplicato'],
        ['two equal segments in one set', { type: 'active-workout.set', workout: workout('live', { exercises: [{ id: 'e', exId: 'row', sessionNote: '', sets: [{ id: 's', kg: '', reps: '', segments: [{ id: 'g', kg: '', reps: '' }, { id: 'g', kg: '', reps: '' }] }] }] }) }, 'duplicato'],
    ])('%s', (_name, operation, message) => {
        const before = archive();
        expect(() => applyDomainOperations(before, operation)).toThrow(message);
        expect(before).toEqual(archive());
    });
});

it('nothing changes when there is nothing to remove or edit', () => {
    const before = archive();
    for (const operation of [
        { type: 'activity-steps.clear', date: '2026-10-01' }, { type: 'cardio-session.delete', date: '2026-10-01', sessionId: 'k1' },
        { type: 'nutrition-meal.edit', date, mealId: 'm1' }, { type: 'history.delete', id: 'gone' },
    ] satisfies DomainOperation[]) {
        const { after, operations } = compile(before, operation);
        expect(after).toEqual(before);
        expect(operations).toEqual([]);
    }
});
