import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Exact release tags observed on GitHub for the commits pinned in this
// repository. A floating major comment is not enough: setup-node v7 moved
// away from the pinned v7.1.0 commit.
export const reviewedActionPins = Object.freeze({
  'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1': 'v7.0.1',
  'actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1': 'v7.1.0',
  'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9': 'v7.0.2',
  'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333': 'v8.0.2',
  'github/codeql-action/init@536ab0cf61cdc964bbc218ac93b5274e7c297b2c': 'v4',
  'github/codeql-action/analyze@536ab0cf61cdc964bbc218ac93b5274e7c297b2c': 'v4',
});

const USES = /^\s*uses:\s*([^\s#]+)(?:\s+#\s+(\S+))?\s*$/;

export function checkGithubActionPins(workflows) {
  const failures = [];
  for (const [file, source] of Object.entries(workflows)) {
    for (const [index, line] of source.split('\n').entries()) {
      if (!/^\s*uses:\s*/.test(line)) continue;
      const match = line.match(USES);
      if (!match) {
        failures.push(file + ':' + (index + 1) + ': unreadable action pin');
        continue;
      }
      const [, action, annotation] = match;
      if (!/@[0-9a-f]{40}$/.test(action)) {
        failures.push(file + ':' + (index + 1) + ': action is not pinned to a commit SHA');
        continue;
      }
      const expected = reviewedActionPins[action];
      if (!expected) {
        failures.push(file + ':' + (index + 1) + ': unreviewed action pin ' + action);
        continue;
      }
      if (annotation !== expected) {
        failures.push(file + ':' + (index + 1) + ': annotation ' + (annotation ?? '(missing)')
          + ' does not match pinned ' + expected);
      }
    }
  }
  return failures;
}

export function readWorkflowSources(directory = '.github/workflows') {
  return Object.fromEntries(readdirSync(directory)
    .filter(name => /\.ya?ml$/.test(name))
    .map(name => [directory + '/' + name, readFileSync(directory + '/' + name, 'utf8')]));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const failures = checkGithubActionPins(readWorkflowSources());
  if (failures.length) {
    console.error('GitHub Action pin review required:\n' + failures.map(issue => '- ' + issue).join('\n'));
    process.exitCode = 1;
  } else {
    console.log('GitHub Action annotations match the pinned commit SHAs.');
  }
}
