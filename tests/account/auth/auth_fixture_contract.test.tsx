import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createUserWithEmailAndPassword, getAuth, initializeAuth, onAuthStateChanged, signInWithEmailAndPassword, signInWithPopup, signOut } from '../../fixtures/localAccountSession';
import { auth } from '../../fixtures/accountReplica/accountClient';
import { testAccountSession, renderWithProviders, releaseLegacyTestIdentityReader } from '../../setup';
import { authenticatedIdentitySource } from '../../../src/lib/sync/authenticatedIdentitySource';

describe('shared Account Auth UI fixture contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('exposes one Account Auth instance and a token-capable authenticated user', async () => {
    expect(getAuth()).toBe(auth);
    expect(initializeAuth({} as never, {} as never)).toBe(auth);
    expect(testAccountSession.currentUser).toBe(auth.currentUser);
    expect(auth.currentUser?.uid).toBe('test-user-id');
    await expect(auth.currentUser!.getIdToken()).resolves.toBe('test-id-token');
  });

  it('preserves an intentional signed-out state instead of silently re-authenticating', () => {
    testAccountSession.currentUser = null;
    const observer = vi.fn();
    onAuthStateChanged(auth, observer);

    expect(observer).toHaveBeenCalledExactlyOnceWith(null);
    expect(auth.currentUser).toBeNull();
  });

  it('notifies auth observers on sign-out and honours unsubscription', async () => {
    const observer = vi.fn();
    const unsubscribe = onAuthStateChanged(auth, observer);
    expect(observer).toHaveBeenCalledExactlyOnceWith(auth.currentUser);

    await signOut(auth);
    expect(auth.currentUser).toBeNull();
    expect(observer).toHaveBeenLastCalledWith(null);
    expect(observer).toHaveBeenCalledTimes(2);

    unsubscribe();
    await signOut(auth);
    expect(observer).toHaveBeenCalledTimes(2);
  });


  it('updates the shared session and auth observers after email sign-in and registration', async () => {
    testAccountSession.currentUser = null;
    const observer = vi.fn();
    const unsubscribe = onAuthStateChanged(auth, observer);
    expect(observer).toHaveBeenCalledExactlyOnceWith(null);

    const signIn = await signInWithEmailAndPassword(auth, 'synthetic@example.test', 'test-password');
    expect(auth.currentUser).toBe(signIn.user);
    expect(signIn.user.email).toBe('synthetic@example.test');
    expect(signIn.user.emailVerified).toBe(true);
    expect(signIn.user.providerData[0].providerId).toBe('password');
    expect(observer).toHaveBeenLastCalledWith(signIn.user);

    await signOut(auth);
    expect(auth.currentUser).toBeNull();
    expect(observer).toHaveBeenLastCalledWith(null);

    const registration = await createUserWithEmailAndPassword(auth, 'synthetic@example.test', 'test-password');
    expect(auth.currentUser).toBe(registration.user);
    expect(registration.user.email).toBe('synthetic@example.test');
    expect(registration.user.emailVerified).toBe(false);
    expect(registration.user.providerData[0].providerId).toBe('password');
    expect(observer).toHaveBeenLastCalledWith(registration.user);
    expect(observer).toHaveBeenCalledTimes(4);

    unsubscribe();
    await signOut(auth);
    expect(observer).toHaveBeenCalledTimes(4);
  });

  it('notifies auth observers after a successful Google popup sign-in', async () => {
    testAccountSession.currentUser = null;
    const observer = vi.fn();
    onAuthStateChanged(auth, observer);

    const credential = await signInWithPopup(auth, {} as never);
    expect(auth.currentUser).toBe(credential.user);
    expect(credential.user.providerData[0].providerId).toBe('google.com');
    expect(credential.user.emailVerified).toBe(true);
    expect(observer).toHaveBeenLastCalledWith(credential.user);
    expect(observer).toHaveBeenCalledTimes(2);
  });

  it('binds the legacy Account identity only during an actual AuthProvider mount', () => {
    releaseLegacyTestIdentityReader();
    expect(authenticatedIdentitySource.readUid()).toBeNull();
    const { unmount } = renderWithProviders(<div>Test lifecycle reader</div>);
    expect(authenticatedIdentitySource.readUid()).toBe(auth.currentUser?.uid);
    unmount();
    expect(authenticatedIdentitySource.readUid()).toBeNull();
  });


});
