// Only an ordinary login/registration may carry a non-authorizing PWA destination.
// undefined rejects the request; null means the normal Home entry.
export function isKindeEntryShortcut(value) {
  return value === 'training' || value === 'nutrition';
}

/** A login that must not silently reuse the identity Kinde still remembers. */
export function isKindeAccountChoice(url) {
  return url.pathname === '/api/auth/kinde/start' && url.search === '?account=other';
}

export function readKindeEntryShortcut(url, hasGuestTransfer = false) {
  if (url.search === '') return null;
  if (hasGuestTransfer || (url.pathname !== '/api/auth/kinde/start'
    && url.pathname !== '/api/auth/kinde/register')) return undefined;
  if (isKindeAccountChoice(url)) return null;
  if (url.search === '?tab=training') return 'training';
  if (url.search === '?tab=nutrition') return 'nutrition';
  return undefined;
}
