import { describe, expect, it } from 'vitest';
import { getSeedCatalog } from '../../src/lib/catalog/catalogService';
import { projectDocuments, rootDocument } from '../../src/lib/sync/documentProjection';
import { isPlainObject, sanitizeDocumentValues, setOwnDataProperty } from '../../src/lib/utils/object';
import type { UserData } from '../../src/types';

class Custom { constructor(public value: unknown = undefined) {} }

describe('plain objects', () => {
    it.each<[string, unknown, boolean]>([
        ['{}', {}, true], ['a dictionary without prototype', Object.create(null), true],
        ['null', null, false], ['undefined', undefined, false], ['a string', 'x', false], ['a function', () => {}, false],
        ['an array', [], false], ['a Date', new Date(), false], ['a Map', new Map(), false], ['a class instance', new Custom(), false],
    ])('%s', (_name, value, expected) => {
        expect(isPlainObject(value)).toBe(expected);
    });

    it('stores inherited names as plain data', () => {
        const target: Record<string, unknown> = {};
        setOwnDataProperty(target, '__proto__', { polluted: true });
        expect(Object.keys(target)).toEqual(['__proto__']);
        expect(target.polluted).toBeUndefined();
    });
});

describe('values ready to be saved', () => {
    it.each([null, undefined, 0, -0, NaN, '', false, 10n])('returns %s as it is', value => {
        expect(sanitizeDocumentValues(value)).toBe(value);
    });

    it('drops undefined fields at any depth and keeps every other falsy value', () => {
        const input = { a: undefined, b: null, c: 0, d: '', e: false, f: { g: undefined, h: [{ i: undefined, j: 1 }] }, k: {} };
        const before = structuredClone(input);
        const result = sanitizeDocumentValues(input);
        expect(result).toStrictEqual({ b: null, c: 0, d: '', e: false, f: { h: [{ j: 1 }] }, k: {} });
        expect(input).toStrictEqual(before);
    });

    it('keeps array positions: missing items become null', () => {
        const list: unknown[] = [1];
        list[2] = undefined;
        list.push([undefined, 2], null);
        expect(1 in list).toBe(false);
        expect(sanitizeDocumentValues(list)).toStrictEqual([1, null, null, [null, 2], null]);
    });

    it('leaves dates, bytes, maps and class instances untouched', () => {
        const values = [new Date(0), new Uint8Array([1]), new Map([[1, undefined]]), new Set([1]), /x/, new Custom()];
        const result = sanitizeDocumentValues({ values });
        result.values.forEach((value, index) => expect(value).toBe(values[index]));
    });

    it('reads computed fields and ignores symbols and hidden fields', () => {
        const input = Object.defineProperties({ get full() { return 'a'; }, get empty() { return undefined; }, [Symbol('s')]: 1 },
            { hidden: { value: 1, enumerable: false } });
        expect(sanitizeDocumentValues(input)).toStrictEqual({ full: 'a' });
    });

    it('keeps dictionaries and "__proto__" keys as data', () => {
        const dictionary = Object.assign(Object.create(null) as Record<string, unknown>, { a: 1, b: undefined });
        expect(sanitizeDocumentValues(dictionary)).toEqual({ a: 1 });
        const result = sanitizeDocumentValues(JSON.parse('{"__proto__":{"keep":1}}') as Record<string, unknown>);
        expect(Object.getOwnPropertyDescriptor(result, '__proto__')?.value).toEqual({ keep: 1 });
        expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
    });

    it('cleans a shared object once and reuses the copy', () => {
        const shared = { id: 'same', omit: undefined };
        const result = sanitizeDocumentValues({ first: shared, second: [shared] });
        expect(result.first).toBe(result.second[0]);
        expect(result.first).toStrictEqual({ id: 'same' });
        expect(Object.hasOwn(shared, 'omit')).toBe(true);
    });

    it('refuses circular data instead of saving part of it', () => {
        const object: Record<string, unknown> = { b: {} };
        (object.b as Record<string, unknown>).c = [object];
        const array: unknown[] = [];
        array.push({ array });
        expect(() => sanitizeDocumentValues(object)).toThrow('Riferimento circolare');
        expect(() => sanitizeDocumentValues(array)).toThrow('Riferimento circolare');
        expect(() => rootDocument({ profile: object } as unknown as UserData)).toThrow('Riferimento circolare');
    });

    it('accepts data nested 100 levels deep', () => {
        const build = (extra: object) => {
            let value: Record<string, unknown> = { end: 1, ...extra };
            for (let level = 0; level < 100; level++) value = { level, value, ...extra };
            return value;
        };
        expect(sanitizeDocumentValues(build({ omit: undefined }))).toStrictEqual(build({}));
    });

    it('never puts undefined in the account documents', () => {
        const documents = projectDocuments({
            profile: { height: '175', birthDate: undefined },
            routines: [{ id: 'r', name: 'Scheda', exercises: [], notes: undefined }],
            history: [{ id: 'w', date: '2026-10-18', exercises: [], notes: undefined }],
            nutrition: { '2026-10-18': { date: '2026-10-18', kcal: 2100, carbs: 210, pro: 150, fat: 70, weight: undefined } },
        } as unknown as UserData, getSeedCatalog());
        expect([...documents.keys()].sort()).toEqual(['', 'history_months/2026-10', 'nutrition_months/2026-10']);
        for (const document of documents.values()) expect(JSON.parse(JSON.stringify(document))).toStrictEqual(document);
        expect(documents.get('history_months/2026-10')).toMatchObject({ w: { id: 'w' } });
    });
});
