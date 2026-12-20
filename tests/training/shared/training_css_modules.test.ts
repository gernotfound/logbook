import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const directory = path.resolve('src/components/Training');
const entrypoint = path.join(directory, 'training.css');
const modules = [
  'training-overview.css',
  'training-history.css',
  'training-exercises.css',
  'training-session.css',
] as const;

describe('Training stylesheet module boundaries', () => {
  it('loads each module exactly once in the historical cascade order', async () => {
    // Read the actual entrypoint, not the test compatibility-expanded stylesheet.
    const source = await readFile(entrypoint, 'utf8');
    const statements = [...source.matchAll(/@import\s+['"]([^'"]+)['"]\s*;/g)];
    expect(statements.map(match => match[1])).toEqual(modules.map(name => './' + name));
    expect(source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@import\s+['"][^'"]+['"]\s*;/g, '').trim()).toBe('');

    for (const name of modules) {
      const content = await readFile(path.join(directory, name), 'utf8');
      expect(content).not.toMatch(/@import\b/);
      expect((content.match(/\{/g) ?? []).length).toBe((content.match(/\}/g) ?? []).length);
      expect(content.trim().length).toBeGreaterThan(0);
    }
  });

  it('keeps planning cycle menus outside card clipping with a stacking layer', () => {
    const planning = readFileSync(path.join(directory, 'planning', 'planning-redesign.css'), 'utf8');
    expect(planning).toMatch(/\.planning-cycle-item\s*\{\s*overflow:\s*visible;/);
    expect(planning).toMatch(/\.planning-cycle-item:has\(\.context-menu-dropdown\)\s*\{[^}]*position:\s*relative;[^}]*z-index:\s*2;/);
    expect(planning).toMatch(/\.planning-cycle-row\s*>\s*\.context-menu-container\s*\{/);
    expect(planning).not.toMatch(/\.planning-cycle-item\s*\{\s*overflow:\s*hidden;/);
  });

  it('keeps all training sections visible to existing UI regressions', () => {
    // Node's readFileSync does not expand CSS @imports. Inspect the actual
    // imported modules in the order verified by the preceding test.
    const css = modules.map(name => readFileSync(path.join(directory, name), 'utf8')).join('\n');
    expect(css).toMatch(/\.workout-sticky-timer\s*\{/);
    expect(css).toMatch(/\.workout-timer \.timer-controls\s*\{/);
    expect(css).toMatch(/\.history-header\s*\{/);
    expect(css).toMatch(/\.exercise-editor\s*\{/);
    expect(css).toMatch(/\.session-advanced-segment-grid\.with-rest\s*\{/);
    expect(css).toMatch(/@media\s*\(max-width:\s*24\.375rem\)/);
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  });

  it('loads one shared calendar stylesheet with both populated states', async () => {
    const uiDirectory = path.resolve('src/components/UI');
    const component = await readFile(path.join(uiDirectory, 'HistoryCalendar.tsx'), 'utf8');
    const shared = await readFile(path.join(uiDirectory, 'history-calendar.css'), 'utf8');
    const trainingHistory = await readFile(path.join(directory, 'training-history.css'), 'utf8');
    const dataHistory = await readFile(path.resolve('src/components/Data/data-history.css'), 'utf8');

    expect(component).toMatch(/import ['"]\.\/history-calendar\.css['"]/);
    expect(shared).toContain('.history-month-button:is(.has-workout, .has-data)::after');
    expect(shared).toContain('.history-day:is(.has-workout, .has-data):not(.has-multiple)::after');
    expect(shared).toContain(':is(#view-data, .kinde-measurement-history) .history-day');
    expect(shared).toContain('var(--radius-control, .875rem)');
    expect(shared).toContain('var(--radius-card, 1.25rem)');
    expect(trainingHistory).not.toMatch(/\.history-day\.selected\s*\{/);
    expect(dataHistory).not.toMatch(/\.history-day\.selected\s*\{/);
  });
});
