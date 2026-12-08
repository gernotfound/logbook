import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// A deleted provider has no deployment configuration to maintain. New
// entrypoints must fail CI rather than reviving a retired backend.
export const retiredDeploymentFiles = Object.freeze([
  'vercel.json',
  'scripts/prepare-vercel-backend-static.mjs',
  'scripts/vercel-ignore-build.mjs',
  'scripts/vercel-ignore-build-regressions.mjs',
  'scripts/check-m7-native-vercel.mjs',
]);

export function validateRetiredDeploymentSources(presentFiles = [], apiEntries = []) {
  const failures = [];
  for (const path of retiredDeploymentFiles) {
    if (presentFiles.includes(path)) failures.push('retired deployment source restored: ' + path);
  }
  if (apiEntries.some(name => /\.[cm]?[jt]sx?$/.test(name))) {
    failures.push('retired api/ Functions must not be reintroduced');
  }
  return failures;
}

export function inspectRetiredDeploymentSources(root = '.') {
  const present = retiredDeploymentFiles.filter(path => existsSync(join(root, path)));
  const apiDir = join(root, 'api');
  const apiEntries = existsSync(apiDir) ? readdirSync(apiDir, { recursive: true }) : [];
  return validateRetiredDeploymentSources(present, apiEntries);
}
