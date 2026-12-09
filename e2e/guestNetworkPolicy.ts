// Once guest mode is active, even a same-origin private API request is a
// regression. Apply the same boundary to offline and suspended-health tests.
export function forbiddenGuestRequest(rawUrl: string, appOrigin: string): boolean {
  const url = new URL(rawUrl);
  return url.origin !== appOrigin
    || /^\/(?:api|v1|__\/auth)(?:\/|$)/.test(url.pathname)
    || /^\/assets\/firebase-[^/]+\.js$/.test(url.pathname)
    || url.pathname.startsWith('/src/lib/firebase')
    || url.pathname.startsWith('/src/lib/appCheck')
    || url.pathname.startsWith('/tests/fixtures/firebaseReplica/');
}

// Never disclose OAuth query parameters in diagnostics.
export function requestDestination(rawUrl: string): string {
  const url = new URL(rawUrl);
  return url.origin + url.pathname;
}
