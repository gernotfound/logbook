import { lstatSync } from 'node:fs';
import { join } from 'node:path';

// The retired root api/ namespace is forbidden in full: even a symlinked
// directory can later become a deployment entrypoint without changing Git.
function pathEntryExists(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

export function inspectRetiredDeploymentSources(root = '.') {
  const findings = [];
  if (pathEntryExists(join(root, 'api'))) findings.push('retired root api/ namespace must not reappear');
  for (const name of ['.firebaserc', 'firebase.json', 'firebase.emulator.json']) {
    if (pathEntryExists(join(root, name))) findings.push('retired Firebase deployment file must not reappear: ' + name);
  }
  return findings;
}
