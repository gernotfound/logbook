import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createElement } from 'react';

vi.mock('../../../src/lib/firebase', () => {
  throw new Error('Guest consent imported Firebase');
});
vi.mock('../../../src/lib/healthConsentFirebaseTransport', () => {
  throw new Error('Guest consent imported the legacy HTTP transport');
});
vi.mock('../../../src/lib/healthDataErasure', () => {
  throw new Error('Guest consent imported legacy cloud erasure');
});
vi.mock('../../../src/lib/db/db_account', () => {
  throw new Error('Guest consent imported Firebase account deletion');
});

import {
  getGuestHealthConsentStatus, isHealthConsentCloudWritable,
  isHealthConsentWritable, withdrawGuestHealthConsent,
} from '../../../src/lib/healthConsent';
import { installLegacyHealthConsentIdentity, readLegacyHealthConsentUser } from '../../../src/lib/healthConsentLegacyIdentity';
import { GuestHealthConsentSuspended } from '../../../src/components/UI/GuestHealthConsentSuspended';
import { writeDeviceValue } from '../../../src/lib/sync/deviceStorage';
import { activateGuestSession, GUEST_SESSION_KEY, revokeGuestSession } from '../../../src/lib/sync/session';

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('logbook_is_guest', 'true');
  localStorage.setItem(GUEST_SESSION_KEY, 'guest-consent-test');
  activateGuestSession('guest-consent-test');
});

describe('Consent policy in the guest-only runtime', () => {
  it('can import the real suspended-consent UI with Firebase and account deletion transports forbidden', () => {
    expect(typeof GuestHealthConsentSuspended).toBe('function');
  });

  it('offers guest-only rights without legacy account reacceptance or cloud erasure', () => {
    const view = render(createElement(GuestHealthConsentSuspended, { status: 'withdrawn' }));
    expect(screen.getByRole('button', { name: 'Elimina dati di questo dispositivo' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Prepara backup JSON' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Esci dalla modalità locale' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Presta un nuovo consenso/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Elimina.*account/ })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Scarica backup JSON' })).toBeNull();
    view.unmount();
  });

  it('checks and revokes local consent without importing a Firebase provider', () => {
    expect(getGuestHealthConsentStatus()).toBe('active');
    expect(isHealthConsentWritable('guest')).toBe(true);
    expect(isHealthConsentCloudWritable('guest')).toBe(false);
    withdrawGuestHealthConsent();
    expect(getGuestHealthConsentStatus()).toBe('withdrawn');
    expect(isHealthConsentWritable('guest')).toBe(false);
  });

  it('does not authorize account data or a revoked guest generation without a provider', () => {
    expect(readLegacyHealthConsentUser()).toBeNull();
    expect(isHealthConsentWritable('user:someone')).toBe(false);
    revokeGuestSession();
    expect(isHealthConsentWritable('guest')).toBe(false);
  });

  it('denies unrecognized and malformed owners even during an active guest session', () => {
    for (const owner of ['', 'other', 'device:other', 'user:', 'user:bad/path']) {
      expect(isHealthConsentWritable(owner), owner).toBe(false);
      expect(isHealthConsentCloudWritable(owner), owner).toBe(false);
    }
    expect(isHealthConsentWritable('guest')).toBe(true);
    expect(isHealthConsentCloudWritable('guest')).toBe(false);
    expect(() => writeDeviceValue('workout', 'private', 'device:other')).toThrow('Accesso fitness sospeso');
    expect(localStorage.getItem('logbook:v2:device:other:workout')).toBeNull();
  });

  it('drops the legacy session reader only after the last provider lease', () => {
    const account = { uid: 'legacy', getIdToken: async () => 'test' } as never;
    const read = () => account;
    const first = installLegacyHealthConsentIdentity(read);
    const second = installLegacyHealthConsentIdentity(read);
    try {
      expect(readLegacyHealthConsentUser()).toBe(account);
      expect(() => installLegacyHealthConsentIdentity(() => account)).toThrow();
      first();
      expect(readLegacyHealthConsentUser()).toBe(account);
    } finally {
      first();
      second();
    }
    expect(readLegacyHealthConsentUser()).toBeNull();
  });
});
