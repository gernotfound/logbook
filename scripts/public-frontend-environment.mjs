// Explicit values override .env as well as inherited shell settings in Vite.
// The public guest/Kinde build must never acquire a Firebase/Vercel transport.
export function withoutLegacyBackend(source) {
  return {
    ...source,
    VITE_ACCOUNT_DELETION_API_ORIGIN: '',
    VITE_ACCOUNT_INACTIVITY_TRACKING: 'false',
  };
}
