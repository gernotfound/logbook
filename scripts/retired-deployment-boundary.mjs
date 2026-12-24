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
  return pathEntryExists(join(root, 'api')) ? ['retired root api/ namespace must not reappear'] : [];
}
