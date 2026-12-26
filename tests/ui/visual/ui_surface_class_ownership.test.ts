import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
// controls.css draws the shared look, ui-surfaces.css owns geometry.
const CSS_PATHS = ['src/styles/ui-surfaces.css', 'src/styles/controls.css'];
const UI_SOURCES = [
  'src/App.tsx',
  'src/components/UI/AccountCard.tsx',
  'src/components/UI/ConsentOverlay.tsx',
  'src/components/UI/ErrorBoundary.tsx',
  'src/components/UI/GlobalDialog.tsx',
  'src/components/UI/ReloadPrompt.tsx',
] as const;

const UI_CLASS = 'ui-(?:app|account-card|consent-overlay|error-boundary|global-dialog|reload-prompt)-\\d+';
const declaredPattern = new RegExp('\\.(' + UI_CLASS + ')(?![\\w-])', 'g');
const referencedPattern = new RegExp('\\b(' + UI_CLASS + ')(?![\\w-])', 'g');

function classes(pattern: RegExp, source: string): string[] {
  return [...new Set([...source.matchAll(pattern)].map((match) => match[1]))].sort();
}

describe('numbered UI surface CSS ownership', () => {
  it('keeps CSS selectors in sync with their actual UI component users', () => {
    const styles = CSS_PATHS.map((file) => fs.readFileSync(path.join(ROOT, file), 'utf8')).join('\n');
    const markup = UI_SOURCES
      .map((file) => fs.readFileSync(path.join(ROOT, file), 'utf8'))
      .join('\n');

    expect(classes(declaredPattern, styles)).toEqual(classes(referencedPattern, markup));
  });

  it('detects an orphaned selector and a missing declaration', () => {
    const selectors = classes(declaredPattern, '.ui-app-123 { color: red; } .ui-account-card-5 { color: blue; }');
    const users = classes(referencedPattern, 'className="ui-account-card-5 ui-global-dialog-123"');

    expect(selectors.filter((selector) => !users.includes(selector))).toEqual(['ui-app-123']);
    expect(users.filter((selector) => !selectors.includes(selector))).toEqual(['ui-global-dialog-123']);
  });
});
