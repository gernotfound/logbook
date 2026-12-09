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

const LEGACY_REPLICA_ROOT = 'tests/fixtures/firebaseReplica/';
const LEGACY_REPLICA_FILES = [
    'firebase.ts',
    'appCheck.ts',
    'backendApi.ts',
    'healthConsentFirebaseTransport.ts',
    'db.ts',
    '_dbBase.ts',
    'cloudPayloadLegacy.ts',
    'db/db_account.ts',
    'db/accountDeletionTransport.ts',
    'db/db_training.ts',
    'db/db_nutrition.ts',
    'sync/replicateJournal.ts',
    'sync/transactionWriter.ts',
    'sync/firebaseReplicaProtocol.ts',
    'sync/cloudAccountKeyAccess.ts',
];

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

function inspectStaticGraph(roots: readonly string[], followDynamic = false): { modules: number; violations: string[] } {
    const checked = new Set<string>();
    const pending = roots.map(path => ({ path: resolve(path), trace: [path] }));
    const violations: string[] = [];
    while (pending.length) {
        const current = pending.pop()!;
        if (checked.has(current.path)) continue;
        checked.add(current.path);
        for (const specifier of imports(readFileSync(current.path, 'utf8'), followDynamic, current.path)) {
            if (specifier === '<dynamic-import-without-literal>'
                || /^(?:firebase(?:\/|$)|@firebase\/|firebase-admin(?:\/|$))/.test(specifier)) {
                violations.push([...current.trace, specifier].join(' -> '));
                continue;
            }
            const dependency = resolveSource(current.path, specifier);
            if (!dependency) continue;
            const relativePath = relative(process.cwd(), dependency).replaceAll('\\', '/');
            if (relativePath === 'src/lib/firebase.ts' || relativePath === 'src/lib/appCheck.ts'
                || relativePath.startsWith(LEGACY_REPLICA_ROOT) || RETIRED_UI_MODULES.has(relativePath)) {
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
    it('retired Firestore backup reader stays absent while real Kinde and guest backups remain discoverable', () => {
        for (const path of ['src/lib/db/backupSnapshot.ts', 'src/lib/db/backupSnapshotLegacy.ts']) {
            expect(existsSync(path), path).toBe(false);
        }
        for (const path of [
            'src/lib/db/deviceBackupSnapshot.ts',
            'src/lib/auth/kindeCandidatePortableBackup.ts',
            'tests/isolated/portability/backupSnapshot_device.test.ts',
            'tests/isolated/portability/backupSnapshot_evidence.test.ts',
            'tests/isolated/sync/kindeOwnerBootstrap_backup.test.ts',
            'tests/isolated/sync/kindeCandidateRestore.test.ts',
        ]) {
            expect(existsSync(path), path).toBe(true);
        }
    });

    it('follows static and dynamically emitted chunks without reaching Firebase or Vercel', () => {
        const result = inspectStaticGraph(CLOUDFLARE_ACCOUNT_ROOTS, true);
        expect(result.modules).toBeGreaterThan(35);
        expect(result.violations).toEqual([]);
    });

    it('treats a dynamic Firebase import as a real chunk edge, but not a type-only reference', () => {
        expect(imports("async function open() { return import('firebase/auth'); }", true))
            .toContain('firebase/auth');
        expect(imports("type AuthType = import('firebase/auth').User;", true))
            .not.toContain('firebase/auth');
        expect(imports("async function open(name: string) { return import(name); }", true))
            .toContain('<dynamic-import-without-literal>');
    });
});

describe('public guest static import closure', () => {
    it('keeps guest consent, journal, session, purge and auth types free of eager Firebase imports', () => {
        const result = inspectStaticGraph([
            'src/lib/guestHealthConsent.ts',
            'src/lib/sync/guestJournalStatus.ts',
            'src/lib/sync/journalTransport.ts',
            'src/lib/sync/session.ts',
            'src/lib/db/guestLocalPurge.ts',
            'src/contexts/AuthContextDef.ts',
        ]);
        expect(result.modules).toBeGreaterThan(15);
        expect(result.violations).toEqual([]);
    });

    it('keeps the legacy Firestore replica entirely in test fixtures', () => {
        for (const file of LEGACY_REPLICA_FILES) {
            expect(existsSync('src/lib/' + file), file).toBe(false);
            expect(existsSync(LEGACY_REPLICA_ROOT + file), file).toBe(true);
        }
        // The fixture still dispatches guest operations locally. Its Firestore
        // branch stays lazy even when tests exercise the compatibility facade.
        expect(inspectStaticGraph([LEGACY_REPLICA_ROOT + 'db.ts']).violations).toEqual([]);
    });

    it('never initializes Firebase or App Check through any eagerly loaded guest entrypoint', () => {
        const result = inspectStaticGraph(ROOTS);
        expect(result.modules).toBeGreaterThan(50);
        expect(result.violations).toEqual([]);
    });

    it('tracks public lazy chunks as runtime dependencies rather than exempting deferred code', () => {
        // React.lazy and guarded import() both cause browser-loadable chunks.
        // The build can precache these even if a particular guest session never
        // enters the conditional branch.
        const result = inspectStaticGraph(ROOTS, true);
        expect(result.modules).toBeGreaterThan(100);
        expect(result.violations).toEqual([]);
    });

    it('keeps the mounted lazy settings and consent entries explicit', () => {
        const app = readFileSync('src/App.tsx', 'utf8');
        expect(app).toContain("import('./components/UI/GuestHealthConsentSuspended')");
        expect(app).not.toContain("import('./components/UI/HealthConsentSuspended')");
        expect(existsSync('src/components/UI/HealthConsentSuspended.tsx')).toBe(false);
        // A lazy import from App still ships a public chunk and can enter the
        // service worker precache. Only the retired provider may import this UI.
        expect(app).not.toContain('LegacyGuestMigrationFailureGate');
        expect(existsSync('src/components/UI/LegacyGuestMigrationFailureGate.tsx')).toBe(false);
        expect(readFileSync('src/lib/healthConsent.ts', 'utf8'))
            .not.toContain("import('./healthConsentFirebaseTransport')");
        expect(readFileSync('src/store/slices/createSyncSlice.ts', 'utf8'))
            .not.toContain("from '../../lib/db'");
        expect(readFileSync('src/lib/sync/session.ts', 'utf8'))
            .not.toContain("from '../auth/guestMigrationSyncRecovery'");
        expect(app).not.toContain("import('./components/UI/LegacyGuestMigrationFailureGate')");
        // The entire Firebase provider is confined to tests, not src.
        expect(existsSync('src/contexts/AuthContext.tsx')).toBe(false);
        expect(readFileSync('tests/fixtures/LegacyFirebaseAuthProvider.tsx', 'utf8'))
            .toContain("import { LegacyGuestMigrationFailureGate }");
        // The test-only Firebase settings composition was retired rather than
        // left as a dormant public entry that still compiles Vercel chunks.
        for (const path of [
            'src/hooks/useSettings.ts',
            'src/hooks/useSettingsAccountActions.ts',
            'src/hooks/useSettingsHealthDataDeletion.ts',
            'src/hooks/useSettingsTransfers.ts',
            'src/lib/accountActivity.ts',
            'src/lib/auth/revokeSessions.ts',
            'src/lib/auth/revokeSessions.test.ts',
        ]) expect(existsSync(path), path).toBe(false);
        expect(readFileSync('tests/fixtures/LegacyFirebaseAuthProvider.tsx', 'utf8'))
            .not.toContain('watchAuthenticatedAccountActivity');
    });


    it('does not reintroduce Firebase Auth entrypoints into supported client source', () => {
        // These historical account flows remain test fixtures until their
        // security invariants have equivalent Kinde/D1 coverage.
        const retired = [
                  [
                            "src/contexts/AuthContext.tsx",
                            "tests/fixtures/LegacyFirebaseAuthProvider.tsx"
                  ],
                  [
                            "src/components/UI/LegacyGuestMigrationFailureGate.tsx",
                            "tests/fixtures/LegacyGuestMigrationFailureGate.tsx"
                  ],
                  [
                            "src/contexts/auth/attachAuthRedirectRecovery.ts",
                            "tests/fixtures/firebaseAuth/attachAuthRedirectRecovery.ts"
                  ],
                  [
                            "src/contexts/auth/bootstrapAuthenticatedSession.ts",
                            "tests/fixtures/firebaseAuth/bootstrapAuthenticatedSession.ts"
                  ],
                  [
                            "src/contexts/auth/consentLifecycle.ts",
                            "tests/fixtures/firebaseAuth/consentLifecycle.ts"
                  ],
                  [
                            "src/contexts/auth/googlePopup.ts",
                            "tests/fixtures/firebaseAuth/googlePopup.ts"
                  ],
                  [
                            "src/contexts/auth/googlePopup.test.ts",
                            "tests/fixtures/firebaseAuth/googlePopup.test.ts"
                  ],
                  [
                            "src/contexts/auth/guardAuthenticatedBootstrap.ts",
                            "tests/fixtures/firebaseAuth/guardAuthenticatedBootstrap.ts"
                  ],
                  [
                            "src/contexts/auth/loadAndDrainAuthenticatedData.ts",
                            "tests/fixtures/firebaseAuth/loadAndDrainAuthenticatedData.ts"
                  ],
                  [
                            "src/contexts/auth/loadAuthenticatedData.ts",
                            "tests/fixtures/firebaseAuth/loadAuthenticatedData.ts"
                  ],
                  [
                            "src/contexts/auth/migrateGuestAccount.ts",
                            "tests/fixtures/firebaseAuth/migrateGuestAccount.ts"
                  ],
                  [
                            "src/contexts/auth/prepareAuthenticatedLogout.ts",
                            "tests/fixtures/firebaseAuth/prepareAuthenticatedLogout.ts"
                  ],
                  [
                            "src/contexts/auth/resumePersistedGuestMigration.ts",
                            "tests/fixtures/firebaseAuth/resumePersistedGuestMigration.ts"
                  ],
                  [
                            "src/contexts/auth/startInitialGuestMigration.ts",
                            "tests/fixtures/firebaseAuth/startInitialGuestMigration.ts"
                  ],
                  [
                            "src/contexts/auth/useEmailAuthActions.ts",
                            "tests/fixtures/firebaseAuth/useEmailAuthActions.ts"
                  ],
                  [
                            "src/contexts/auth/useGoogleAuthActions.ts",
                            "tests/fixtures/firebaseAuth/useGoogleAuthActions.ts"
                  ],
                  [
                            "src/contexts/auth/useGuestMigrationRetry.ts",
                            "tests/fixtures/firebaseAuth/useGuestMigrationRetry.ts"
                  ],
                  [
                            "src/contexts/auth/useUnverifiedLocalContinuation.ts",
                            "tests/fixtures/firebaseAuth/useUnverifiedLocalContinuation.ts"
                  ],
                  [
                            "src/lib/auth/authAttemptGuard.ts",
                            "tests/fixtures/firebaseAuth/authAttemptGuard.ts"
                  ],
                  [
                            "src/lib/auth/authRedirectMarker.ts",
                            "tests/fixtures/firebaseAuth/authRedirectMarker.ts"
                  ],
                  [
                            "src/lib/auth/emailAuthError.ts",
                            "tests/fixtures/firebaseAuth/emailAuthError.ts"
                  ],
                  [
                            "src/lib/auth/guestMigrationIntent.ts",
                            "tests/fixtures/firebaseAuth/guestMigrationIntent.ts"
                  ],
                  [
                            "src/lib/auth/guestMigrationSyncRecovery.ts",
                            "tests/fixtures/firebaseAuth/guestMigrationSyncRecovery.ts"
                  ],
                  [
                            "src/lib/auth/passwordPolicy.ts",
                            "tests/fixtures/firebaseAuth/passwordPolicy.ts"
                  ],
                  [
                            "src/lib/auth/passwordPolicy.test.ts",
                            "tests/fixtures/firebaseAuth/passwordPolicy.test.ts"
                  ]
        ] as const;
        for (const [source, fixture] of retired) {
            expect(existsSync(source), source).toBe(false);
            expect(existsSync(fixture), fixture).toBe(true);
        }
        for (const source of [
            'src/contexts/auth/legacyIdentityReader.ts',
            'src/contexts/auth/legacyJournalWriter.ts',
        ]) expect(existsSync(source), source).toBe(false);
        expect(existsSync('tests/fixtures/legacyAuthCallbacks.ts')).toBe(true);
    });

    it('keeps shared guest/auth and consent types independent of Firebase User', () => {
        for (const path of [
            'src/contexts/AuthContextDef.ts',
            'src/lib/healthConsent.ts',
            'src/lib/healthConsentLegacyIdentity.ts',
        ]) {
            expect(readFileSync(path, 'utf8'), path).not.toMatch(/from ['"]firebase\/auth['"]/);
        }
        // A legacy provider must still supply an identity and fresh-token
        // capability; UID alone must not satisfy the trusted consent seam.
        const principal = readFileSync('src/lib/auth/legacyAuthenticatedPrincipal.ts', 'utf8');
        expect(principal).toContain('readonly uid: string');
        expect(principal).toContain('readonly email?: string | null');
        expect(principal).toContain('getIdToken: (forceRefresh?: boolean) => Promise<string>');
        expect(readFileSync(LEGACY_REPLICA_ROOT + 'healthConsentFirebaseTransport.ts', 'utf8'))
            .toContain('user.getIdToken()');
    });

    it('detects a deliberately forbidden Firebase module as an independent negative oracle', () => {
        expect(inspectStaticGraph([LEGACY_REPLICA_ROOT + 'firebase.ts']).violations.some(path => path.includes('firebase/app'))).toBe(true);
        expect(inspectStaticGraph([LEGACY_REPLICA_ROOT + 'db/accountDeletionTransport.ts']).violations.some(path =>
            path.includes(LEGACY_REPLICA_ROOT + 'firebase.ts'))).toBe(true);
    });
});
