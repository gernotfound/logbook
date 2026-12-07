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

const RETIRED_UI_MODULES = new Set([
    'src/contexts/AuthContext.tsx',
    'src/hooks/useSettings.ts',
    'src/hooks/useSettingsAccountActions.ts',
    'src/hooks/useSettingsHealthDataDeletion.ts',
    'src/hooks/useSettingsTransfers.ts',
    'src/components/UI/HealthConsentSuspended.tsx',
    'src/lib/db/backupSnapshot.ts',
    'src/lib/db/backupSnapshotLegacy.ts',
    'src/lib/backendApi.ts',
    'src/lib/db/accountDeletionTransport.ts',
    'src/lib/healthConsentFirebaseTransport.ts',
    'src/lib/auth/revokeSessions.ts',
]);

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

function imports(text: string): string[] {
    const program = parse(text, { sourceType: 'unambiguous', plugins: ['typescript', 'jsx'] }).program;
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
        for (const specifier of imports(readFileSync(current.path, 'utf8'))) {
            if (/^(?:firebase(?:\/|$)|@firebase\/|firebase-admin(?:\/|$))/.test(specifier)) {
                violations.push([...current.trace, specifier].join(' -> '));
                continue;
            }
            const dependency = resolveSource(current.path, specifier);
            if (!dependency) continue;
            const relativePath = relative(process.cwd(), dependency).replaceAll('\\', '/');
            if (relativePath === 'src/lib/firebase.ts' || relativePath === 'src/lib/appCheck.ts' || RETIRED_UI_MODULES.has(relativePath)) {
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

const CLOUDFLARE_ACCOUNT_ROOTS = [
    'src/contexts/auth/useKindeAccountSession.ts',
    'src/lib/auth/kindeCandidateAccountDeletion.ts',
    'src/lib/auth/kindeCandidateWithdrawal.ts',
    'src/lib/auth/kindeCandidatePortableBackup.ts',
    'src/lib/auth/kindeCandidateFitnessRealm.ts',
] as const;

describe('Kinde/Cloudflare candidate provider boundary', () => {
    it('does not import Firebase SDK, Vercel transport or legacy account UI in its static closure', () => {
        const result = inspectStaticGraph(CLOUDFLARE_ACCOUNT_ROOTS);
        expect(result.modules).toBeGreaterThan(35);
        expect(result.violations).toEqual([]);
    });
});

describe('public guest static import closure', () => {
    it('never initializes Firebase or App Check through any eagerly loaded guest entrypoint', () => {
        const result = inspectStaticGraph(ROOTS);
        expect(result.modules).toBeGreaterThan(50);
        expect(result.violations).toEqual([]);
    });

    it('keeps the mounted lazy settings and consent entries explicit', () => {
        const app = readFileSync('src/App.tsx', 'utf8');
        expect(app).toContain("import('./components/UI/GuestHealthConsentSuspended')");
        expect(app).not.toContain("import('./components/UI/HealthConsentSuspended')");
        // A lazy import from App still ships a public chunk and can enter the
        // service worker precache. Only the retired provider may import this UI.
        expect(app).not.toContain('LegacyGuestMigrationFailureGate');
        expect(app).not.toContain("import('./components/UI/LegacyGuestMigrationFailureGate')");
        expect(readFileSync('src/contexts/AuthContext.tsx', 'utf8'))
            .toContain("import { LegacyGuestMigrationFailureGate }");
        expect(inspectStaticGraph(['src/hooks/useSettings.ts']).violations.some(trace =>
            trace.includes('src/hooks/useSettingsAccountActions.ts'))).toBe(true);
    });

    it('detects a deliberately forbidden Firebase module as an independent negative oracle', () => {
        expect(inspectStaticGraph(['src/lib/firebase.ts']).violations.some(path => path.includes('firebase/app'))).toBe(true);
        expect(inspectStaticGraph(['src/lib/db/accountDeletionTransport.ts']).violations.some(path =>
            path.includes('src/lib/firebase.ts'))).toBe(true);
    });
});
