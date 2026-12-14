// Only an ordinary login/registration may carry a non-authorizing PWA destination.
// undefined rejects the request; null means the normal Home entry.
export function isKindeEntryShortcut(value) {
  return value === 'training' || value === 'nutrition';
}

export function readKindeEntryShortcut(url, hasGuestTransfer = false) {
  if (url.search === '') return null;
  if (hasGuestTransfer || (url.pathname !== '/api/auth/kinde/start'
    && url.pathname !== '/api/auth/kinde/register')) return undefined;
  if (url.search === '?tab=training') return 'training';
  if (url.search === '?tab=nutrition') return 'nutrition';
  return undefined;
}
