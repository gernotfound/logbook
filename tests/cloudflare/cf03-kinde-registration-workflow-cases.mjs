import assert from 'node:assert/strict';
import test from 'node:test';
import Workflow, { workflowSettings } from '../../kindeSrc/environment/workflows/thelogbookC6Registration/Workflow.js';

const testEmail = 'fresh-test@example.invalid';
const approved = { isSecret: true, value: testEmail };

async function invoke(event, config) {
  const previous = globalThis.kinde;
  const denials = [];
  globalThis.kinde = {
    env: { getEnvironmentVariable(key) {
      assert.equal(key, 'THELOGBOOK_C6_REGISTRATION_EMAIL');
      return config;
    } },
    auth: { denyAccess(message) { denials.push(message); } },
  };
  try {
    await Workflow(event);
    return denials;
  } finally {
    if (previous === undefined) delete globalThis.kinde;
    else globalThis.kinde = previous;
  }
}

function registration(email) {
  return { context: { user: { email } } };
}

void test('C6 registration uses the native Kinde trigger and a fail-closed configuration', () => {
  assert.equal(workflowSettings.trigger, 'user:pre_registration');
  assert.deepEqual(workflowSettings.failurePolicy, { action: 'stop' });
  assert.deepEqual(workflowSettings.bindings, { 'kinde.env': {}, 'kinde.auth': {} });
});

void test('C6 registration admits only the configured identity from the provider event', async () => {
  assert.deepEqual(await invoke(registration(testEmail), approved), []);
  assert.deepEqual(await invoke(registration('Fresh-Test@EXAMPLE.INVALID'), approved), []);
  for (const event of [registration('other@example.invalid'), registration('fresh-test+alias@example.invalid'),
    registration(' ' + testEmail), registration(''), undefined,
    { ...registration('other@example.invalid'), request: { authUrlParams: { loginHint: testEmail } } }]) {
    assert.deepEqual(await invoke(event, approved), ['Registrazione non disponibile.']);
  }
});

void test('C6 registration denies absent, public or malformed configuration', async () => {
  for (const config of [undefined, { isSecret: false, value: testEmail },
    { isSecret: true, value: '' }, { isSecret: true, value: 'fresh-test@example.invalid,other@example.invalid' }]) {
    assert.deepEqual(await invoke(registration(testEmail), config), ['Registrazione non disponibile.']);
  }
  const previous = globalThis.kinde;
  try {
    delete globalThis.kinde;
    await assert.rejects(Workflow(registration(testEmail)), /registration-policy-unavailable/);
  } finally {
    if (previous !== undefined) globalThis.kinde = previous;
  }
});
