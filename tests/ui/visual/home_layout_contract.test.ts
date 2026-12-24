import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('shared Home layout', () => {
    it('uses shrinkable two-column and narrow single-column layouts in both adapters', () => {
        const source = (file: string) => readFileSync(resolve(process.cwd(), 'src/components/Home', file), 'utf8');
        const css = source('home.css');
        const grid = css.match(/\.home-bento-grid\s*\{([^}]+)\}/);
        expect(grid).not.toBeNull();
        expect(grid![1]).toMatch(/display:\s*grid/);
        expect(grid![1]).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
        const mobile = css.match(/@media\s*\(max-width:\s*30rem\)\s*\{\s*\.home-bento-grid\s*\{([^}]+)\}/);
        expect(mobile).not.toBeNull();
        expect(mobile![1]).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
        const dashboard = source('HomeDashboard.tsx');
        expect(dashboard).toContain('className="home-bento-grid"');
        expect(dashboard).toContain("import './home.css'");
        for (const adapter of ['HomeView', 'KindeCandidateHome']) {
            expect(source(`${adapter}.tsx`)).toContain('<HomeDashboard');
        }
    });
});
