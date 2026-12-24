import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppNavigation } from '../../../src/hooks/useAppNavigation';

const scrollTo = vi.fn();
const scrolledTo = (top: number) => { Object.defineProperty(window, 'scrollY', { value: top, configurable: true }); };
beforeEach(() => {
    localStorage.clear();
    scrollTo.mockReset();
    vi.stubGlobal('scrollTo', scrollTo);
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { run(0); return 0; });
    scrolledTo(0);
});
afterEach(() => { vi.unstubAllGlobals(); });
const open = () => renderHook(() => useAppNavigation('user:navigation', null)).result;

describe('app navigation', () => {
    it('returns to the scroll position left in each tab, and starts new tabs from the top', () => {
        const nav = open();
        scrolledTo(420);
        act(() => nav.current.handleTabChange('training'));
        expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'instant' });
        scrolledTo(90);
        act(() => nav.current.handleTabChange('home'));
        expect(scrollTo).toHaveBeenLastCalledWith({ top: 420, behavior: 'instant' });
        act(() => nav.current.handleTabChange('training'));
        expect(scrollTo).toHaveBeenLastCalledWith({ top: 90, behavior: 'instant' });
    });

    it('keeps the Home position while settings are open', () => {
        const nav = open();
        scrolledTo(300);
        act(() => nav.current.handleHomeNavigate('settings'));
        expect(nav.current.settingsOpen).toBe(true);
        scrolledTo(50);
        act(() => nav.current.handleCloseSettings());
        expect(nav.current.settingsOpen).toBe(false);
        expect(scrollTo).toHaveBeenLastCalledWith({ top: 300, behavior: 'instant' });

        scrolledTo(300);
        act(() => nav.current.handleOpenSettings());
        scrolledTo(50);
        act(() => nav.current.handleTabChange('data'));
        expect(nav.current.settingsOpen).toBe(false);
        act(() => nav.current.handleTabChange('home'));
        expect(scrollTo).toHaveBeenLastCalledWith({ top: 300, behavior: 'instant' });
    });

    it('returns to the first section when the open tab is pressed again', () => {
        const nav = open();
        for (const [tab, sub, change] of [
            ['training', 'trainingSubTab', () => nav.current.setTrainingSubTab('history')],
            ['nutrition', 'nutritionSubTab', () => nav.current.setNutritionSubTab('archive')],
            ['data', 'dataSubTab', () => nav.current.setDataSubTab('sleep')],
        ] as const) {
            act(() => nav.current.handleTabChange(tab));
            const first = nav.current[sub];
            act(change);
            expect(nav.current[sub]).not.toBe(first);
            act(() => nav.current.handleTabChange(tab));
            expect(nav.current[sub]).toBe(first);
            expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'smooth' });
        }
    });

    it('opens the section promised by each Home shortcut', () => {
        const nav = open();
        act(() => nav.current.handleHomeNavigate('training-history'));
        expect([nav.current.activeTab, nav.current.trainingSubTab]).toEqual(['training', 'history']);
        act(() => nav.current.handleTabChange('home'));
        act(() => nav.current.handleHomeNavigate('training'));
        expect([nav.current.activeTab, nav.current.trainingSubTab]).toEqual(['training', 'session']);
        act(() => nav.current.setNutritionSubTab('history'));
        act(() => nav.current.handleHomeNavigate('nutrition'));
        expect([nav.current.activeTab, nav.current.nutritionSubTab]).toEqual(['nutrition', 'meals']);
    });

    it('follows navigation requests from the rest of the app and ignores unknown ones', () => {
        const nav = open();
        const request = (detail: unknown) => act(() => { window.dispatchEvent(new CustomEvent('app:navigate', { detail })); });
        request('data');
        expect(nav.current.activeTab).toBe('data');
        request('nowhere');
        request(null);
        expect(nav.current.activeTab).toBe('data');
        request('settings');
        expect([nav.current.activeTab, nav.current.settingsOpen]).toEqual(['home', true]);
    });
});
