import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { renderHook } from '@testing-library/react';

const key = 'logbook:appearance:v1';
const bootstrap = readFileSync(resolve('public/appearance.js'), 'utf8');
let originalHeadHTML: string;
let originalTheme: string | null;
let originalColorScheme: string;

beforeEach(() => {
  originalHeadHTML = document.head.innerHTML;
  originalTheme = document.documentElement.getAttribute('data-theme');
  originalColorScheme = document.documentElement.style.colorScheme;
  vi.resetModules();
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((name: string) => values.get(name) ?? null),
    setItem: vi.fn((name: string, value: string) => { values.set(name, value); }),
    removeItem: vi.fn((name: string) => { values.delete(name); }),
  });
  document.documentElement.removeAttribute('data-theme');
  document.head.innerHTML = '<meta name="theme-color" content="#000000">';
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.head.innerHTML = originalHeadHTML;
  if (originalTheme === null) document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', originalTheme);
  document.documentElement.style.colorScheme = originalColorScheme;
});

describe('fixed dark appearance', () => {
  it.each([null, 'light', 'dark', 'system', 'invalid'])('ignores and preserves old preference %s', async saved => {
    if (saved !== null) localStorage.setItem(key, saved);
    const read = vi.spyOn(localStorage, 'getItem');
    const write = vi.spyOn(localStorage, 'setItem');
    const remove = vi.spyOn(localStorage, 'removeItem');
    read.mockClear();
    write.mockClear();
    remove.mockClear();
    runInNewContext(bootstrap, { window, document, localStorage });
    const { initializeAppearance, useAppearanceStore } = await import('../../../src/store/useAppearanceStore');
    const dispose = initializeAppearance();
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#000000');
    expect(useAppearanceStore.getState().resolvedTheme).toBe('dark');
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(localStorage.getItem(key)).toBe(saved);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: 'light' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    dispose();
  });

  it('starts without storage or a system-theme API', async () => {
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.stubGlobal('matchMedia', undefined);
    expect(() => runInNewContext(bootstrap, { window, document, localStorage })).not.toThrow();
    const { initializeAppearance } = await import('../../../src/store/useAppearanceStore');
    expect(() => initializeAppearance()).not.toThrow();
    expect(document.documentElement.dataset.theme).toBe('dark');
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

  it('re-reads chart roles after remount rather than relying on a cached hook value', async () => {
    const root = document.documentElement;
    const original = root.style.cssText;
    try {
      root.style.setProperty('--primary-color', '#123456');
      root.style.setProperty('--chart-series', '#abcdef');
      const { useChartAppearance } = await import('../../../src/hooks/useChartAppearance');
      const first = renderHook(() => useChartAppearance());
      const before = first.result.current.colors;
      first.unmount();
      root.style.setProperty('--primary-color', '#654321');
      const second = renderHook(() => useChartAppearance());
      expect(second.result.current.colors).toEqual(before);
      second.unmount();
      root.style.setProperty('--chart-series', '#fedcba');
      const third = renderHook(() => useChartAppearance());
      expect(third.result.current.colors.primary).toBe('#fedcba');
      expect(getComputedStyle(root).getPropertyValue('--primary-color').trim()).toBe('#654321');
      third.unmount();
    } finally {
      root.style.cssText = original;
    }
  });
});

describe('terminal palette contrast', () => {
  it('keeps informational text, field borders and anatomical states distinguishable', () => {
    const tokens = extractThemeTokens(readFileSync(resolve('src/styles/tokens.css'), 'utf8'), ':root');
    const luminance = (hex: string) => {
      const channels = hex.match(/[0-9a-f]{2}/gi);
      if (!channels || channels.length !== 3) throw new Error(`Invalid color ${hex}`);
      const [r, g, b] = channels.map(channel => {
        const value = Number.parseInt(channel, 16) / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: string, b: string) => {
      const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (high + 0.05) / (low + 0.05);
    };
    expect(contrast(tokens['--text-main'], tokens['--surface-color'])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens['--text-main'], tokens['--warning-soft'])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens['--text-muted'], tokens['--surface-color'])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens['--text-meta'], tokens['--surface-color'])).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens['--border-strong'], tokens['--surface-color'])).toBeGreaterThanOrEqual(3);
    expect(contrast(tokens['--chart-mixed-bar'], tokens['--surface-color'])).toBeGreaterThanOrEqual(3);
    for (const role of ['--muscle-outline', '--muscle-active', '--muscle-secondary', '--muscle-recent', '--muscle-pain']) {
      expect(contrast(tokens[role], tokens['--muscle-base']), role).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(tokens['--muscle-recent'], tokens['--muscle-pain'])).toBeGreaterThanOrEqual(3);
    expect(contrast(tokens['--muscle-active'], tokens['--muscle-secondary'])).toBeGreaterThanOrEqual(3);
  });
});
