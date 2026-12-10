// Only public guest/Kinde configuration may enter a Cloudflare asset build.
// Strip inherited legacy env first; the explicit sentinels also prevent a
// future import from falling back to Firebase or Vercel credentials.
const legacyEnvironment = /^(?:VITE_(?:FIREBASE_|RECAPTCHA_|VERCEL_|ACCOUNT_(?:DELETION_|INACTIVITY_))|FIREBASE_ADMIN_|FIREBASE_HOSTING_DEPLOY$|GCLOUD_PROJECT$|GOOGLE_CLOUD_PROJECT$|VERCEL_|CRON_SECRET$|PUBLIC_(?:APP_ORIGIN|CANDIDATE_APP_ORIGIN)$|GOOGLE_APPLICATION_CREDENTIALS$|FIREBASE_CONFIG$)/;

export function withoutLegacyBackend(source) {
  const clean = Object.fromEntries(
    Object.entries(source).filter(([key]) => !legacyEnvironment.test(key)),
  );
  return {
    ...clean,
    VITE_FIREBASE_API_KEY: '',
    VITE_FIREBASE_AUTH_DOMAIN: '',
    VITE_FIREBASE_PROJECT_ID: '',
    VITE_FIREBASE_APP_ID: '',
    VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: '',
    VITE_ACCOUNT_DELETION_API_ORIGIN: '',
    VITE_ACCOUNT_INACTIVITY_TRACKING: 'false',
  };
}
