import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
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
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#ffffff');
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

/** public/appearance.css is the only source of tokens: it paints before React and stays loaded. */
function extractThemeTokens(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  const rules = [...css.matchAll(new RegExp('(?:^|\\n)\\s*' + escaped + '\\s*\\{([^}]*)\\}', 'g'))];
  if (rules.length !== 1) {
    throw new Error('Expected exactly one theme selector ' + selector + '; found ' + rules.length);
  }
  const entries = Array.from(rules[0][1].matchAll(/(--[\w-]+|color-scheme)\s*:\s*([^;]+);/g), match => [match[1], match[2].trim()] as const);
  if (new Set(entries.map(([name]) => name)).size !== entries.length) {
    throw new Error(`Duplicate theme declaration in ${selector}`);
  }
  return Object.fromEntries(entries);
}

function luminance(hex: string): number {
  const channels = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex);
  if (!channels) throw new Error(`Not a six-digit colour: ${hex}`);
  const [r, g, b] = channels.slice(1).map(value => {
    const channel = parseInt(value, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(first: string, second: string): number {
  const [light, dim] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (light + 0.05) / (dim + 0.05);
}

describe('single source of colours', () => {
  const css = readFileSync(resolve('public/appearance.css'), 'utf8');
  const dark = extractThemeTokens(css, ':root');
  const themes = { dark, light: { ...dark, ...extractThemeTokens(css, ':root[data-theme="light"]') } };
  const sources = readdirSync(resolve('src'), { recursive: true, encoding: 'utf8' })
    .filter(path => /\.(?:css|tsx?)$/.test(path) && !/\.test\.tsx?$/.test(path))
    .map(path => ({ path, source: readFileSync(resolve('src', path), 'utf8') }));

  it('loads the tokens before the application', () => {
    expect(readFileSync(resolve('index.html'), 'utf8')).toMatch(/rel="stylesheet" href="%BASE_URL%appearance\.css"/);
  });

  it('gives every colour of the dark theme a light value', () => {
    const colours = Object.entries(dark).filter(([, value]) => value.startsWith('#')).map(([name]) => name);
    expect(colours.length).toBeGreaterThan(20);
    const light = extractThemeTokens(css, ':root[data-theme="light"]');
    expect(colours.filter(name => !(name in light))).toEqual([]);
  });

  it('defines every token the application uses, without fallback copies in the sections', () => {
    const local = new Set(sources.flatMap(({ source }) => [...source.matchAll(/(--[\w-]+)['"]?\]?\s*:/g)].map(match => match[1])));
    const missing = sources.flatMap(({ path, source }) => [...source.matchAll(/var\((--[\w-]+)/g)]
      .filter(([, name]) => !(name in dark) && !local.has(name)).map(([, name]) => `${path}: ${name}`));
    expect(missing).toEqual([]);
  });

  it('keeps colours out of the section stylesheets', () => {
    const colours = sources
      // tests/cssReadCompat.ts expands the imports of global.css: its modules are read on their own.
      .filter(({ path }) => path.endsWith('.css') && !path.endsWith('global.css'))
      .flatMap(({ path, source }) => [...source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/#[\da-f]{3,8}\b(?=[^{}]*[;}])|rgba?\([^)]*\)/gi)].map(match => `${path}: ${match[0]}`));
    // The installed iOS status bar has white system icons in both themes.
    expect(colours).toEqual(['styles/utilities.css: #000000']);
  });

  it.each(['dark', 'light'] as const)('keeps %s text and state colours readable', name => {
    const theme = themes[name];
    for (const surface of ['--bg-color', '--surface-color', '--surface-light']) {
      for (const text of ['--text-main', '--text-muted', '--primary-color', '--success-color', '--warning-color', '--danger-color']) {
        expect(contrast(theme[text], theme[surface]), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(theme['--border-strong'], theme[surface]), `field border on ${surface}`).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(theme['--primary-color'], theme['--on-primary'])).toBeGreaterThanOrEqual(4.5);
    for (const state of ['success', 'warning', 'danger']) {
      expect(contrast(theme[`--${state}-color`], theme[`--${state}-soft`]), state).toBeGreaterThanOrEqual(4.5);
    }
    for (const mark of ['recent', 'pain', 'primary', 'secondary', 'volume-high']) {
      expect(contrast(theme[`--muscle-${mark}`], theme['--muscle-base']), mark).toBeGreaterThanOrEqual(1.8);
    }
  });

  it('rejects a duplicated theme rule that could override the first matching token block', () => {
    expect(() => extractThemeTokens(':root { --test: 1; }\n:root { --test: 2; }', ':root'))
      .toThrow('Expected exactly one theme selector');
  });

  it('reserves the navigation space from the first paint', () => {
    expect(dark['--nav-height']).toBe('3.25rem');
  });
});
