import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { useLocalStorage } from '../../../src/hooks/useLocalStorage';

type Tab = 'home' | 'training' | 'nutrition' | 'data';
const tabs = z.enum(['home', 'training', 'nutrition', 'data']);
const preferences = z.object({ size: z.number(), items: z.array(z.string()) });
const fallback = { size: 1, items: [] as string[] };

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
    localStorage.clear();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    error = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('device preferences', () => {
    it('starts from the default, then stores and reads back each change', () => {
        const first = renderHook(() => useLocalStorage('preferences', fallback, preferences));
        expect(first.result.current[0]).toEqual(fallback);
        expect(localStorage.getItem('preferences')).toBe(JSON.stringify(fallback));
        const next = { size: 2, items: ['a'] };
        act(() => first.result.current[1](next));
        expect(first.result.current[0]).toBe(next);
        expect(localStorage.getItem('preferences')).toBe(JSON.stringify(next));
        expect(renderHook(() => useLocalStorage('preferences', fallback, preferences)).result.current[0]).toEqual(next);
        expect(warn).not.toHaveBeenCalled();
        expect(error).not.toHaveBeenCalled();
    });

    it('returns the value as the schema reads it', () => {
        localStorage.setItem('query', JSON.stringify('  PANCA '));
        const { result } = renderHook(() => useLocalStorage('query', '', z.string().transform(value => value.trim().toLowerCase())));
        expect(result.current[0]).toBe('panca');
    });

    it.each(['dashboard', '{ size: 1', 'undefined', '', '   ', '{"size":1', '\u0000\u0001'])(
        'replaces the unreadable text %j with the default', text => {
            localStorage.setItem('tab', text);
            const { result } = renderHook(() => useLocalStorage<Tab>('tab', 'home', tabs));
            expect(result.current[0]).toBe('home');
            expect(localStorage.getItem('tab')).toBe('"home"');
            expect(error).toHaveBeenCalledWith(expect.stringContaining('Errore di parsing'), expect.any(SyntaxError));
        });

    it.each([null, 'home', 3, [], { size: '2', items: [] }, { size: 2 }, { size: 2, items: [1] }])(
        'replaces the wrong value %j with the default', value => {
            localStorage.setItem('preferences', JSON.stringify(value));
            const { result } = renderHook(() => useLocalStorage('preferences', fallback, preferences));
            expect(result.current[0]).toEqual(fallback);
            expect(warn).toHaveBeenCalledWith(expect.stringContaining('Errore di validazione'), expect.any(z.ZodError));
            expect(error).not.toHaveBeenCalled();
        });

    it('keeps working in memory when the device has no space', () => {
        const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
        const { result } = renderHook(() => useLocalStorage<Tab>('tab', 'home', tabs));
        act(() => result.current[1]('data'));
        expect(result.current[0]).toBe('data');
        expect(error).toHaveBeenCalledWith(expect.stringContaining('Errore di salvataggio'), expect.objectContaining({ name: 'QuotaExceededError' }));
        setItem.mockRestore();
    });
});

describe('preferences of different people on the same device', () => {
    const open = (initialProps: { owner: string; override?: Tab }) => renderHook(
        ({ owner, override }: { owner: string; override?: Tab }) => useLocalStorage<Tab>(owner, 'home', tabs, override), { initialProps });

    it('reads and writes only those of the current one', () => {
        localStorage.setItem('first', '"training"');
        localStorage.setItem('second', '"nutrition"');
        const { result, rerender } = open({ owner: 'first' });
        expect(result.current[0]).toBe('training');
        rerender({ owner: 'second' });
        expect(result.current[0]).toBe('nutrition');
        act(() => result.current[1]('data'));
        expect([localStorage.getItem('first'), localStorage.getItem('second')]).toEqual(['"training"', '"data"']);
    });

    it('lets the startup screen win over the stored one, also after sign-in', () => {
        localStorage.setItem('account', '"training"');
        const { result, rerender } = open({ owner: 'nobody', override: 'home' });
        rerender({ owner: 'account', override: 'home' });
        expect(result.current[0]).toBe('home');
        expect(localStorage.getItem('account')).toBe('"home"');
    });
});
