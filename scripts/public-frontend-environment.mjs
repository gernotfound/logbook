// Only public guest/Kinde configuration may enter a Cloudflare asset build.
const privateBuildEnvironment = /^(?:VITE_(?:RECAPTCHA_|ACCOUNT_(?:DELETION_|INACTIVITY_))|GCLOUD_PROJECT$|GOOGLE_CLOUD_PROJECT$|CRON_SECRET$|PUBLIC_(?:APP_ORIGIN|CANDIDATE_APP_ORIGIN)$|GOOGLE_APPLICATION_CREDENTIALS$)/;

export function withoutLegacyBackend(source) {
  const clean = Object.fromEntries(
    Object.entries(source).filter(([key]) => !privateBuildEnvironment.test(key)),
  );
  return {
    ...clean,
    VITE_RECAPTCHA_ENTERPRISE_SITE_KEY: '',
    VITE_ACCOUNT_DELETION_API_ORIGIN: '',
    VITE_ACCOUNT_INACTIVITY_TRACKING: 'false',
  };
}
