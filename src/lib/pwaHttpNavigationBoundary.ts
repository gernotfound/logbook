// API and OAuth redirects must reach their trusted HTTP handlers, never the
// offline app shell. Otherwise a controlled PWA could swallow a signed code
// callback or turn a backend failure into a false successful page load.
export const AUTH_HTTP_NAVIGATION_DENYLIST = /^\/(?:api\/auth|v1)(?:\/|$)/;

// Well-known URIs (security.txt) are standalone documents or genuine 404s: an
// installed PWA must show the server response, never the app shell.
export const WELL_KNOWN_NAVIGATION_DENYLIST = /^\/\.well-known(?:\/|\?|$)/;

// Retired diagnostic URLs must never turn into the app shell, even when an
// installed PWA intercepts a bookmark or a navigation with a query string.
export const RETIRED_DIAGNOSTIC_NAVIGATION_DENYLIST = /^\/verifica-accesso(?:\/|\?|\.html|\.js|$)/;
