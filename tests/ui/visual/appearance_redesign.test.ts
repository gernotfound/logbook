import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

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
  const sources = readdirSync(resolve('src'), { recursive: true, encoding: 'utf8' })
    .filter(path => /\.(?:css|tsx?)$/.test(path) && !/\.test\.tsx?$/.test(path))
    .map(path => ({ path, source: readFileSync(resolve('src', path), 'utf8') }));

  it('loads the tokens before the application', () => {
    expect(readFileSync(resolve('index.html'), 'utf8')).toMatch(/rel="stylesheet" href="%BASE_URL%appearance\.css"/);
  });

  it('has no light theme, in the app or in the standalone pages', () => {
    for (const path of ['public/appearance.css', 'public/legal-pages.css', 'cloudflare/auth/kinde-callback-failure.mjs']) {
      const source = readFileSync(resolve(path), 'utf8');
      expect(source, path).toMatch(/color-scheme:\s*dark[;}]/);
      expect(source, path).not.toMatch(/data-theme|prefers-color-scheme|color-scheme:\s*light/);
    }
  });

  // These pages open without the app, so they repeat its look by hand.
  it('gives the standalone pages the same colours, font and square corners as the app', () => {
    const tokens = new Set(Object.values(dark).map(value => value.toLowerCase()));
    for (const path of ['public/legal-pages.css', 'cloudflare/auth/kinde-callback-failure.mjs']) {
      const source = readFileSync(resolve(path), 'utf8');
      const colours = [...source.matchAll(/#[\da-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi)].map(([value]) =>
        /^#[\da-f]{3}$/i.test(value) ? value.replace(/[\da-f]/gi, '$&$&').toLowerCase() : value.toLowerCase());
      expect(colours.length, path).toBeGreaterThan(0);
      expect(colours.filter(value => !tokens.has(value)), path).toEqual([]);
      const fonts = [...source.matchAll(/font-family:\s*([^;}]+)/g)].map(match => match[1].replace(/,\s*/g, ', '));
      expect(fonts, path).toEqual([dark['--font-family']]);
      expect(source, path).not.toMatch(/border-radius|box-shadow|gradient\(/);
    }
  });

  it('never gives a screen its own font', () => {
    const own = sources.flatMap(({ path, source }) =>
      [...source.matchAll(/font-?family['"]?\s*:\s*(?!\s*['"]?(?:var\(--font-family\)|inherit))[^;,}\n]+/gi)].map(match => `${path}: ${match[0]}`));
    expect(own).toEqual([]);
  });

  it('uses line icons or plain signs instead of colour emoji', () => {
    const pages = ['index.html', 'public/about.html', 'public/privacy.html', 'public/terms.html']
      .map(path => ({ path, source: readFileSync(resolve(path), 'utf8') }));
    // Emoji_Presentation is drawn in colour by default; U+FE0F asks for colour on the other signs.
    const found = [...sources, ...pages].flatMap(({ path, source }) =>
      [...source.matchAll(/\p{Emoji_Presentation}|\uFE0F/gu)].map(match => `${path}: ${match[0]}`));
    expect(found).toEqual([]);
  });

  it('draws commands and states with icons, not with text characters', () => {
    const typed = sources
      .filter(({ path }) => path.endsWith('.tsx') || path.endsWith('.css'))
      .flatMap(({ path, source }) => [...source.matchAll(/[✕✖✓✔⌄‹›]|>\s*[+−-] (?=[A-ZÀ-Ú{])/gu)].map(match => `${path}: ${match[0].trim()}`));
    expect(typed).toEqual([]);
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
    // The installed iOS status bar has white system icons.
    expect(colours).toEqual(['styles/utilities.css: #000000']);
  });

  it('keeps text and state colours readable', () => {
    for (const surface of ['--bg-color', '--surface-color', '--surface-light']) {
      for (const text of ['--text-main', '--text-muted', '--primary-color', '--success-color', '--warning-color', '--danger-color']) {
        expect(contrast(dark[text], dark[surface]), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(dark['--border-strong'], dark[surface]), `field border on ${surface}`).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(dark['--primary-color'], dark['--on-primary'])).toBeGreaterThanOrEqual(4.5);
    for (const state of ['success', 'warning', 'danger']) {
      expect(contrast(dark[`--${state}-color`], dark[`--${state}-soft`]), state).toBeGreaterThanOrEqual(4.5);
    }
    for (const mark of ['recent', 'pain', 'primary', 'secondary']) {
      expect(contrast(dark[`--muscle-${mark}`], dark['--muscle-base']), mark).toBeGreaterThanOrEqual(1.8);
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
