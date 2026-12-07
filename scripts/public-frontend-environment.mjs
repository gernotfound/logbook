// Explicit values override .env as well as inherited shell settings in Vite.
// The public guest/Kinde build must never acquire a Firebase/Vercel transport.
export function withoutLegacyBackend(source) {
  return {
    ...source,
    VITE_FIREBASE_API_KEY: '',
    VITE_FIREBASE_AUTH_DOMAIN: '',
    VITE_FIREBASE_PROJECT_ID: '',
    VITE_FIREBASE_APP_ID: '',
    VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: '',
    VITE_ACCOUNT_DELETION_API_ORIGIN: '',
    VITE_ACCOUNT_INACTIVITY_TRACKING: 'false',
  };
}
