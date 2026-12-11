// Temporary registration control for a separately authorized C6 window.
// The approved address is supplied as a secret in the Kinde environment.
export const workflowSettings = {
  id: 'thelogbook-c6-registration',
  name: 'TheLogBook C6 test registration',
  trigger: 'user:pre_registration',
  failurePolicy: { action: 'stop' },
  bindings: { 'kinde.env': {}, 'kinde.auth': {} },
};

const CONFIG_KEY = 'THELOGBOOK_C6_REGISTRATION_EMAIL';

function canonicalEmail(value) {
  return typeof value === 'string' && value.length <= 254
    && /^[^\s@,;\p{C}]+@[^\s@,;\p{C}]+$/u.test(value)
    ? value.toLowerCase() : null;
}

export default async function Workflow(event) {
  const { env, auth } = globalThis.kinde ?? {};
  if (typeof env?.getEnvironmentVariable !== 'function' || typeof auth?.denyAccess !== 'function') {
    throw new Error('registration-policy-unavailable');
  }

  const configured = env.getEnvironmentVariable(CONFIG_KEY);
  const approvedEmail = configured?.isSecret === true ? canonicalEmail(configured.value) : null;
  const registeringEmail = canonicalEmail(event?.context?.user?.email);
  if (!approvedEmail || registeringEmail !== approvedEmail) {
    auth.denyAccess('Registrazione non disponibile.');
  }
}
