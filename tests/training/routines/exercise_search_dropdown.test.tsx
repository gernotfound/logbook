import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { mockLibrary } from './exerciseSearchTestFixture';
import { ExerciseSearchDropdown } from '../../../src/components/Training/ExerciseSearchDropdown';
import type { ExerciseLibraryItem } from '../../../src/types';

const item = (id: string, name: string): ExerciseLibraryItem => ({ id, name, muscles: [], setsCount: 3, sets: [] });

describe('exercise search', () => {
    function show(props: Partial<Parameters<typeof ExerciseSearchDropdown>[0]> = {}) {
        const onSelect = vi.fn();
        render(<><p>Fuori</p><ExerciseSearchDropdown library={mockLibrary} onSelectExercise={onSelect} {...props} /></>);
        const input = screen.getByRole<HTMLInputElement>('combobox', { name: 'Cerca esercizio' });
        return { onSelect, input, search: (value: string) => fireEvent.change(input, { target: { value } }) };
    }
    const options = () => screen.queryAllByRole('option').map(option => option.textContent);

    it('opens the whole library on focus, with the kind of each exercise', () => {
        const { input } = show();
        expect(screen.queryByRole('listbox')).toBeNull();
        fireEvent.focus(input);
        expect(options()).toHaveLength(mockLibrary.length);
        for (const label of ['Cardio', 'Tempo', 'Petto', 'Dorso']) {
            expect(options().some(option => option?.includes(label))).toBe(true);
        }
    });

    it('filters while typing, says when nothing matches, and hides excluded exercises', () => {
        const { search } = show({ excludeIds: ['ex_bench'] });
        search('squat');
        expect(options()).toEqual([expect.stringContaining('Squat con Bilanciere')]);
        search('panca piana bilanciere');
        expect(options().some(option => option?.includes('Panca Piana Bilanciere'))).toBe(false);
        search('zzzzzz');
        expect(screen.getByText(/Nessun esercizio trovato/)).toBeDefined();
    });

    it('chooses one exercise, then starts again from an empty search', () => {
        const { search, input, onSelect } = show();
        search('trazioni');
        fireEvent.click(screen.getAllByRole('option')[0]!);
        expect(onSelect).toHaveBeenCalledExactlyOnceWith('ex_pullup');
        expect(input.value).toBe('');
        expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('clears the text and keeps the focus in the search', () => {
        const { search, input, onSelect } = show();
        search('panca');
        fireEvent.click(screen.getByRole('button', { name: 'Cancella ricerca' }));
        expect(input.value).toBe('');
        expect(document.activeElement).toBe(input);
        expect(onSelect).not.toHaveBeenCalled();
    });

    it('chooses with the keyboard, in the order shown', () => {
        const { input, onSelect } = show();
        fireEvent.focus(input);
        for (const key of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowDown', 'Enter']) fireEvent.keyDown(input, { key });
        expect(onSelect).toHaveBeenCalledExactlyOnceWith('ex_incline');
        expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('closes with Escape, which also leaves the field, or by pressing outside', () => {
        const { input } = show();
        act(() => { input.focus(); });
        expect(screen.getByRole('listbox')).toBeDefined();
        fireEvent.keyDown(input, { key: 'Escape' });
        expect(screen.queryByRole('listbox')).toBeNull();
        expect(document.activeElement).not.toBe(input);
        fireEvent.focus(input);
        fireEvent.mouseDown(screen.getByText('Fuori'));
        expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('renders a bounded list and reveals the remaining results only on scroll', () => {
        const largeLibrary: ExerciseLibraryItem[] = Array.from({ length: 95 }, (_, index) => ({
            id: `large-${index + 1}`,
            name: index === 94 ? 'Speciale corpo libero' : `Esercizio ${String(index + 1).padStart(3, '0')}`,
            muscles: [],
            setsCount: 3,
            sets: [],
        }));
        const { container } = render(<ExerciseSearchDropdown library={largeLibrary} onSelectExercise={vi.fn()} />);
        const input = container.querySelector('input') as HTMLInputElement;
        expect(container.querySelector('[role="listbox"]')).toBeNull();

        fireEvent.focus(input);
        const listbox = container.querySelector('[role="listbox"]') as HTMLElement;
        expect(listbox.querySelectorAll('[role="option"]')).toHaveLength(40);
        expect(listbox.querySelector('[role="option"]')?.getAttribute('aria-setsize')).toBe('95');

        Object.defineProperties(listbox, {
            scrollTop: { configurable: true, value: 200 },
            clientHeight: { configurable: true, value: 200 },
            scrollHeight: { configurable: true, value: 350 },
        });
        fireEvent.scroll(listbox);
        expect(listbox.querySelectorAll('[role="option"]')).toHaveLength(80);
        fireEvent.scroll(listbox);
        expect(listbox.querySelectorAll('[role="option"]')).toHaveLength(95);

        fireEvent.change(input, { target: { value: 'speciale' } });
        expect(listbox.querySelectorAll('[role="option"]')).toHaveLength(1);
        expect(listbox.textContent).toContain('Speciale corpo libero');
        fireEvent.change(input, { target: { value: '' } });
        expect(listbox.querySelectorAll('[role="option"]')).toHaveLength(40);
    });

    it('keyboard wrap expands the list before referring to the last option', () => {
        const largeLibrary: ExerciseLibraryItem[] = Array.from({ length: 95 }, (_, index) => ({
            id: `key-${index + 1}`,
            name: `Esercizio ${String(index + 1).padStart(3, '0')}`,
            muscles: [],
            setsCount: 3,
            sets: [],
        }));
        const onSelect = vi.fn();
        const { container } = render(<ExerciseSearchDropdown library={largeLibrary} onSelectExercise={onSelect} />);
        const input = container.querySelector('input') as HTMLInputElement;
        fireEvent.focus(input);
        expect(container.querySelectorAll('[role="option"]')).toHaveLength(40);

        fireEvent.keyDown(input, { key: 'ArrowUp' });
        const activeId = input.getAttribute('aria-activedescendant');
        expect(activeId).toBeTruthy();
        expect(document.getElementById(activeId!)?.getAttribute('role')).toBe('option');
        expect(container.querySelectorAll('[role="option"]')).toHaveLength(95);
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(onSelect).toHaveBeenCalledExactlyOnceWith('key-95');
    });

    it('clears stale keyboard selection if the catalog changes while open', () => {
        const onSelect = vi.fn();
        const firstLibrary: ExerciseLibraryItem[] = [
            item('original-a', 'Alzate laterali'),
            item('original-b', 'Panca piana'),
            item('original-c', 'Squat'),
        ];
        const updatedLibrary: ExerciseLibraryItem[] = [
            item('replacement-a', 'Affondi'),
            item('replacement-b', 'Curl'),
            item('replacement-c', 'Plank'),
        ];
        const { rerender } = render(
            <ExerciseSearchDropdown library={firstLibrary} onSelectExercise={onSelect} />
        );
        const input = screen.getByRole('combobox', { name: 'Cerca esercizio' });
        fireEvent.focus(input);
        fireEvent.keyDown(input, { key: 'ArrowDown' });
        expect(input.getAttribute('aria-activedescendant')).toBeTruthy();

        rerender(<ExerciseSearchDropdown library={updatedLibrary} onSelectExercise={onSelect} />);
        expect(input.getAttribute('aria-activedescendant')).toBeNull();
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(onSelect).not.toHaveBeenCalled();

        fireEvent.keyDown(input, { key: 'ArrowDown' });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(onSelect).toHaveBeenCalledExactlyOnceWith('replacement-a');
    });

    it('clears stale keyboard selection when exclusions change without replacing the library', () => {
        const onSelect = vi.fn();
        const { rerender } = render(
            <ExerciseSearchDropdown library={mockLibrary} onSelectExercise={onSelect} />
        );
        const input = screen.getByRole('combobox', { name: 'Cerca esercizio' });
        fireEvent.focus(input);
        fireEvent.keyDown(input, { key: 'ArrowDown' });
        expect(input.getAttribute('aria-activedescendant')).toBeTruthy();

        rerender(<ExerciseSearchDropdown
            library={mockLibrary}
            excludeIds={['ex_treadmill']}
            onSelectExercise={onSelect}
        />);
        expect(input.getAttribute('aria-activedescendant')).toBeNull();
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(onSelect).not.toHaveBeenCalled();
    });
    it('retains a highlighted exercise identity when catalog results reorder', () => {
        const original: ExerciseLibraryItem[] = [
            item('item-a', 'Alzate'),
            item('item-b', 'Panca'),
            item('item-c', 'Squat'),
        ];
        const reordered: ExerciseLibraryItem[] = [
            item('item-a', 'Zercher squat'),
            item('item-b', 'Affondi'),
            item('item-c', 'Plank'),
        ];
        const onSelect = vi.fn();
        const { rerender } = render(<ExerciseSearchDropdown library={original} onSelectExercise={onSelect} />);
        const input = screen.getByRole('combobox', { name: 'Cerca esercizio' });
        fireEvent.focus(input);
        fireEvent.keyDown(input, { key: 'ArrowDown' });
        fireEvent.keyDown(input, { key: 'ArrowDown' });
        const firstId = input.getAttribute('aria-activedescendant');
        expect(firstId).toBeTruthy();
        expect(document.getElementById(firstId!)?.textContent).toContain('Panca');

        rerender(<ExerciseSearchDropdown library={reordered} onSelectExercise={onSelect} />);
        const newId = input.getAttribute('aria-activedescendant');
        expect(newId).not.toBe(firstId);
        expect(document.getElementById(newId!)?.textContent).toContain('Affondi');
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(onSelect).toHaveBeenCalledExactlyOnceWith('item-b');
    });

    it('only the keyboard scrolls the list, to the highlighted exercise', () => {
        const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
        const scrolled = vi.fn();
        Element.prototype.scrollIntoView = function (options) { scrolled((this as Element).id, options); };
        try {
            render(<ExerciseSearchDropdown library={mockLibrary} onSelectExercise={vi.fn()} />);
            const input = screen.getByRole('combobox');
            fireEvent.focus(input);
            expect(scrolled).not.toHaveBeenCalled();
            fireEvent.keyDown(input, { key: 'ArrowDown' });
            expect(scrolled).toHaveBeenLastCalledWith(input.getAttribute('aria-activedescendant'), { block: 'nearest', behavior: 'smooth' });
        } finally {
            if (original) Object.defineProperty(Element.prototype, 'scrollIntoView', original);
            else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
        }
    });

    it('two searches on the same page control their own list', () => {
        render(<>
            <ExerciseSearchDropdown library={mockLibrary} onSelectExercise={vi.fn()} placeholder="Cerca uno" />
            <ExerciseSearchDropdown library={mockLibrary} onSelectExercise={vi.fn()} placeholder="Cerca due" />
        </>);
        const lists = ['Cerca uno', 'Cerca due'].map(name => {
            const input = screen.getByPlaceholderText(name);
            fireEvent.focus(input);
            return document.getElementById(input.getAttribute('aria-controls')!);
        });
        expect(lists.map(list => list?.getAttribute('role'))).toEqual(['listbox', 'listbox']);
        expect(lists[0]).not.toBe(lists[1]);
    });
});
