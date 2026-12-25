import { act, render, screen } from '@testing-library/react';
import { describe, beforeEach, expect, it } from 'vitest';
import App from '../../../src/App';
import { AuthContext, defaultAuthContext } from '../../../src/contexts/AuthContextDef';
import { useAppStore } from '../../../src/store/useAppStore';
import { defaultMockUserData } from '../../setup';
import { LEGAL_VERSIONS } from '../../../src/lib/legalVersions';

const consent = {
  hasAcceptedTerms: true, hasAcceptedHealthData: true,
  acceptedAt: '2026-10-13T00:00:00.000Z',
  privacyVersion: LEGAL_VERSIONS.privacy, termsVersion: LEGAL_VERSIONS.terms,
};
const data = () => ({ ...defaultMockUserData, legalConsent: consent });

describe('owner-bound UI mount', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    useAppStore.setState({ userData: null, dataOwner: null, localWorkout: null,
      syncing: false, saveError: null, localPersistenceBlocked: false });
  });

  it('retains the initial PWA shortcut when the guest session opens after a signed-out bootstrap', async () => {
    window.history.replaceState({}, '', '/?tab=settings');
    const view = render(<AuthContext.Provider value={defaultAuthContext}><App /></AuthContext.Provider>);
    act(() => useAppStore.setState({ userData: data(), dataOwner: 'guest' }));
    view.rerender(<AuthContext.Provider value={{ ...defaultAuthContext, isGuest: true }}><App /></AuthContext.Provider>);
    expect(await screen.findByRole('heading', { name: 'Impostazioni' })).toBeDefined();
    expect(window.location.search).toBe('');
  });

  it('closes the diary as soon as the health consent is withdrawn in another tab', async () => {
    // The screen is a lazy chunk: load it first, so the wait below measures the app and not the import.
    await import('../../../src/components/UI/GuestHealthConsentSuspended');
    const key = 'logbook:v2:guest:health-consent-withdrawal';
    useAppStore.setState({ userData: data(), dataOwner: 'guest' });
    render(<AuthContext.Provider value={{ ...defaultAuthContext, isGuest: true }}><App /></AuthContext.Provider>);
    expect(await screen.findByRole('navigation')).toBeDefined();
    localStorage.setItem(key, 'withdrawn');
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key, newValue: 'withdrawn' })); });
    expect(await screen.findByRole('heading', { name: 'Accesso a TheLogBook sospeso' })).toBeDefined();
    expect(screen.queryByRole('navigation')).toBeNull();
  });
});
