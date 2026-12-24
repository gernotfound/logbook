import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// This is a boundary check, not a substitute for Account's provider policy.
function sourcesUnder(directory: string): string[] {
  const paths: string[] = [];
  for (const item of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, item.name);
    if (item.isDirectory()) paths.push(...sourcesUnder(path));
    else if (item.isFile() && /\.[cm]?[jt]sx?$/.test(path) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(path)) {
      paths.push(path);
    }
  }
  return paths;
}

describe('Account account deletion provider boundary', () => {
  it('keeps the client free of direct Account account deletion SDK and REST calls', () => {
    for (const path of sourcesUnder(join(process.cwd(), 'src'))) {
      const source = readFileSync(path, 'utf8');
      expect(source, path).not.toMatch(/\bdeleteUser\b|\bdeleteUsers\b|accounts:delete\b|accounts\/delete\b/);
    }
  });
});
