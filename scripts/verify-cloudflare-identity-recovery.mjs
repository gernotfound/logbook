import assert from 'node:assert/strict';

const PHASES = {
  inert: [],
  pinned: [],
  'auth-gate-only': ['auth-gate'],
  armed: ['auth-gate', 'kinde'],
};
const PIN = 'CF06_RECOVERY_GENERATION';
const FENCE = 'CF08_IDENTITY_RECOVERY_FENCE';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function expectedIdentityRecoveryBindings(expectation, role) {
  if (expectation === undefined) return [];
  const { phase, generation } = expectation;
  assert.ok(Object.hasOwn(PHASES, phase), 'unknown identity Recovery phase');
  if (phase === 'inert') {
    assert.ok(generation === undefined, 'inert identity Recovery must have no expected generation');
    return [];
  }
  // Match the runtime pin format. The expected value comes from independent
  // operational evidence, never from the Worker or the D1 being checked.
  assert.ok(typeof generation === 'string' && /^[1-9][0-9]{0,14}$/.test(generation)
    && String(Number(generation)) === generation, 'invalid expected identity Recovery generation');
  const expected = [[PIN, generation]];
  if (PHASES[phase].includes(role)) expected.push([FENCE, 'enabled']);
  return expected;
}

export function verifyIdentityRecoveryBindings(bindings, expected, worker) {
  for (const [name, text] of expected) {
    const binding = bindings.find(item => item.name === name);
    assert.ok(binding?.type === 'plain_text' && binding.text === text,
      worker + ': incorrect identity Recovery binding ' + name);
  }
}

async function activeDeployment(read) {
  const latest = (await read('/deployments'))?.deployments?.[0];
  const version = latest?.versions?.[0];
  assert.ok(UUID.test(latest?.id ?? '') && latest?.versions?.length === 1
    && version?.percentage === 100 && UUID.test(version?.version_id ?? ''),
  'identity Recovery readback requires one active Worker version at 100%');
  return { deployment: latest.id, version: version.version_id };
}

export async function readActiveIdentityBindings(read) {
  const before = await activeDeployment(read);
  const deployed = await read('/versions/' + before.version);
  assert.ok(deployed?.id === before.version && Array.isArray(deployed.resources?.bindings),
    'active identity Recovery Worker version bindings unavailable');
  const after = await activeDeployment(read);
  assert.deepEqual(after, before, 'identity Recovery Worker deployment changed during readback');
  return deployed.resources.bindings;
}
