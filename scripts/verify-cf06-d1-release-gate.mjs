import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { verifyCompletedMainRelease } from './cloudflare-private-deploy-plan.mjs';

export async function verifyCf06D1Release({ repository, sha, event, ref, workflowSha,
  localSha, remoteSha, verifyGate = verifyCompletedMainRelease }) {
  assert.equal(repository, 'gernotfound/logbook', 'Unexpected GitHub repository');
  assert.equal(event, 'workflow_dispatch', 'Migration must be manually dispatched');
  assert.equal(ref, 'refs/heads/main', 'Migration must start from main');
  assert.match(sha ?? '', /^[0-9a-f]{40}$/, 'Expected SHA must be a full commit');
  assert.equal(workflowSha, sha, 'Workflow event SHA differs from approved SHA');
  assert.equal(localSha, sha, 'Checkout differs from approved SHA');
  assert.equal(remoteSha, sha, 'Main moved: migration lease expired');
  await verifyGate({ repository, sha, eventName: 'workflow_dispatch' });
}

if (process.argv[1]?.endsWith('/verify-cf06-d1-release-gate.mjs')) {
  try {
    const remoteSha = execFileSync('git', ['ls-remote', '--exit-code', 'origin', 'refs/heads/main'],
      { encoding: 'utf8' }).trim().split(/\s+/)[0];
    await verifyCf06D1Release({
      repository: process.env.GITHUB_REPOSITORY,
      sha: process.env.EXPECTED_SHA,
      event: process.env.GITHUB_EVENT_NAME,
      ref: process.env.GITHUB_REF,
      workflowSha: process.env.GITHUB_SHA,
      localSha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      remoteSha,
    });
    console.log('Exact-current-main release gate and CodeQL verified');
  } catch (error) {
    console.error('CF-06 Production D1 release gate stopped: ' + error.message);
    process.exitCode = 1;
  }
}
