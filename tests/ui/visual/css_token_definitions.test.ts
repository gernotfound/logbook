import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function cssFiles(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const path = join(directory, entry.name);
        return entry.isDirectory() ? cssFiles(path) : entry.name.endsWith('.css') ? [path] : [];
    });
}

describe('CSS token references', () => {
    it('defines every CSS custom property used without a fallback', () => {
        const sources = cssFiles(join(process.cwd(), 'src')).map(path => ({ path, css: readFileSync(path, 'utf8') }));
        const defined = new Set(sources.flatMap(({ css }) => [...css.matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1])));
        const missing = sources.flatMap(({ path, css }) =>
            [...css.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)]
                .filter(match => !defined.has(match[1]))
                .map(match => `${path}: ${match[1]}`),
        );
        expect(missing).toEqual([]);
    });
});
