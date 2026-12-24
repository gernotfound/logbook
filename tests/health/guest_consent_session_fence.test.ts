import { expect, it } from 'vitest';
import { captureSessionForOwner, isCurrentSession } from '../../src/lib/sync/session';

it('invalidates an in-flight guest session when another tab records withdrawal', () => {
  const old = captureSessionForOwner('guest');
  expect(isCurrentSession(old)).toBe(true);
  localStorage.setItem('logbook:v2:guest:health-consent-withdrawal', 'withdrawn');
  expect(isCurrentSession(old)).toBe(false);
});
