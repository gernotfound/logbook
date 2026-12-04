import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOTS = [
    'src/main.tsx',
    'src/components/Home/HomeView.tsx',
    'src/components/Training/TrainingView.tsx',
    'src/components/Nutrition/NutritionView.tsx',
    'src/components/Data/DataView.tsx',
    'src/components/SettingsView.tsx',
    'src/components/UI/HealthConsentSuspended.tsx',
] as const;

const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '/index.ts', '/index.tsx', '/index.js'];

function resolveSource(importer: string, specifier: string): string | null {
    if (!specifier.startsWith('.') && !specifier.startsWith('@/')) return null;
    const target = specifier.startsWith('@/')
        ? resolve('src', specifier.slice(2))
        : resolve(dirname(importer), specifier);
    for (const suffix of EXTENSIONS) {
        const path = target + suffix;
        if (existsSync(path) && statSync(path).isFile() && /\.[cm]?[jt]sx?$/.test(path)) {
            return path;
        }
    }
    return null;
}

function imports(source: ts.SourceFile): string[] {
    const result: string[] = [];
    for (const node of source.statements) {
        if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
        const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
        if (ts.isExportDeclaration(node) && node.isTypeOnly) continue;
        if (clause?.isTypeOnly) continue;
        if (clause && !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings)
            && clause.namedBindings.elements.every(item => item.isTypeOnly)) continue;
        if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
            result.push(node.moduleSpecifier.text);
        }
    }
    return result;
}

function inspectStaticGraph(roots: readonly string[]): { modules: number; violations: string[] } {
    const checked = new Set<string>();
    const pending = roots.map(path => ({ path: resolve(path), trace: [path] }));
    const violations: string[] = [];
    while (pending.length) {
        const current = pending.pop()!;
        if (checked.has(current.path)) continue;
        checked.add(current.path);
        const source = ts.createSourceFile(current.path, readFileSync(current.path, 'utf8'),
            ts.ScriptTarget.Latest, true, current.path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
        for (const specifier of imports(source)) {
            if (/^(?:firebase(?:\/|$)|@firebase\/|firebase-admin(?:\/|$))/.test(specifier)) {
                violations.push([...current.trace, specifier].join(' -> '));
                continue;
            }
            const dependency = resolveSource(current.path, specifier);
            if (!dependency) continue;
            const relativePath = relative(process.cwd(), dependency).replaceAll('\\', '/');
            if (relativePath === 'src/lib/firebase.ts' || relativePath === 'src/lib/appCheck.ts') {
                violations.push([...current.trace, relativePath].join(' -> '));
                continue;
            }
            if (!checked.has(dependency)) {
                pending.push({ path: dependency, trace: [...current.trace, relativePath] });
            }
        }
    }
    return { modules: checked.size, violations };
}

describe('public guest static import closure', () => {
    it('never initializes Firebase or App Check through any eagerly loaded guest entrypoint', () => {
        const result = inspectStaticGraph(ROOTS);
        expect(result.modules).toBeGreaterThan(50);
        expect(result.violations).toEqual([]);
    });

    it('detects a deliberately forbidden Firebase module as an independent negative oracle', () => {
        expect(inspectStaticGraph(['src/lib/firebase.ts']).violations.some(path => path.includes('firebase/app'))).toBe(true);
    });
});
