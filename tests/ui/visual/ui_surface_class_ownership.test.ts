import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const CSS_PATH = 'src/styles/ui-surfaces.css';
const UI_SOURCES = [
  'src/App.tsx',
  'src/components/UI/AccountCard.tsx',
  'src/components/UI/ConsentOverlay.tsx',
  'src/components/UI/ErrorBoundary.tsx',
  'src/components/UI/GlobalDialog.tsx',
  'src/components/UI/KindeAccountEntry.tsx',
  'src/components/UI/ReloadPrompt.tsx',
] as const;

const UI_CLASS = 'ui-(?:consent-overlay|error-boundary|global-dialog|login-box|reload-prompt)-[a-z][a-z0-9-]*';
const declaredPattern = new RegExp('\\.(' + UI_CLASS + ')(?![\\w-])', 'g');
const referencedPattern = new RegExp('\\b(' + UI_CLASS + ')(?![\\w-])', 'g');

function classes(pattern: RegExp, source: string): string[] {
  return [...new Set([...source.matchAll(pattern)].map((match) => match[1]))].sort();
}

describe('UI surface CSS ownership', () => {
  it('keeps CSS selectors in sync with their actual UI component users', () => {
    const styles = fs.readFileSync(path.join(ROOT, CSS_PATH), 'utf8');
    const markup = UI_SOURCES
      .map((file) => fs.readFileSync(path.join(ROOT, file), 'utf8'))
      .join('\n');

    expect(classes(declaredPattern, styles)).toEqual(classes(referencedPattern, markup));
    expect(styles + markup).not.toMatch(/ui-(?:consent-overlay|error-boundary|global-dialog|login-box|reload-prompt)-\d+\b/);
  });

  it('detects an orphaned selector and a missing declaration', () => {
    const selectors = classes(declaredPattern, '.ui-consent-overlay-unused { color: red; } .ui-error-boundary-page { color: blue; }');
    const users = classes(referencedPattern, 'className="ui-error-boundary-page ui-global-dialog-missing"');

    expect(selectors.filter((selector) => !users.includes(selector))).toEqual(['ui-consent-overlay-unused']);
    expect(users.filter((selector) => !selectors.includes(selector))).toEqual(['ui-global-dialog-missing']);
  });
});
