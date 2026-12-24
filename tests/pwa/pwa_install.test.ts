import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePWAInstall } from '../../src/hooks/usePWAInstall';

// The browser offers the installation once and may refuse it.
const offer = (prompt: () => Promise<void>, userChoice: Promise<unknown> = Promise.resolve({ outcome: 'accepted' })) => {
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt, userChoice });
    act(() => { window.dispatchEvent(event); });
    return event;
};
const installed = () => act(() => { window.dispatchEvent(new Event('appinstalled')); });

describe('app installation', () => {
    beforeEach(installed);
    afterEach(() => { installed(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it('keeps the browser offer until the app is installed', () => {
        const { result } = renderHook(() => usePWAInstall());
        expect(result.current.isInstallable).toBe(false);
        expect(offer(vi.fn()).defaultPrevented).toBe(true);
        expect(result.current.isInstallable).toBe(true);
        installed();
        expect(result.current.isInstallable).toBe(false);
    });

    it('asks once on a double tap, using the latest offer', async () => {
        const [older, latest] = [vi.fn(), vi.fn(async () => {})];
        const { result } = renderHook(() => usePWAInstall());
        offer(older);
        offer(latest);
        await act(async () => { await Promise.all([result.current.promptInstall(), result.current.promptInstall()]); });
        expect(latest).toHaveBeenCalledOnce();
        expect(older).not.toHaveBeenCalled();
        expect(result.current.isInstallable).toBe(false);
    });

    it('withdraws the button when the browser refuses', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { result } = renderHook(() => usePWAInstall());
        offer(() => { throw new Error('refused'); });
        await act(async () => { await result.current.promptInstall(); });
        expect(result.current.isInstallable).toBe(false);
        expect(warn).toHaveBeenCalledOnce();
    });

    it.each([
        ['iPhone', 'iPhone', 0, false, true],
        ['an iPad that declares itself a Mac', 'MacIntel', 5, false, true],
        ['a Mac', 'MacIntel', 0, false, false],
        ['an iPhone with the app already installed', 'iPhone', 0, true, false],
    ])('shows the manual instructions only where needed: %s', (_name, platform, maxTouchPoints, standalone, shown) => {
        vi.stubGlobal('navigator', { userAgent: platform === 'iPhone' ? 'Mozilla/5.0 (iPhone)' : 'Mozilla/5.0 (Macintosh)', platform, maxTouchPoints, standalone });
        vi.stubGlobal('matchMedia', undefined);
        const { result } = renderHook(() => usePWAInstall());
        expect(result.current).toMatchObject({ isIOSInstallable: shown, isStandalone: standalone });
    });
});
