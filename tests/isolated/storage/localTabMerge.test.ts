import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { UserDataSchema } from '../../../src/lib/schema';
import type { UserData } from '../../../src/types';
import { commitDomainOperations, commitLocal, initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { installLocalRepositoryFixture, prepareGuestVault } from './localRepositoryFixture';

const parse = (value: unknown) => UserDataSchema.parse(value) as unknown as UserData;
const date = '2026-10-09';
const session = (id: string, moodRating = 1) => ({ id, date, moodRating, exercises: [] });

/** One tab saves `other`, then a second tab, still on `base`, saves `mine`. */
async function twoTabs(base: UserData, other: UserData, mine: UserData) {
    await prepareGuestVault();
    await initializeLocal('guest', base);
    await commitLocal('guest', other, base);
    await commitLocal('guest', mine, base);
    return (await readLocal('guest'))!;
}

describe('two tabs of the guest archive', () => {
    installLocalRepositoryFixture();

    it('joins different fields of the same day and recomputes its totals', async () => {
        const meal = (id: string, kcal: number) => ({ id, name: id, meal: 'pranzo', quantity: 100, kcal, carbs: 1, pro: 2, fat: 3 });
        const day = (fields: object) => parse({ nutrition: { [date]: { date, ...fields } } });
        const saved = await twoTabs(day({ weight: 80 }), day({ weight: 80, steps: 9000, meals: [meal('a', 100)] }), day({ weight: 81, meals: [meal('b', 50)] }));
        const joined = saved.data.nutrition![date];
        expect(joined).toMatchObject({ weight: 81, steps: 9000, kcal: 150, carbs: 2, pro: 4, fat: 6 });
        expect(joined.meals?.map(item => item.id).sort()).toEqual(['a', 'b']);
    });

    it('moves a workout to another month and keeps what the other tab added', async () => {
        const saved = await twoTabs(
            parse({ history: [{ id: 'w1', date: '2026-09-30', exercises: [] }] }),
            parse({ history: [{ id: 'w1', date: '2026-09-30', exercises: [] }, { id: 'w2', date: '2026-09-29', exercises: [] }] }),
            parse({ history: [{ id: 'w1', date: '2026-10-01', exercises: [] }] }),
        );
        expect(new Map(saved.data.history?.map(item => [item.id, item.date]))).toEqual(new Map([['w1', '2026-10-01'], ['w2', '2026-09-29']]));
    });

    it('keeps the consent accepted by either tab', async () => {
        const consent = { privacyVersion: '2.5.0', termsVersion: '2.5.0', acceptedAt: '2026-10-09T10:00:00.000Z', isOver18: true, healthDataConsent: true };
        const accepted = parse({ legalConsent: consent, profile: { height: '170' } });
        expect(accepted.legalConsent).toBeTruthy();
        const base = parse({ profile: { height: '170' } });
        const mine = await twoTabs(base, parse({ profile: { height: '171' } }), accepted);
        expect(mine.data).toMatchObject({ legalConsent: accepted.legalConsent, profile: { height: '171' } });
    });

    it('keeps the consent saved by the other tab', async () => {
        const consent = { privacyVersion: '2.5.0', termsVersion: '2.5.0', acceptedAt: '2026-10-09T10:00:00.000Z', isOver18: true, healthDataConsent: true };
        const accepted = parse({ legalConsent: consent });
        const other = await twoTabs(parse({}), accepted, parse({ profile: { height: '171' } }));
        expect(other.data).toMatchObject({ legalConsent: accepted.legalConsent, profile: { height: '171' } });
    });

    it.each([
        ['an edit', session('live-1', 4)], ['a clear', null],
    ])('never lets %s of a replaced session reach the new one', async (_name, mine) => {
        const saved = await twoTabs(parse({ activeWorkout: session('live-1') }),
            parse({ activeWorkout: session('live-2', 2) }), parse({ activeWorkout: mine, profile: { height: '171' } }));
        expect(saved.data.activeWorkout).toMatchObject({ id: 'live-2', moodRating: 2 });
        expect(saved.data.profile?.height).toBe('171');
    });

    it('applies the edit and the clear of the session still open', async () => {
        const base = parse({ activeWorkout: session('live-1') });
        const edited = parse({ activeWorkout: session('live-1', 4) });
        const saved = await twoTabs(base, parse({ activeWorkout: session('live-1'), profile: { height: '171' } }), edited);
        expect(saved.data.activeWorkout).toMatchObject({ id: 'live-1', moodRating: 4 });
        await commitLocal('guest', parse({ activeWorkout: null }), edited);
        expect((await readLocal('guest'))?.data).toMatchObject({ activeWorkout: null, profile: { height: '171' } });
    });

    it('does not reopen a workout completed by the other tab', async () => {
        await prepareGuestVault();
        const base = parse({ activeWorkout: session('live-1') });
        await initializeLocal('guest', base);
        await commitDomainOperations('guest', { type: 'workout.complete', workout: session('live-1'), expectedActiveWorkoutId: 'live-1', activePains: [] }, base);
        await commitLocal('guest', parse({ activeWorkout: session('live-1', 4), profile: { height: '171' } }), base);
        const saved = await readLocal('guest');
        expect(saved?.data).toMatchObject({ activeWorkout: null, profile: { height: '171' } });
        expect(saved?.data.history?.map(item => item.id)).toEqual(['live-1']);
    });
});
