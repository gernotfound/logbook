import { describe, expect, it } from 'vitest';
import { AUTH_HTTP_NAVIGATION_DENYLIST, RETIRED_DIAGNOSTIC_NAVIGATION_DENYLIST, WELL_KNOWN_NAVIGATION_DENYLIST } from '../../src/lib/pwaHttpNavigationBoundary';

describe('PWA trusted HTTP navigation boundary', () => {
  it('does not swallow an OAuth callback or API request under a controlled service worker', () => {
    for (const path of [
      '/api/auth/kinde/callback?code=synthetic&state=synthetic',
      '/api/auth/kinde/start',
      '/api/auth/session',
      '/api/auth/logout',
      '/api/auth',
      '/v1/sync/read',
      '/v1/consent/initial',
      '/v1/auth/logout',
      '/v1',
    ]) {
      const url = new URL(path, 'https://candidate.invalid');
      expect(AUTH_HTTP_NAVIGATION_DENYLIST.test(url.pathname), path).toBe(true);
    }
  });

  it('preserves PWA app-shell shortcuts and unrelated or similarly named paths', () => {
    for (const path of [
      '/', '/?tab=training', '/index.html', '/about', '/privacy', '/terms',
      '/api/other', '/api/authentication', '/v10/example',
      '/training', '/settings',
    ]) {
      const url = new URL(path, 'https://candidate.invalid');
      expect(AUTH_HTTP_NAVIGATION_DENYLIST.test(url.pathname), path).toBe(false);
    }
  });


});

describe('well-known URI navigation', () => {
    it('serves security.txt from the network without swallowing app-shell routes', () => {
        for (const path of ['/.well-known/security.txt', '/.well-known/security.txt?v=1', '/.well-known/unknown', '/.well-known']) {
            expect(WELL_KNOWN_NAVIGATION_DENYLIST.test(path), path).toBe(true);
        }
        for (const path of ['/', '/?tab=training', '/well-known/security.txt', '/.well-known-other', '/?next=/.well-known/security.txt']) {
            expect(WELL_KNOWN_NAVIGATION_DENYLIST.test(path), path).toBe(false);
        }
    });
});

describe('retired public diagnostic navigation', () => {
    it('never sends former diagnostic bookmarks or module URLs to the app shell', () => {
        for (const path of ['/verifica-accesso', '/verifica-accesso/', '/verifica-accesso.html',
            '/verifica-accesso.js', '/verifica-accesso?debug=1', '/verifica-accesso.html?v=1']) {
            expect(RETIRED_DIAGNOSTIC_NAVIGATION_DENYLIST.test(path)).toBe(true);
        }
        for (const path of ['/', '/?tab=training', '/?tab=nutrition', '/privacy']) {
            expect(RETIRED_DIAGNOSTIC_NAVIGATION_DENYLIST.test(path)).toBe(false);
        }
    });
});
