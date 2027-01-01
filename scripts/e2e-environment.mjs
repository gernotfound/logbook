// Keep the built PWA realistic while making accidental Production egress impossible.
// Vite loads .env files by default; the E2E runner also disables that load.
import { withoutLegacyBackend } from './public-frontend-environment.mjs';

/** Apply the isolated E2E environment to the current process before Vite runs. */
export function applyIsolatedE2eEnvironment(target = process.env) {
  const safeEnvironment = createIsolatedE2eEnvironment(target);
  for (const key of Object.keys(target)) {
    if (!(key in safeEnvironment)) delete target[key];
  }
  Object.assign(target, safeEnvironment);
  return safeEnvironment;
}

/** @param {Record<string, string | undefined>} source */
export function createIsolatedE2eEnvironment(source) {
  const isolated = {};
  for (const [key, value] of Object.entries(source)) {
    if (/^(VITE_|LOGBOOK_E2E_)/.test(key)) continue;
    // The shared filter below owns provider credentials and retired origins.
    if ([
      'CLOUDFLARE_APP_ORIGIN', 'LOGBOOK_TEST_URL',
    ].includes(key)) continue;
    if (value !== undefined) isolated[key] = value;
  }
  return withoutLegacyBackend(isolated);
}

/** @param {string} value */
export function assertLoopbackE2eUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('E2E base URL non valido.');
  }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1'
    || !url.port || url.pathname !== '/' || url.search || url.hash
    || url.username || url.password) {
    throw new Error('E2E base URL deve essere http://127.0.0.1:<porta>/ (mai Production).');
  }
  return url.origin;
}
