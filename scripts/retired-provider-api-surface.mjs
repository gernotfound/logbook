import { existsSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';

// Visit nested routes too: a new api/health/handler.ts must never bypass the
// absent-Vercel boundary merely because api/ itself contains only directories.
export function listRetiredApiEntries(root = 'api') {
  if (!existsSync(root)) return [];
  const result = [];
  const walk = (directory, prefix) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = posix.join(prefix, entry.name);
      if (entry.isDirectory()) walk(join(directory, entry.name), path);
      else if (entry.isSymbolicLink()) result.push('@symlink:' + path);
      else if (entry.isFile()) result.push(path);
    }
  };
  walk(root, '');
  return result.sort();
}
