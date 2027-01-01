import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { parse } from '@babel/parser';
import { describe, expect, it } from 'vitest';

const ROOTS = [
    'src/main.tsx',
    'src/components/Home/HomeView.tsx',
    'src/components/Training/TrainingView.tsx',
    'src/components/Nutrition/NutritionView.tsx',
    'src/components/Data/DataView.tsx',
    'src/components/SettingsView.tsx',
    'src/components/UI/GuestHealthConsentSuspended.tsx',
    'src/components/UI/ConsentOverlay.tsx',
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

function imports(text: string, followDynamic = false, filename = 'snippet.ts'): string[] {
    // .ts generics may begin with <T>; parsing every module in TSX mode
    // misclassifies them as JSX even though the source compiles normally.
    const plugins = /\.[jt]sx$/.test(filename)
        ? (['typescript', 'jsx'] as const)
        : (['typescript'] as const);
    let program: ReturnType<typeof parse>['program'];
    try {
        program = parse(text, { sourceType: 'unambiguous', plugins: [...plugins] }).program;
    } catch (error) {
        throw new Error(`Impossibile analizzare il modulo ${filename}`, { cause: error });
    }
    const result: string[] = [];
    for (const node of program.body) {
        if (node.type === 'ImportDeclaration') {
            if (node.importKind === 'type'
                || (node.specifiers.length > 0 && node.specifiers.every(spec =>
                    spec.type === 'ImportSpecifier' && spec.importKind === 'type'))) continue;
            result.push(node.source.value);
        } else if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') {
            if (node.exportKind === 'type' || !node.source) continue;
            result.push(node.source.value);
        }
    }
    if (followDynamic) {
        // A literal import() emits a chunk even when an individual scenario
        // does not execute the surrounding branch.
        const visit = (value: unknown): void => {
            if (!value || typeof value !== 'object') return;
            if (Array.isArray(value)) {
                for (const item of value) visit(item);
                return;
            }
            const node = value as Record<string, unknown>;
            const source = node.type === 'ImportExpression'
                ? node.source
                : node.type === 'CallExpression'
                    && (node.callee as { type?: string } | undefined)?.type === 'Import'
                    ? (node.arguments as unknown[] | undefined)?.[0]
                    : null;
            if (source !== null) {
                if (source && typeof source === 'object'
                    && (source as { type?: string }).type === 'StringLiteral'
                    && typeof (source as { value?: unknown }).value === 'string') {
                    result.push((source as { value: string }).value);
                } else {
                    result.push('<dynamic-import-without-literal>');
                }
            }
            for (const [key, child] of Object.entries(node)) {
                if (key !== 'loc' && key !== 'extra' && key !== 'comments'
                    && key !== 'leadingComments' && key !== 'trailingComments'
                    && key !== 'innerComments') visit(child);
            }
        };
        visit(program.body);
    }
    return result;
}

function inspectStaticGraph(roots: readonly string[], followDynamic = false): { modules: number; violations: string[]; paths: string[] } {
    const checked = new Set<string>();
    const pending = roots.map(path => ({ path: resolve(path), trace: [path] }));
    const violations: string[] = [];
    while (pending.length) {
        const current = pending.pop()!;
        if (checked.has(current.path)) continue;
        checked.add(current.path);
        for (const specifier of imports(readFileSync(current.path, 'utf8'), followDynamic, current.path)) {
            if (specifier === '<dynamic-import-without-literal>') {
                violations.push([...current.trace, specifier].join(' -> '));
                continue;
            }
            const dependency = resolveSource(current.path, specifier);
            if (!dependency) continue;
            const relativePath = relative(process.cwd(), dependency).replaceAll('\\', '/');
            if (!relativePath.startsWith('src/')) {
                violations.push([...current.trace, relativePath].join(' -> '));
                continue;
            }
            if (!checked.has(dependency)) {
                pending.push({ path: dependency, trace: [...current.trace, relativePath] });
            }
        }
    }
    return {
        modules: checked.size,
        violations,
        paths: [...checked].map(path => relative(process.cwd(), path).replaceAll('\\', '/')),
    };
}

const CLOUDFLARE_ACCOUNT_ROOTS = [
    'src/contexts/auth/useKindeAccountSession.ts',
    'src/lib/auth/kindeCandidateAccountDeletion.ts',
    'src/lib/auth/kindeCandidateWithdrawal.ts',
    'src/lib/auth/kindeOnlineExport.ts',
    'src/lib/auth/kindeCandidateFitnessRealm.ts',
] as const;

describe('production module graph', () => {
    it.each([
        ['guest entrypoints loaded eagerly', ROOTS, false, 50],
        ['guest entrypoints including lazy chunks', ROOTS, true, 100],
        ['account entrypoints including lazy chunks', CLOUDFLARE_ACCOUNT_ROOTS, true, 35],
    ] as const)('keeps %s inside src', (_name, roots, followDynamic, minimum) => {
        const result = inspectStaticGraph(roots, followDynamic);
        expect(result.modules).toBeGreaterThan(minimum);
        expect(result.violations).toEqual([]);
    });

    it('keeps account entry and terms off the eager main graph until they are needed', () => {
        const eager = inspectStaticGraph(['src/main.tsx'], false);
        expect(eager.paths).not.toContain('src/components/UI/KindeAccountEntry.tsx');
        expect(eager.paths).not.toContain('src/pages/TermsAndConditions.tsx');
        const reachable = inspectStaticGraph(['src/main.tsx'], true);
        expect(reachable.paths).toContain('src/components/UI/KindeAccountEntry.tsx');
        expect(reachable.paths).toContain('src/pages/TermsAndConditions.tsx');
        expect(reachable.violations).toEqual([]);
    });

    it('treats a dynamic import without a literal as an unresolved chunk edge', () => {
        expect(imports("async function open(name: string) { return import(name); }", true))
            .toContain('<dynamic-import-without-literal>');
    });

    it('reports a test module reached from a production root', () => {
        expect(inspectStaticGraph(['tests/guestSession.ts', 'tests/isolated/sync/late_snapshot_logout.test.ts']).violations)
            .toContain('tests/isolated/sync/late_snapshot_logout.test.ts -> tests/guestSession.ts');
    });
});
