import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { parse } from '@babel/parser';

// Parse TSX with the repository's existing parser instead of inferring JSX
// structure from a regex. Dynamic values still require browser verification.
type AstNode = { type: string; [key: string]: unknown };

function isAstNode(value: unknown): value is AstNode {
    return typeof value === 'object' && value !== null
        && 'type' in value && typeof value.type === 'string';
}

function collectJsxClassTokens(source: string): string[] {
    const ast = parse(source, { sourceType: 'unambiguous', plugins: ['typescript', 'jsx'] });
    const used: string[] = [];

    function joinValues(left: string[], right: string[]): string[] {
        if (!left.length || !right.length || left.length * right.length > 64) return [];
        return left.flatMap((prefix) => right.map((suffix) => prefix + suffix));
    }

    function staticClassValues(node: unknown): string[] {
        if (!isAstNode(node)) return [];
        if (node.type === 'StringLiteral') {
            return typeof node.value === 'string' ? [node.value] : [];
        }
        if (node.type === 'JSXExpressionContainer' || node.type === 'ParenthesizedExpression'
            || node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression'
            || node.type === 'TSNonNullExpression' || node.type === 'TSTypeAssertion') {
            return staticClassValues(node.expression);
        }
        if (node.type === 'BinaryExpression') {
            return node.operator === '+'
                ? joinValues(staticClassValues(node.left), staticClassValues(node.right)) : [];
        }
        if (node.type === 'SequenceExpression') {
            const expressions = Array.isArray(node.expressions) ? node.expressions : [];
            return staticClassValues(expressions.at(-1));
        }
        if (node.type === 'ConditionalExpression') {
            if (isAstNode(node.test) && node.test.type === 'BooleanLiteral') {
                return staticClassValues(node.test.value ? node.consequent : node.alternate);
            }
            return [...staticClassValues(node.consequent), ...staticClassValues(node.alternate)];
        }
        if (node.type === 'LogicalExpression') {
            if (node.operator === '&&') {
                if (isAstNode(node.left) && node.left.type === 'BooleanLiteral' && !node.left.value) return [];
                return staticClassValues(node.right);
            }
            if (node.operator === '||') {
                if (isAstNode(node.left) && node.left.type === 'StringLiteral') {
                    return node.left.value ? staticClassValues(node.left) : staticClassValues(node.right);
                }
                if (isAstNode(node.left) && node.left.type === 'BooleanLiteral') {
                    return node.left.value ? [] : staticClassValues(node.right);
                }
            }
            if (node.operator === '??' && isAstNode(node.left) && node.left.type === 'StringLiteral') {
                return staticClassValues(node.left);
            }
            return [...staticClassValues(node.left), ...staticClassValues(node.right)];
        }
        if (node.type === 'TemplateLiteral') {
            const quasis = Array.isArray(node.quasis) ? node.quasis : [];
            const expressions = Array.isArray(node.expressions) ? node.expressions : [];
            const first = isAstNode(quasis[0]) ? quasis[0].value : undefined;
            if (!first || typeof first !== 'object' || !('cooked' in first) || typeof first.cooked !== 'string') return [];
            let values = [first.cooked];
            for (let i = 0; i < expressions.length; i++) {
                const quasi = quasis[i + 1];
                const part = isAstNode(quasi) ? quasi.value : undefined;
                if (!part || typeof part !== 'object' || !('cooked' in part) || typeof part.cooked !== 'string') return [];
                const suffix = part.cooked;
                values = joinValues(values, staticClassValues(expressions[i]))
                    .map((value) => value + suffix);
                if (!values.length) return [];
            }
            return values;
        }
        if (node.type === 'CallExpression' && isAstNode(node.callee)
            && node.callee.type === 'MemberExpression' && isAstNode(node.callee.property)
            && node.callee.property.name === 'join' && Array.isArray(node.arguments)
            && node.arguments.length === 1 && isAstNode(node.arguments[0])
            && node.arguments[0].type === 'StringLiteral' && node.arguments[0].value === ' ') {
            let array: unknown = node.callee.object;
            if (isAstNode(array) && array.type === 'CallExpression' && isAstNode(array.callee)
                && array.callee.type === 'MemberExpression' && isAstNode(array.callee.property)
                && array.callee.property.name === 'filter') {
                array = array.callee.object;
            }
            return isAstNode(array) && array.type === 'ArrayExpression' && Array.isArray(array.elements)
                ? array.elements.flatMap(staticClassValues) : [];
        }
        // Arbitrary functions can transform their string arguments before returning a class.
        return [];
    }

    function visit(node: unknown): void {
        if (Array.isArray(node)) {
            node.forEach(visit);
            return;
        }
        if (!isAstNode(node)) return;
        if (node.type === 'JSXAttribute' && isAstNode(node.name)
            && node.name.type === 'JSXIdentifier' && node.name.name === 'className') {
            for (const value of staticClassValues(node.value)) used.push(...value.split(/\s+/));
        }
        for (const [key, child] of Object.entries(node)) {
            if (!['loc', 'extra', 'comments', 'tokens', 'errors'].includes(key) && (Array.isArray(child) || isAstNode(child))) {
                visit(child);
            }
        }
    }

    visit(ast);
    return used.filter(Boolean);
}

function declaredUtilityClasses(css: string): string[] {
    return [...new Set(
        [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/^\s*\.([a-zA-Z][\w-]*)(?=\s*[,{\r\n:])/gm)].map((match) => match[1])
    )];
}

function findOrphanedUtilityClasses(css: string, usedTokens: Iterable<string>): string[] {
    const used = new Set(usedTokens);
    return declaredUtilityClasses(css).filter((className) => !used.has(className)).sort();
}

function findSmallNativeInputFontSizes(sourceText: string, fileName: string): string[] {
    const ast = parse(sourceText, { sourceType: 'unambiguous', plugins: ['typescript', 'jsx'] });
    const violations: string[] = [];

    function visit(node: unknown): void {
        if (Array.isArray(node)) {
            node.forEach(visit);
            return;
        }
        if (!isAstNode(node)) return;

        if (node.type === 'JSXOpeningElement') {
            const name = node.name;
            const element = isAstNode(name) && name.type === 'JSXIdentifier' ? name.name : null;
            if (element === 'input' || element === 'select' || element === 'textarea') {
                const attributes = Array.isArray(node.attributes) ? node.attributes : [];
                for (const attribute of attributes) {
                    if (!isAstNode(attribute) || attribute.type !== 'JSXAttribute'
                        || !isAstNode(attribute.name) || attribute.name.name !== 'style'
                        || !isAstNode(attribute.value) || attribute.value.type !== 'JSXExpressionContainer'
                        || !isAstNode(attribute.value.expression)
                        || attribute.value.expression.type !== 'ObjectExpression') continue;
                    const props = attribute.value.expression.properties;
                    for (const property of Array.isArray(props) ? props : []) {
                        if (!isAstNode(property) || property.type !== 'ObjectProperty'
                            || !isAstNode(property.key)
                            || !(property.key.name === 'fontSize' || property.key.value === 'fontSize')) continue;
                        const value = property.value;
                        if (!isAstNode(value)) continue;
                        let pixels: number | null = null;
                        if (value.type === 'NumericLiteral' && typeof value.value === 'number') {
                            pixels = value.value;
                        } else if (value.type === 'UnaryExpression' && value.operator === '-'
                            && isAstNode(value.argument) && value.argument.type === 'NumericLiteral'
                            && typeof value.argument.value === 'number') {
                            pixels = -value.argument.value;
                        } else if (value.type === 'StringLiteral' && typeof value.value === 'string') {
                            const match = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(px|rem)$/.exec(value.value.trim());
                            if (match) pixels = Number(match[1]) * (match[2] === 'rem' ? 16 : 1);
                        }
                        if (pixels !== null && pixels < 16) {
                            const line = (property.loc as { start?: { line?: number } } | undefined)?.start?.line ?? '?';
                            const literal = typeof value.start === 'number' && typeof value.end === 'number'
                                ? sourceText.slice(value.start, value.end) : '<static value>';
                            violations.push(fileName + ':' + line + ' ' + element + ' fontSize=' + literal);
                        }
                    }
                }
            }
        }

        for (const [key, child] of Object.entries(node)) {
            if (key !== 'loc' && key !== 'extra' && key !== 'comments' && key !== 'tokens'
                && key !== 'errors' && (Array.isArray(child) || isAstNode(child))) visit(child);
        }
    }

    visit(ast);
    return violations;
}

// These are source-level guards, not proof of browser layout. Actual geometry
// is covered by e2e/ui/challenger-chat20-browser-geometry.spec.ts.
describe('Viewport CSS and source conformance', () => {
    const cssPath = path.resolve(__dirname, '../../../src/styles/global.css');
    const globalCss = fs.readFileSync(cssPath, 'utf-8');

    describe('1. Global CSS Architecture & Root Overflow Defense', () => {
        it('1.1: #app-container clips horizontal overflow and stays centered at mobile and desktop widths', () => {
            // Find #app-container block in global.css
            const appContainerMatch = globalCss.match(/#app-container\s*\{([^}]+)\}/);
            expect(appContainerMatch, 'Must define #app-container block in global.css').not.toBeNull();
            
            const content = appContainerMatch![1];
            expect(content).toMatch(/max-width:\s*40rem/);
            expect(content).toMatch(/margin:\s*0\s+auto/);
            expect(content).toMatch(/overflow-x:\s*clip/);
            expect(content).toMatch(/position:\s*relative/);
            expect(content).toMatch(/min-height:\s*100vh/);
            expect(globalCss).toMatch(/@media\s*\(min-width:\s*48rem\)\s*\{\s*#app-container\s*\{\s*max-width:\s*48rem/);
            expect(globalCss).toMatch(/@media\s*\(min-width:\s*64rem\)\s*\{\s*#app-container\s*\{\s*max-width:\s*60rem/);
        });

        it('1.2: the rendered home grid uses shrinkable columns and a mobile single-column breakpoint', () => {
            const homeCss = fs.readFileSync(path.resolve(__dirname, '../../../src/components/Home/home.css'), 'utf8');
            const homeGrid = homeCss.match(/\.home-bento-grid\s*\{([^}]+)\}/);
            expect(homeGrid, 'Must define the home-bento-grid used by HomeView').not.toBeNull();
            expect(homeGrid![1]).toMatch(/display:\s*grid/);
            expect(homeGrid![1]).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);

            const mobile = homeCss.match(/@media\s*\(max-width:\s*30rem\)\s*\{\s*\.home-bento-grid\s*\{([^}]+)\}/);
            expect(mobile, 'Must collapse the actual home grid on narrow screens').not.toBeNull();
            expect(mobile![1]).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);

            const homeDashboard = fs.readFileSync(path.resolve(__dirname, '../../../src/components/Home/HomeDashboard.tsx'), 'utf8');
            expect(homeDashboard).toContain('className="home-bento-grid"');
            expect(homeDashboard).toContain("import './home.css'");
            for (const adapter of ['HomeView', 'KindeCandidateHome']) {
                const source = fs.readFileSync(path.resolve(__dirname, `../../../src/components/Home/${adapter}.tsx`), 'utf8');
                expect(source).toContain('<HomeDashboard');
            }
        });

        it('1.3: .section-divider and .section-divider-last are defined with proper border, padding and margin', () => {
            const dividerMatch = globalCss.match(/\.section-divider\s*\{([^}]+)\}/);
            expect(dividerMatch).not.toBeNull();
            const dividerProps = dividerMatch![1];
            expect(dividerProps).toMatch(/border-bottom:\s*1px\s+solid\s+var\(--glass-border\)/);
            expect(dividerProps).toMatch(/padding-bottom:\s*1\.5rem/);
            expect(dividerProps).toMatch(/margin-bottom:\s*1\.5rem/);

            const lastDividerMatch = globalCss.match(/\.section-divider-last\s*\{([^}]+)\}/);
            expect(lastDividerMatch).not.toBeNull();
            const lastProps = lastDividerMatch![1];
            expect(lastProps).toMatch(/padding-bottom:\s*1\.5rem/);
            expect(lastProps).toMatch(/margin-bottom:\s*1\.5rem/);
        });

        it('1.4: Universal utility flex classes enforce min-width: 0 to prevent flexbox mobile blowouts', () => {
            const flexClasses = ['.flex', '.flex-col', '.flex-between', '.flex-1', '.flex-2'];
            for (const cls of flexClasses) {
                const escaped = cls.replace('.', '\\.');
                const regex = new RegExp(`${escaped}\\s*\\{([^}]+)\\}`);
                const match = globalCss.match(regex);
                expect(match, `Utility class ${cls} must exist in global.css`).not.toBeNull();
                expect(match![1], `Utility class ${cls} must contain min-width: 0`).toMatch(/min-width:\s*0/);
            }
        });

        it('1.5: Input, select, and textarea rules enforce font-size: 16px !important for Safari iOS zoom defense', () => {
            const inputRules = [...globalCss.matchAll(/input,\s*select,\s*textarea\s*\{([^}]+)\}/g)];
            expect(inputRules.length).toBeGreaterThan(0);
            expect(inputRules.some(rule => /font-size:\s*16px\s*!important/.test(rule[1]))).toBe(true);
        });
    });

    /* =========================================================================
     * SECTION 2: ADVERSARIAL MULTI-ITEM FLEX ROWS & MIN-WIDTH: 0 VERIFICATION
     * ========================================================================= */
    describe('6. Comprehensive Repository-Wide Compliance Audit', () => {
        it('6.1: shared CSS utilities have declarations and JSX consumers', () => {
            const requiredUtilities = [
                '.border-t',
                '.p-4',
                '.p-8',
                '.p-12',
                '.pb-10',
                '.mt-15',
                '.mt-20',
                '.mb-15',
                '.gap-6',
                '.gap-10'
            ];

            const used = fs.globSync('src/**/*.tsx')
                .filter((file) => !/\.(?:test|spec)\.tsx$/.test(file))
                .flatMap((file) => collectJsxClassTokens(fs.readFileSync(file, 'utf8')));

            const css = fs.readFileSync(path.resolve(__dirname, '../../../src/styles/utilities.css'), 'utf8');
            const declared = new Set(declaredUtilityClasses(css));
            for (const util of requiredUtilities) {
                expect(declared.has(util.slice(1)), 'Missing active utility class ' + util + ' in utilities.css').toBe(true);
                expect(used.includes(util.slice(1)), 'Orphan utility ' + util + ': no JSX consumer').toBe(true);
            }

            expect(findOrphanedUtilityClasses(css, used)).toEqual([]);
        });

        it('6.1b: distinguishes p-10 from gap-10 and ignores commented-out JSX', () => {
            const css = '.p-10 { padding: .625rem; }\n.gap-10 { gap: .625rem; }';
            const markup = '<div className="gap-10" />;\n// <div className="p-10" />';
            expect(findOrphanedUtilityClasses(css, collectJsxClassTokens(markup))).toEqual(['p-10']);
            expect(findOrphanedUtilityClasses(css, collectJsxClassTokens('<div className="gap-10 p-10" />'))).toEqual([]);
        });

        it('6.1c: recognizes a class assembled by a JSX expression', () => {
            const markup = "<button className={'nav-item ' + (active ? 'active' : '')} />";
            expect(findOrphanedUtilityClasses('.nav-item { display: block; }', collectJsxClassTokens(markup))).toEqual([]);
        });

        it('6.1d: ignores CSS declarations in comments and class names used only as conditions', () => {
            const css = '/*\n.p-10 { padding: 1rem; }\n*/\n.gap-10 { gap: .625rem; }';
            const conditional = "<div className={mode === 'p-10' ? 'gap-10' : 'gap-10'} />";
            expect(findOrphanedUtilityClasses(css, collectJsxClassTokens(conditional))).toEqual([]);
            expect(declaredUtilityClasses(css)).toEqual(['gap-10']);

            const uncommented = '.p-10 { padding: 1rem; }\n.gap-10 { gap: .625rem; }';
            expect(findOrphanedUtilityClasses(uncommented, collectJsxClassTokens(conditional))).toEqual(['p-10']);
        });

        it('6.1e: does not count arguments, discarded expressions or partial names as CSS users', () => {
            const css = '.p-10 { padding: .625rem; }\n.gap-10 { gap: .625rem; }';
            const markup = [
                "<div className={'p-10' + '-disabled'} />",
                "<div className={computeClass('p-10')} />",
                "<div className={('p-10', 'gap-10')} />",
                "<div className={false ? 'p-10' : 'gap-10'} />",
            ].join(';\n');
            expect(findOrphanedUtilityClasses(css, collectJsxClassTokens(markup))).toEqual(['p-10']);
        });

        it('6.1f: recognizes whole utility tokens in conditional concatenation and joined arrays', () => {
            const css = '.nav-item { display: block; }\n.gap-10 { gap: .625rem; }';
            const markup = [
                "<button className={'nav-item ' + (active ? 'active' : '')} />",
                "<div className={['gap-10', active && 'selected'].filter(Boolean).join(' ')} />",
            ].join(';\n');
            expect(findOrphanedUtilityClasses(css, collectJsxClassTokens(markup))).toEqual([]);
        });

        it('6.1g: tracks class selectors with pseudo-classes but not commented rules', () => {
            const css = '/* .unused:hover { color: red; } */\n.gap-10:hover { gap: .625rem; }';
            expect(declaredUtilityClasses(css)).toEqual(['gap-10']);
        });

        it('6.2: refactored views retain visible section separation', () => {
            const filesToCheck = [
                'src/components/Settings/AccountSettingsTab.tsx',
                'src/components/Settings/PrivacySettingsTab.tsx',
                'src/components/Settings/ExportSettingsTab.tsx',
                'src/components/Settings/StorageDiagnostics.tsx',
                'src/components/Training/planning/TrainingPlanningOverview.tsx',
                'src/components/Training/TrainingSessionSetupView.tsx',
                'src/components/Nutrition/NutritionMealsForm.tsx',
                'src/components/Nutrition/NutritionFoodArchiveForm.tsx',
                'src/components/Data/DataMeasurements.tsx',
                'src/components/Data/DataSleep.tsx',
                'src/components/Data/DataBiometry.tsx',
                'src/components/Training/session/SessionExerciseCard.tsx'
            ];

            for (const relPath of filesToCheck) {
                const absPath = path.resolve(__dirname, '../../..', relPath);
                expect(fs.existsSync(absPath), `File ${relPath} must exist`).toBe(true);
                const fileContent = fs.readFileSync(absPath, 'utf-8');
                expect(
                    /section-divider|tracking-panel|settings-system-card|settings-detail-card|settings-detail-list|settings-toggle-card|planning-active-card|planning-cycle-archive/.test(fileContent),
                    `File ${relPath} should utilize a divider or panel surface`
                ).toBe(true);
            }
        });

        it('6.2a: both training planning controllers mount the shared overview', () => {
            for (const relPath of [
                'src/components/Training/planning/TrainingPlanning.tsx',
                'src/components/Training/KindeCandidateTrainingCycles.tsx',
            ]) {
                const source = fs.readFileSync(path.resolve(__dirname, '../../..', relPath), 'utf-8');
                expect(source, relPath).toMatch(/<TrainingPlanningOverview\s/);
            }
        });

        it('6.3: native form controls do not declare a static inline fontSize below 16px', () => {
            function walkDir(dir: string): string[] {
                return fs.readdirSync(dir).flatMap(entry => {
                    const file = path.join(dir, entry);
                    if (fs.statSync(file).isDirectory()) return walkDir(file);
                    return /\.tsx?$/.test(file) ? [file] : [];
                });
            }

            const violations = walkDir(path.resolve(__dirname, '../../../src/components'))
                .flatMap(file => findSmallNativeInputFontSizes(fs.readFileSync(file, 'utf-8'), file));
            expect(violations).toEqual([]);
        });

        it('6.4: detects numeric JSX fonts as well as px/rem strings without flagging safe sizes', () => {
            const jsx = [
                '<div>',
                '  <input style={{ fontSize: 12 }} />',
                '  <select style={{ fontSize: "15px" }} />',
                '  <textarea style={{ fontSize: "0.9rem" }} />',
                '  <input style={{ fontSize: "16px" }} />',
                '  <input style={{ fontSize: 1 }} />',
                '  <CustomInput style={{ fontSize: 12 }} />',
                '</div>',
            ].join('\n');
            expect(findSmallNativeInputFontSizes(jsx, 'fixture.tsx')).toHaveLength(4);
            expect(findSmallNativeInputFontSizes('<input style={{ fontSize: "1rem" }} />', 'safe.tsx')).toEqual([]);
        });
    });});
