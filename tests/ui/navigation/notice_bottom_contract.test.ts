import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('bottom navigation notice clearance', () => {
    it('derives all three notice positions from the navigation and safe area', () => {
        const source = (file: string) => readFileSync(resolve(process.cwd(), 'src/styles', file), 'utf8');
        const tokens = source('tokens.css');
        const styles = source('components.css') + '\n' + source('ui-surfaces.css');
        expect(tokens).toMatch(/--nav-height:\s*3\.25rem/);
        expect(tokens).toMatch(/--notice-bottom:\s*calc\(var\(--nav-occupied-height,\s*var\(--nav-height\)\s*\+\s*env\(safe-area-inset-bottom,\s*0px\)\)\s*\+\s*0\.5rem\)/);
        for (const selector of ['sync-indicator', 'sync-error-toast', 'reload-prompt-toast']) {
            const block = styles.match(new RegExp(`\\.${selector}\\s*\\{([^}]+)\\}`));
            expect(block, selector).not.toBeNull();
            expect(block![1], selector).toMatch(/bottom:\s*var\(--notice-bottom\)/);
        }
        expect(styles).toMatch(/\.bottom-nav\s*\{[^}]*padding-bottom:\s*env\(safe-area-inset-bottom,\s*0px\)/);
    });
});
