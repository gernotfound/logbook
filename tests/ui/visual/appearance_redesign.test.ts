import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

const key = 'logbook:appearance:v1';
const bootstrap = readFileSync(resolve('public/appearance.js'), 'utf8');
let stop: (() => void) | undefined;
let dark = false;
let listeners: Set<() => void>;
let originalHeadHTML: string;
let originalTheme: string | null;
let originalPreference: string | null;
let originalColorScheme: string;

beforeEach(() => {
  originalHeadHTML = document.head.innerHTML;
  originalTheme = document.documentElement.getAttribute('data-theme');
  originalPreference = document.documentElement.getAttribute('data-theme-preference');
  originalColorScheme = document.documentElement.style.colorScheme;
  vi.resetModules();
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
    removeItem: vi.fn((key: string) => { values.delete(key); }),
    clear: vi.fn(() => values.clear()),
  });
  dark = false;
  listeners = new Set();
  vi.stubGlobal('matchMedia', vi.fn(() => ({
    get matches() { return dark; },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  })));
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-theme-preference');
  document.head.innerHTML = '<meta name="theme-color" content="#000000">';
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.innerHTML = originalHeadHTML;
  const root = document.documentElement;
  if (originalTheme === null) root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', originalTheme);
  if (originalPreference === null) root.removeAttribute('data-theme-preference');
  else root.setAttribute('data-theme-preference', originalPreference);
  root.style.colorScheme = originalColorScheme;
});

function runBootstrap() {
  runInNewContext(bootstrap, { window, document, localStorage });
}
function systemChangesTo(value: boolean) {
  dark = value;
  listeners.forEach(listener => listener());
}

describe('local appearance preference', () => {
  it('applies the saved preference before React and keeps it on initialization', async () => {
    dark = true;
    localStorage.setItem(key, 'light');
    runBootstrap();
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#f3f4f6');
    const { initializeAppearance, useAppearanceStore } = await import('../../../src/store/useAppearanceStore');
    stop = initializeAppearance();
    expect(useAppearanceStore.getState()).toMatchObject({ preference: 'light', resolvedTheme: 'light' });
    systemChangesTo(false);
    systemChangesTo(true);
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('follows system changes only in system mode and removes listeners on disposal', async () => {
    localStorage.setItem(key, 'invalid');
    runBootstrap();
    expect(document.documentElement.dataset.themePreference).toBe('system');
    const { initializeAppearance, useAppearanceStore } = await import('../../../src/store/useAppearanceStore');
    stop = initializeAppearance();
    expect(initializeAppearance()).toBe(stop);
    expect(listeners.size).toBe(1);
    systemChangesTo(true);
    expect(document.documentElement.dataset.theme).toBe('dark');
    useAppearanceStore.getState().setPreference('light');
    systemChangesTo(false);
    systemChangesTo(true);
    expect(document.documentElement.dataset.theme).toBe('light');
    useAppearanceStore.getState().setPreference('system');
    expect(document.documentElement.dataset.theme).toBe('dark');
    stop();
    expect(listeners.size).toBe(0);
    systemChangesTo(false);
    expect(document.documentElement.dataset.theme).toBe('dark');
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: 'light' }));
    expect(useAppearanceStore.getState().preference).toBe('system');
  });

  it('applies a choice while reporting that unavailable storage cannot persist it', async () => {
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    dark = true;
    expect(runBootstrap).not.toThrow();
    expect(document.documentElement.dataset.theme).toBe('dark');
    const { initializeAppearance, useAppearanceStore } = await import('../../../src/store/useAppearanceStore');
    stop = initializeAppearance();
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(useAppearanceStore.getState().setPreference('light')).toBe(false);
    expect(useAppearanceStore.getState()).toMatchObject({ preference: 'light', resolvedTheme: 'light' });
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('syncs the device preference across tabs without touching other storage keys', async () => {
    const { initializeAppearance, useAppearanceStore } = await import('../../../src/store/useAppearanceStore');
    stop = initializeAppearance();
    const write = vi.spyOn(localStorage, 'setItem');
    write.mockClear();
    expect(useAppearanceStore.getState().setPreference('dark')).toBe(true);
    expect(write.mock.calls).toEqual([[key, 'dark']]);
    const foreignEvent = new StorageEvent('storage', { key, newValue: 'light' });
    Object.defineProperty(foreignEvent, 'storageArea', { value: sessionStorage });
    window.dispatchEvent(foreignEvent);
    expect(useAppearanceStore.getState().preference).toBe('dark');
    window.dispatchEvent(new StorageEvent('storage', { key: 'logbook:other', newValue: 'light' }));
    expect(useAppearanceStore.getState().preference).toBe('dark');
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: 'light' }));
    expect(useAppearanceStore.getState()).toMatchObject({ preference: 'light', resolvedTheme: 'light' });
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: null }));
    expect(useAppearanceStore.getState().preference).toBe('system');
    useAppearanceStore.getState().setPreference('dark');
    window.dispatchEvent(new StorageEvent('storage', { key: null, newValue: null }));
    expect(useAppearanceStore.getState().preference).toBe('system');
  });

  it('starts safely when the system-theme API is absent', async () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(runBootstrap).not.toThrow();
    const { initializeAppearance, useAppearanceStore } = await import('../../../src/store/useAppearanceStore');
    stop = initializeAppearance();
    expect(useAppearanceStore.getState()).toMatchObject({ preference: 'system', resolvedTheme: 'light' });
  });
});

/**
 * Both stylesheets participate in the first paint: CSS bootstrap is loaded
 * before the React bundle, while runtime tokens win once it mounts.
 * A mismatch causes an observable layout/color jump during hydration.
 */
function extractThemeTokens(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  const rules = [...css.matchAll(new RegExp('(?:^|\\n)\\s*' + escaped + '\\s*\\{([^}]*)\\}', 'g'))];
  if (rules.length !== 1) {
    throw new Error('Expected exactly one theme selector ' + selector + '; found ' + rules.length);
  }
  const block = rules[0][1];
  const entries = Array.from(block.matchAll(/(--[\w-]+|color-scheme)\s*:\s*([^;]+);/g), match => [match[1], match[2].trim()] as const);
  if (new Set(entries.map(([name]) => name)).size !== entries.length) {
    throw new Error(`Duplicate theme declaration in ${selector}`);
  }
  return Object.fromEntries(entries);
}

describe('prepaint and runtime theme-token contract', () => {
  const bootstrapCss = readFileSync(resolve('public/appearance.css'), 'utf8');
  const runtimeCss = readFileSync(resolve('src/styles/tokens.css'), 'utf8');

  it('derives the complete prepaint stylesheet from the runtime tokens and splash source', () => {
    const splashCss = readFileSync(resolve('src/styles/appearance-splash.css'), 'utf8');
    expect(bootstrapCss).toBe(
      '/* Generated from src/styles/tokens.css and appearance-splash.css. */\n'
      + runtimeCss.trimEnd() + '\n\n' + splashCss,
    );
  });

  it.each([
    ['dark', ':root'],
    ['light', ':root[data-theme="light"]'],
    ['system-light', ':root:not([data-theme])'],
  ])('keeps %s tokens identical across boot and React runtime', (_theme, selector) => {
    const bootstrapTokens = extractThemeTokens(bootstrapCss, selector);
    const runtimeTokens = extractThemeTokens(runtimeCss, selector);
    expect(Object.keys(bootstrapTokens).length).toBeGreaterThan(10);
    expect(bootstrapTokens).toEqual(runtimeTokens);
  });

  it('rejects a duplicated theme rule that could override the first matching token block', () => {
    expect(() => extractThemeTokens(':root { --test: 1; }\n:root { --test: 2; }', ':root'))
      .toThrow('Expected exactly one theme selector');
  });

  it('uses the same navigation clearance before and after React loads', () => {
    expect(extractThemeTokens(bootstrapCss, ':root')['--nav-height']).toBe('3.25rem');
    expect(extractThemeTokens(runtimeCss, ':root')['--nav-height']).toBe('3.25rem');
  });
});

describe('chart color roles', () => {
  it('keeps chart colors independent from the primary action in both directions', async () => {
    const root = document.documentElement;
    const original = root.style.cssText;
    try {
      root.style.setProperty('--primary-color', '#123456');
      root.style.setProperty('--chart-series', '#abcdef');
      root.style.setProperty('--chart-mixed-bar', '#445566');
      root.style.setProperty('--chart-mixed-line', '#778899');
      const { getChartColors } = await import('../../../src/store/useAppearanceStore');
      const before = getChartColors();
      root.style.setProperty('--primary-color', '#654321');
      expect(getChartColors()).toEqual(before);
      root.style.setProperty('--chart-series', '#fedcba');
      expect(getChartColors().primary).toBe('#fedcba');
      expect(getComputedStyle(root).getPropertyValue('--primary-color').trim()).toBe('#654321');
      expect(getChartColors()).toMatchObject({ mixedBar: '#445566', mixedLine: '#778899' });
    } finally {
      root.style.cssText = original;
    }
  });
});
