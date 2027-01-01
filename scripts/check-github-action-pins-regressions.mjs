import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkGithubActionPins, readWorkflowSources, reviewedActionPins } from './check-github-action-pins.mjs';

void test('current workflows annotate every pinned action with its exact release tag', () => {
  assert.deepEqual(checkGithubActionPins(readWorkflowSources()), []);
  assert.equal(reviewedActionPins['actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1'], 'v7.1.0');
});

void test('rejects a floating major comment that no longer names the pinned commit', () => {
  const source = '        uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7\n';
  assert.match(checkGithubActionPins({ 'workflow.yml': source }).join('\n'), /does not match pinned v7\.1\.0/);
});

void test('rejects an unpinned or unreviewed action', () => {
  assert.match(checkGithubActionPins({
    'workflow.yml': '        uses: actions/checkout@v7\n',
  }).join('\n'), /not pinned to a commit SHA/);
  assert.match(checkGithubActionPins({
    'workflow.yml': '        uses: actions/checkout@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa # v7.0.1\n',
  }).join('\n'), /unreviewed action pin/);
});
