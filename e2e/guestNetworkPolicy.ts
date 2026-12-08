// Guest health consent and the offline archive must not call any private API.
// Observe the complete origin, not merely a list of known Firebase hostnames.
export function forbiddenGuestRequest(rawUrl: string, appOrigin: string): boolean {
  const url = new URL(rawUrl);
  return url.origin !== appOrigin
    || /^\/(?:api|v1|__\/auth)(?:\/|$)/.test(url.pathname)
    || /^\/assets\/firebase-[^/]+\.js$/.test(url.pathname)
    || url.pathname.startsWith('/src/lib/firebase')
    || url.pathname.startsWith('/src/lib/appCheck');
}

// Never include OAuth query parameters or cookies in test diagnostics.
export function requestDestination(rawUrl: string): string {
  const url = new URL(rawUrl);
  return url.origin + url.pathname;
}
