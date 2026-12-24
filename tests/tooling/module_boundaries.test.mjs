import { describe, expect, it } from 'vitest';
import { findModuleBoundaryViolations } from '../../scripts/module-boundaries.mjs';

const check = files => findModuleBoundaryViolations(new Map(Object.entries(files)));
const target = { 'src/hooks/useThing.ts': 'export const useThing = 1;' };

describe('module boundaries', () => {
  it('rejects UI imports from logic and store, including types and lazy imports', () => {
    for (const statement of [
      "import { useThing } from '../hooks/useThing';",
      "import type { useThing } from '../hooks/useThing';",
      "export { useThing } from '../hooks/useThing';",
      "const load = () => import('../hooks/useThing');",
    ]) {
      expect(check({ ...target, 'src/lib/logic.ts': statement })).toHaveLength(1);
      expect(check({ ...target, 'src/store/state.ts': statement })).toHaveLength(1);
      expect(check({ ...target, 'src/views/View.tsx': statement })).toEqual([]);
    }
  });

  it('keeps pure modules free from React, store and persistence values', () => {
    const files = { 'src/lib/sync/session.ts': 'export const owner = 1; export type Owner = string;' };
    const pure = source => check({ ...files, 'src/lib/calc/total.ts': source });
    expect(pure("import { useState } from 'react';")).toHaveLength(1);
    expect(pure("import { owner } from '../sync/session';")).toHaveLength(1);
    expect(pure("import { owner, type Owner } from '../sync/session';")).toHaveLength(1);
    expect(pure("import type { Owner } from '../sync/session';")).toEqual([]);
    expect(pure("import { type Owner } from '../sync/session';")).toEqual([]);
    expect(pure("// import { owner } from '../sync/session';")).toEqual([]);
  });

  it('reports runtime cycles but not type-only or lazy ones', () => {
    const cycle = back => check({
      'src/lib/a.ts': "import { b } from './b'; export const a = b; export type A = number;",
      'src/lib/b.ts': "import { c } from './c'; export const b = c;",
      'src/lib/c.ts': back,
    });
    expect(cycle("import { a } from './a'; export const c = () => a;")).toEqual([
      'Runtime import cycle: src/lib/a.ts -> src/lib/b.ts -> src/lib/c.ts -> src/lib/a.ts',
    ]);
    expect(cycle("import type { A } from './a'; export const c: A = 1;")).toEqual([]);
    expect(cycle("export const c = () => import('./a');")).toEqual([]);
  });
});
