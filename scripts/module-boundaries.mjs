import { parseAst } from 'vite';
import path from 'node:path';

const UI = /^src\/(?:components|hooks|contexts|views|pages)\//;
const BELOW_UI = /^src\/(?:lib|store)\//;
const PURE = /^src\/lib\/(?:calc|nutrition|schemas|utils|constants)\//;
const IMPURE_MODULE = /^src\/(?:store|lib\/(?:sync|auth|db))\//;
const IMPURE_PACKAGE = /^(?:react|react-dom|zustand)(?:\/|$)/;

// The vault unlock prompt is rendered before the React application exists.
const ALLOWED_UI_IMPORTS = new Map([
  ['src/lib/sync/SecureVaultPrompt.tsx', 'src/hooks/useScrollLock.ts'],
]);

function readImports(file, source) {
  const imports = [];
  const add = (node, typeOnly, dynamic = false) => {
    if (node?.type === 'Literal' && typeof node.value === 'string') {
      imports.push({ specifier: node.value, typeOnly, dynamic });
    }
  };
  const visit = node => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'ImportDeclaration') {
      add(node.source, node.importKind === 'type' || (node.specifiers.length > 0
        && node.specifiers.every(item => item.importKind === 'type')));
    } else if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') {
      add(node.source, node.exportKind === 'type');
    } else if (node.type === 'ImportExpression') add(node.source, false, true);
    Object.values(node).forEach(value => { if (value && typeof value === 'object') visit(value); });
  };
  visit(parseAst(source, { lang: file.endsWith('x') ? 'tsx' : 'ts' }).body);
  return imports;
}

/** @param {Map<string, string>} sources production files by repository path */
export function findModuleBoundaryViolations(sources) {
  const violations = [];
  const runtimeGraph = new Map();
  for (const [file, source] of sources) {
    const edges = new Set();
    runtimeGraph.set(file, edges);
    for (const { specifier, typeOnly, dynamic } of readImports(file, source)) {
      if (!specifier.startsWith('.')) {
        if (PURE.test(file) && !typeOnly && IMPURE_PACKAGE.test(specifier)) {
          violations.push(`${file}: pure module depends on ${specifier}`);
        }
        continue;
      }
      const base = path.posix.join(path.posix.dirname(file), specifier);
      const target = ['', '.ts', '.tsx', '/index.ts', '/index.tsx']
        .map(suffix => base + suffix).find(candidate => sources.has(candidate)) ?? base;
      if (BELOW_UI.test(file) && UI.test(target) && ALLOWED_UI_IMPORTS.get(file) !== target) {
        violations.push(`${file}: logic depends on UI module ${target}`);
      }
      if (PURE.test(file) && !typeOnly && IMPURE_MODULE.test(target)) {
        violations.push(`${file}: pure module depends on ${target}`);
      }
      if (!typeOnly && !dynamic && sources.has(target)) edges.add(target);
    }
  }

  const done = new Set();
  const walk = (file, trail) => {
    const start = trail.indexOf(file);
    if (start !== -1) {
      violations.push(`Runtime import cycle: ${[...trail.slice(start), file].join(' -> ')}`);
      return;
    }
    if (done.has(file)) return;
    for (const next of runtimeGraph.get(file)) walk(next, [...trail, file]);
    done.add(file);
  };
  for (const file of runtimeGraph.keys()) walk(file, []);
  return violations;
}
