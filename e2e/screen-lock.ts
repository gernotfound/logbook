import { expect, type BrowserContext, type Page } from '@playwright/test';

/** Count the screen locks a page holds: headless browsers do not grant real ones. */
export async function observeScreenLock(target: BrowserContext | Page): Promise<void> {
    await target.addInitScript(() => {
        const locks = { held: 0 };
        Object.assign(window, { screenLocks: locks });
        Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => {
            locks.held += 1;
            return Object.assign(new EventTarget(), { release: async () => { locks.held -= 1; } });
        } } });
    });
}

export const expectScreenLocks = (page: Page, held: number) =>
    expect.poll(() => page.evaluate(() => (window as unknown as { screenLocks: { held: number } }).screenLocks.held)).toBe(held);
