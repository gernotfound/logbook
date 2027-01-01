import { describe, expect, it } from 'vitest';
import type { CachedGlobalCatalog, WorkoutSession } from '../../src/types';
import { applyDomainOperations, type DomainOperation } from '../../src/lib/sync/domainOperations';
import { projectDocuments, projectDocumentsAtPaths, documentPathsTouchedByChange } from '../../src/lib/sync/documentProjection';
import { base, catalog, compile } from './domainFixture';
import { businessChanges } from './businessDiff';

describe('Batched history edits across monthly documents', () => {
    it('preserves moved, deleted and untouched workouts across monthly documents', () => {
        const history: WorkoutSession[] = Array.from({ length: 72 }, (_, index) => ({
            id: `history-${index}`,
            date: index % 2 === 0 ? '2026-08-15' : '2026-07-15',
            exercises: [],
        }));
        const moved = history.slice(0, 24).map(workout => ({ ...workout, date: '2026-09-15' }));
        const deleted = new Set(history.slice(24, 42).map(workout => String(workout.id)));
        const before = base({ history });
        const after = base({ history: [
            ...moved,
            ...history.slice(24).filter(workout => !deleted.has(String(workout.id))),
        ] });
        const batch: DomainOperation[] = [
            ...moved.map(workout => ({ type: 'history.upsert' as const, workout })),
            ...[...deleted].map(id => ({ type: 'history.delete' as const, id })),
        ];
        const { after: reduced, operations, replay } = compile(before, batch);
        expect(new Set(reduced.history)).toEqual(new Set(after.history));
        const affected = new Set([...moved.map(workout => String(workout.id)), ...deleted]);
        expect(operations.length).toBeGreaterThan(0);
        expect(operations.every(operation => operation.docPath.startsWith('history_months/')
            && affected.has(String(operation.path[0])))).toBe(true);
        for (const workout of moved) {
            const previousMonth = Number(String(workout.id).split('-')[1]) % 2 === 0 ? '2026-08' : '2026-07';
            expect(replay.get(`history_months/${previousMonth}`)?.[String(workout.id)]).toBeUndefined();
            expect(replay.get('history_months/2026-09')?.[String(workout.id)]).toMatchObject({ date: '2026-09-15' });
        }
        for (const id of deleted) {
            const previousMonth = Number(id.split('-')[1]) % 2 === 0 ? '2026-08' : '2026-07';
            expect(replay.get(`history_months/${previousMonth}`)?.[id]).toBeUndefined();
        }
        expect(replay.get('history_months/2026-08')?.['history-42']).toMatchObject({ date: '2026-08-15' });
        expect(replay.get('history_months/2026-07')?.['history-43']).toMatchObject({ date: '2026-07-15' });
    });
});

describe('Domain Operations projection regressions', () => {
    const withGlobalCatalog: CachedGlobalCatalog = {
        ...catalog,
        exercises: [
            { id: 'g1', name: 'Global one', setsCount: 3 },
            { id: 'g2', name: 'Global two', setsCount: 3 },
        ],
        foods: [
            { id: 7, name: 'Global food', kcal: 100, carbs: 10, pro: 10, fat: 2 },
        ],
    };
    const before = base({
        library: [
            { id: 'g1', name: 'Renamed global one', setsCount: 3, sets: [], isDefault: true },
            { id: 'custom', name: 'Custom', setsCount: 3, sets: [], isDefault: false },
        ],
        customFoods: [{ id: 7, name: 'Global food', kcal: 100, carbs: 10, pro: 10, fat: 2, isCustom: false }],
        catalogOverrides: { exercises: { g1: { name: 'Stale override' }, g2: { notes: 'Keep me' } }, hiddenExerciseIds: ['g1', 'g2'], foods: { '7': { name: 'Stale' } } },
        history: [
            { id: 'w1', date: '2026-09-30', exercises: [] },
            { id: '__proto__', date: '2026-10-01', exercises: [] },
        ],
        nutrition: {
            '2026-09-30': { date: '2026-09-30', kcal: 0, carbs: 0, pro: 0, fat: 0, meals: [], supplementsIntake: [] },
            '2026-10-01': { date: '2026-10-01', kcal: 0, carbs: 0, pro: 0, fat: 0, meals: [], supplementsIntake: [] },
        },
    });

    it('projects complete account shards for the requested paths only', () => {
        const full = projectDocuments(before, withGlobalCatalog);
        const paths = new Set(['nutrition_months/2026-09', 'history_months/2026-09']);
        const scoped = projectDocumentsAtPaths(before, withGlobalCatalog, paths);
        expect([...scoped.keys()].sort()).toEqual([...paths].sort());
        expect(scoped.get('nutrition_months/2026-09')).toEqual(full.get('nutrition_months/2026-09'));
        expect(scoped.get('history_months/2026-09')).toEqual(full.get('history_months/2026-09'));
        expect(scoped.has('')).toBe(false);
        const withRoot = projectDocumentsAtPaths(before, withGlobalCatalog, new Set(['']));
        expect(withRoot.get('')).toEqual(full.get(''));
        expect([...withRoot.keys()]).toEqual(['']);
        expect(projectDocumentsAtPaths(before, withGlobalCatalog, new Set(['history_months/2026-08']))
            .get('history_months/2026-08')).toEqual({});
        expect(() => projectDocumentsAtPaths(before, withGlobalCatalog, new Set(['history_months/2026-13'])))
            .toThrow('Scope mensile non valido');
        const damaged = base({
            nutrition: {
                '2026-09-30': { date: '2026-09-30', kcal: 0, carbs: 0, pro: 0, fat: 0, meals: [], supplementsIntake: [] },
                '2026-02-30': { date: '2026-02-30', kcal: 0, carbs: 0, pro: 0, fat: 0, meals: [], supplementsIntake: [] },
            },
        });
        expect(() => projectDocuments(damaged, catalog)).toThrow('Data nutrizione non valida');
        expect(() => projectDocumentsAtPaths(damaged, catalog, new Set(['nutrition_months/2026-09'])))
            .toThrow('Data nutrizione non valida');
        const afterMove = applyDomainOperations(before, {
            type: 'history.upsert', workout: { id: 'w1', date: '2026-10-02', exercises: [] },
        });
        expect([...documentPathsTouchedByChange(before, afterMove)].sort())
            .toEqual(['history_months/2026-09', 'history_months/2026-10']);
        const afterSteps = applyDomainOperations(before, { type: 'activity-steps.set', date: '2026-09-30', steps: 12 });
        expect([...documentPathsTouchedByChange(before, afterSteps)]).toEqual(['nutrition_months/2026-09']);
        const afterProfile = applyDomainOperations(before, { type: 'profile.patch', patch: { height: '171' } });
        expect([...documentPathsTouchedByChange(before, afterProfile)]).toEqual(['']);
    });

    it('never files a workout or a day under a month it does not belong to', () => {
        const day = (date: string) => ({ date, kcal: 0, carbs: 0, pro: 0, fat: 0, meals: [], supplementsIntake: [] });
        for (const [key, value] of [['2026-02-30', '2026-02-30'], ['2026-09-30', '2026-10-01'], ['settembre', 'settembre']]) {
            const damaged = base({ nutrition: { [key]: day(value) } });
            expect(() => projectDocuments(damaged, catalog)).toThrow('Data nutrizione non valida');
        }
    });

    it('preserves month transfer tombstones and does not emit unrelated paths', () => {
        const operation: DomainOperation = {
            type: 'history.upsert',
            workout: { id: 'w1', date: '2026-10-02', exercises: [] },
        };
        const after = applyDomainOperations(before, operation);
        const operations = businessChanges(projectDocuments(before, withGlobalCatalog), projectDocuments(after, withGlobalCatalog));
        expect(operations.some(op => op.docPath === 'history_months/2026-09' && op.isDelete && op.path[0] === 'w1')).toBe(true);
        expect(operations.some(op => op.docPath === 'history_months/2026-10' && !op.isDelete && op.path[0] === 'w1')).toBe(true);
        expect(operations.every(op => op.path[0] === 'w1')).toBe(true);
    });

    it('fails closed for unknown runtime operation types in the reducer', () => {
        const unknown = { type: 'future.operation' } as unknown as DomainOperation;
        expect(() => applyDomainOperations(before, unknown)).toThrow(/non supportata/);
    });
});
