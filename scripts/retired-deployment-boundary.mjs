import { lstatSync } from 'node:fs';
import { join } from 'node:path';

// The retired root api/ namespace is forbidden in full: even a symlinked
// directory can later become a deployment entrypoint without changing Git.
export const retiredDeploymentFiles = Object.freeze([
  'vercel.json',
  'scripts/prepare-vercel-backend-static.mjs',
  'scripts/vercel-ignore-build.mjs',
  'scripts/check-m7-native-vercel.mjs',
  'scripts/vercel-ignore-build-regressions.mjs',
]);

function pathEntryExists(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

export function validateRetiredDeploymentSources(presentFiles = [], apiEntries = []) {
  const failures = [];
  for (const path of retiredDeploymentFiles) {
    if (presentFiles.includes(path)) failures.push('retired deployment source restored: ' + path);
  }
  if (apiEntries.length) failures.push('retired root api/ namespace must not reappear');
  return failures;
}

export function inspectRetiredDeploymentSources(root = '.') {
  const present = retiredDeploymentFiles.filter(path => pathEntryExists(join(root, path)));
  const apiEntries = pathEntryExists(join(root, 'api')) ? ['api/'] : [];
  return validateRetiredDeploymentSources(present, apiEntries);
}
