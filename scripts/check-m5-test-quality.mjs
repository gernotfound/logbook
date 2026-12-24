import fs from 'node:fs';
import path from 'node:path';
import { findDisabledTests } from './test-declaration-check.mjs';

const fixedFiles = [
  'tests/account/auth/kinde_session_runtime_boundary.test.tsx',
  'tests/account/guest/kinde_first_guest_provider.test.tsx',
  'tests/account/guest/guest_login_session_fence.test.tsx',
  'tests/catalog/catalog_resolution_pipeline.test.ts',
  'tests/hardening/nutrition_guest_flow.test.tsx',
];
const testFilePattern = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

function collectTests(directory) {
  if (!fs.existsSync(directory)) return [];
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...collectTests(fullPath));
    else if (testFilePattern.test(entry.name)) files.push(fullPath);
  }
  return files;
}

const files = [...new Set([...fixedFiles, ...collectTests('tests/hardening')])].sort();
const forbidden = [
  { label: 'tautology expect(true).toBe(true)', pattern: /expect\s*\(\s*true\s*\)\s*\.\s*toBe\s*\(\s*true\s*\)/g },
  { label: 'tautology expect(false).toBe(false)', pattern: /expect\s*\(\s*false\s*\)\s*\.\s*toBe\s*\(\s*false\s*\)/g },
  { label: 'placeholder marker', pattern: /\b(?:TODO|FIXME|placeholder)\b/gi },
];

const failures = [];

for (const file of files) {
  if (!fs.existsSync(file)) {
    failures.push(`${file}: file normativo M5 mancante`);
    continue;
  }

  const content = fs.readFileSync(file, 'utf8');
  for (const finding of findDisabledTests(content, file)) {
    failures.push(`${file}:${finding.line}: ${finding.label}: ${finding.expression}`);
  }
  const lines = content.split(/\r?\n/);

  for (const { label, pattern } of forbidden) {
    lines.forEach((line, index) => {
      pattern.lastIndex = 0;
      if (pattern.test(line)) failures.push(`${file}:${index + 1}: ${label}: ${line.trim()}`);
    });
  }
}

if (failures.length) {
  console.error('M5 test-quality gate failed:');
  failures.forEach(failure => console.error(`- ${failure}`));
  process.exit(1);
}

console.log(`M5 test-quality gate passed for ${files.length} normative files.`);
