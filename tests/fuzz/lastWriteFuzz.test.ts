import { describe, expect, it } from 'vitest';
import type { DocumentData } from '../../src/lib/sync/documentProjection';
import { mergeLastWrites, stampEditTimes, type TimedDocument } from '../../src/lib/sync/lastWriteMerge';
import { runProperty, SeededRandom } from './propertyHarness';

/** A diary seen as independent data: every key is one value, or null when absent. */
type Diary = Record<string, string | number | null>;
type Edit = { key: string; value: string | number | null; at: number };

const PROFILE = ['name', 'height', 'gender'] as const;
const ROUTINES = ['r1', 'r2', 'r3', 'r4'] as const;
const DATES = ['2026-09-30', '2026-10-01', '2026-10-02'] as const;
const DAY_FIELDS = ['weight', 'waist', 'hydration'] as const;
const KEYS = [
    ...PROFILE.map(field => `profile/${field}`),
    ...ROUTINES.map(id => `routine/${id}`),
    ...DATES.flatMap(date => DAY_FIELDS.map(field => `day/${date}/${field}`)),
];

function toDocuments(diary: Diary): Map<string, DocumentData> {
    const profile: Record<string, unknown> = {};
    const routines: unknown[] = [];
    const months = new Map<string, DocumentData>();
    for (const key of KEYS) {
        const value = diary[key] ?? null;
        if (value === null) continue;
        const [kind, id, field] = key.split('/');
        if (kind === 'profile') profile[id] = value;
        else if (kind === 'routine') routines.push({ id, name: value, exercises: [] });
        else {
            const path = `nutrition_months/${id.slice(0, 7)}`;
            const month = months.get(path) ?? {};
            const day = (month[id] ?? { date: id, kcal: 0, carbs: 0, pro: 0, fat: 0, meals: [], supplementsIntake: [] }) as DocumentData;
            month[id] = { ...day, [field]: value };
            months.set(path, month);
        }
    }
    return new Map<string, DocumentData>([['', { profile, routines, activeWorkout: null }], ...months]);
}

function toDiary(documents: ReadonlyMap<string, DocumentData>): Diary {
    const diary: Diary = Object.fromEntries(KEYS.map(key => [key, null]));
    const root = documents.get('') as { profile: Diary; routines: Array<{ id: string; name: string }> };
    for (const field of PROFILE) diary[`profile/${field}`] = root.profile[field] ?? null;
    for (const routine of root.routines) diary[`routine/${routine.id}`] = routine.name;
    for (const [path, month] of documents) if (path) for (const [date, day] of Object.entries(month)) {
        for (const field of DAY_FIELDS) diary[`day/${date}/${field}`] = (day as Diary)[field] ?? null;
    }
    return diary;
}

const plain = (documents: ReadonlyMap<string, TimedDocument>) => new Map([...documents].map(([path, document]) => [path, document.business]));

/** What the server stores after one device delivers its write. */
function deliver(original: ReadonlyMap<string, TimedDocument>, proposed: Diary, current: ReadonlyMap<string, TimedDocument>, at: number) {
    const merged = mergeLastWrites({ original, proposed: toDocuments(proposed), current, writtenAt: at });
    const times = stampEditTimes(current, merged, at);
    return new Map([...merged].map(([path, business]) => [path, { business, edits: times.get(path) }]));
}

const randomValue = (rng: SeededRandom, seed: number) => rng.bool(1, 4) ? null : `v${seed}:${rng.int(100000)}`;
const randomDiary = (rng: SeededRandom, seed: number): Diary => Object.fromEntries(KEYS.map(key => [key, randomValue(rng, seed)]));
const online = (diary: Diary) => new Map([...toDocuments(diary)].map(([path, business]) => [path, { business }]));

/** Each device writes once, at a distinct moment, from the same starting data. */
function randomWrites(rng: SeededRandom, seed: number, base: Diary, keysOf: (device: number) => readonly string[], firstAt: number) {
    const moments = rng.shuffle(Array.from({ length: 4 }, (_, index) => firstAt + index));
    return Array.from({ length: 2 + rng.int(3) }, (_, device) => {
        const at = moments[device];
        const edits: Edit[] = rng.shuffle(keysOf(device)).slice(0, 1 + rng.int(4))
            .map(key => ({ key, value: `d${device}:${seed}:${rng.int(100000)}`, at }))
            .map(edit => base[edit.key] !== null && rng.bool(1, 4) ? { ...edit, value: null } : edit);
        return { at, edits, diary: { ...base, ...Object.fromEntries(edits.map(edit => [edit.key, edit.value])) } };
    });
}

/** Independent oracle: for every datum, the value written last. */
function expectedDiary(base: Diary, edits: readonly Edit[]): Diary {
    const result = { ...base };
    for (const edit of [...edits].sort((a, b) => a.at - b.at)) result[edit.key] = edit.value;
    return result;
}

describe('last write merge property fuzz', () => {
    it('applies exactly the changes of a single device', () => {
        runProperty('single-device round trip', 320, (rng, seed) => {
            const base = randomDiary(rng, seed);
            const desired = randomDiary(rng, seed ^ 0x5bd1e995);
            const start = online(base);
            expect(toDiary(mergeLastWrites({ original: start, proposed: toDocuments(desired), current: start, writtenAt: 1 }))).toEqual(desired);
        });
    });

    it('keeps every change when devices touched different data, in any delivery order', () => {
        runProperty('disjoint edits', 320, (rng, seed) => {
            const base = randomDiary(rng, seed);
            const start = online(base);
            const writes = randomWrites(rng, seed, base, device => KEYS.filter((_, index) => index % 4 === device), 10);
            let current: ReadonlyMap<string, TimedDocument> = start;
            for (const write of rng.shuffle(writes)) current = deliver(start, write.diary, current, write.at);
            expect(toDiary(plain(current))).toEqual(expectedDiary(base, writes.flatMap(write => write.edits)));
        });
    });

    it('lets the last written value win on the same data, in any delivery order and with repeated deliveries', () => {
        runProperty('contended edits', 320, (rng, seed) => {
            const base = randomDiary(rng, seed);
            const start = online(base);
            const contended = rng.shuffle(KEYS).slice(0, 5);
            const writes = randomWrites(rng, seed, base, () => contended, 10);
            let current: ReadonlyMap<string, TimedDocument> = start;
            for (const write of rng.shuffle([...writes, ...writes.filter(() => rng.bool(1, 3))])) {
                current = deliver(start, write.diary, current, write.at);
            }
            expect(toDiary(plain(current))).toEqual(expectedDiary(base, writes.flatMap(write => write.edits)));
        });
    });

    it('stays correct across rounds that start from the data joined in the previous one', () => {
        runProperty('repeated rounds', 160, (rng, seed) => {
            let expected = randomDiary(rng, seed);
            let current: ReadonlyMap<string, TimedDocument> = online(expected);
            for (let round = 1; round <= 2 + rng.int(5); round++) {
                const start = current;
                const writes = randomWrites(rng, seed + round, expected, () => KEYS, round * 100);
                for (const write of rng.shuffle(writes)) current = deliver(start, write.diary, current, write.at);
                expected = expectedDiary(expected, writes.flatMap(write => write.edits));
                expect(toDiary(plain(current))).toEqual(expected);
            }
        });
    });
});
