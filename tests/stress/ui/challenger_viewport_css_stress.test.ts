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

// These read the source, they do not measure the page. Real geometry (320px and up, no
// sideways scrolling, notices above the navigation) is measured in a browser by e2e/ui and e2e/pwa.
describe('style rules that a browser test would not point at', () => {
    const src = (file: string) => fs.readFileSync(path.resolve(__dirname, '../../../src', file), 'utf-8');

    it('every shared utility class is used by some component', () => {
        const used = fs.globSync('src/**/*.tsx')
            .filter(file => !/\.(?:test|spec)\.tsx$/.test(file))
            .flatMap(file => collectJsxClassTokens(fs.readFileSync(file, 'utf8')));
        expect(used.length).toBeGreaterThan(0);
        expect(findOrphanedUtilityClasses(src('styles/utilities.css'), used)).toEqual([]);
    });

    it('form fields are at least 16px, or iPhones zoom the page when they are touched', () => {
        const css = src('styles/global.css');
        expect([...css.matchAll(/input,\s*select,\s*textarea\s*\{([^}]+)\}/g)]
            .some(rule => /font-size:\s*16px\s*!important/.test(rule[1]))).toBe(true);
        const violations = fs.globSync('src/components/**/*.{ts,tsx}')
            .flatMap(file => findSmallNativeInputFontSizes(fs.readFileSync(file, 'utf-8'), file));
        expect(violations).toEqual([]);
    });

    it('stacks saving notice, error notice, navigation, legal pages and dialogs in this order', () => {
        const css = src('styles/global.css');
        const layer = (text: string, pattern: RegExp) => Number(pattern.exec(text)?.[1]);
        const legal = ['PrivacyPolicy', 'TermsAndConditions'].map(page => layer(src(`pages/${page}.tsx`), /zIndex:\s*(\d+)/));
        const layers = [
            layer(css, /\.sync-indicator\s*\{[^}]*z-index:\s*(\d+)/),
            layer(css, /\.sync-error-toast\s*\{[^}]*z-index:\s*(\d+)/),
            layer(css, /\.bottom-nav\s*\{[^}]*z-index:\s*(\d+)/),
            Math.min(...legal), layer(src('components/UI/GlobalDialog.tsx'), /zIndex:\s*(\d+)/),
        ];
        expect(layers.every(Number.isFinite)).toBe(true);
        layers.slice(1).forEach((value, index) => expect(value).toBeGreaterThan(layers[index]));
        expect(layers.at(-1)).toBeGreaterThan(Math.max(...legal));
        expect(css).toMatch(/\.sync-indicator\s*\{[^}]*pointer-events:\s*none/);
    });

    describe('the checks above', () => {
        it('distinguishes p-10 from gap-10 and ignores commented-out JSX', () => {
            const css = '.p-10 { padding: .625rem; }\n.gap-10 { gap: .625rem; }';
            const markup = '<div className="gap-10" />;\n// <div className="p-10" />';
            expect(findOrphanedUtilityClasses(css, collectJsxClassTokens(markup))).toEqual(['p-10']);
            expect(findOrphanedUtilityClasses(css, collectJsxClassTokens('<div className="gap-10 p-10" />'))).toEqual([]);
        });

        it('recognizes a class assembled by a JSX expression', () => {
            const markup = "<button className={'nav-item ' + (active ? 'active' : '')} />";
            expect(findOrphanedUtilityClasses('.nav-item { display: block; }', collectJsxClassTokens(markup))).toEqual([]);
        });

        it('ignores CSS declarations in comments and class names used only as conditions', () => {
            const css = '/*\n.p-10 { padding: 1rem; }\n*/\n.gap-10 { gap: .625rem; }';
            const conditional = "<div className={mode === 'p-10' ? 'gap-10' : 'gap-10'} />";
            expect(findOrphanedUtilityClasses(css, collectJsxClassTokens(conditional))).toEqual([]);
            expect(declaredUtilityClasses(css)).toEqual(['gap-10']);

            const uncommented = '.p-10 { padding: 1rem; }\n.gap-10 { gap: .625rem; }';
            expect(findOrphanedUtilityClasses(uncommented, collectJsxClassTokens(conditional))).toEqual(['p-10']);
        });

        it('does not count arguments, discarded expressions or partial names as CSS users', () => {
            const css = '.p-10 { padding: .625rem; }\n.gap-10 { gap: .625rem; }';
            const markup = [
                "<div className={'p-10' + '-disabled'} />",
                "<div className={computeClass('p-10')} />",
                "<div className={('p-10', 'gap-10')} />",
                "<div className={false ? 'p-10' : 'gap-10'} />",
            ].join(';\n');
            expect(findOrphanedUtilityClasses(css, collectJsxClassTokens(markup))).toEqual(['p-10']);
        });

        it('recognizes whole utility tokens in conditional concatenation and joined arrays', () => {
            const css = '.nav-item { display: block; }\n.gap-10 { gap: .625rem; }';
            const markup = [
                "<button className={'nav-item ' + (active ? 'active' : '')} />",
                "<div className={['gap-10', active && 'selected'].filter(Boolean).join(' ')} />",
            ].join(';\n');
            expect(findOrphanedUtilityClasses(css, collectJsxClassTokens(markup))).toEqual([]);
        });

        it('tracks class selectors with pseudo-classes but not commented rules', () => {
            const css = '/* .unused:hover { color: red; } */\n.gap-10:hover { gap: .625rem; }';
            expect(declaredUtilityClasses(css)).toEqual(['gap-10']);
        });

        it('detects numeric JSX fonts as well as px/rem strings without flagging safe sizes', () => {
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
    });
});
