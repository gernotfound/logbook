import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const authState = vi.hoisted(() => ({
  user: {
    uid: 'test-user-id',
    email: 'test@example.com',
    providerData: [{ providerId: 'password' }],
  } as { uid: string; email: string; providerData: { providerId: string }[] } | null,
  logout: vi.fn(),
  isGuest: false,
}));

const reauth = vi.hoisted(() => ({
  run: vi.fn(),
}));

const dialog = vi.hoisted(() => ({
  showConfirm: vi.fn(),
  showPasswordPrompt: vi.fn(),
  showAlert: vi.fn(),
}));

vi.mock('../../../src/hooks/useAuth', () => ({
  useAuth: () => ({
    currentUser: authState.user,
    isGuest: authState.isGuest,
    logout: authState.logout,
  }),
}));
vi.mock('../../../src/components/UI/AccountCard', () => ({ AccountCard: () => null }));
vi.mock('../../../src/lib/auth/recentAuth', () => ({
  reauthenticateForSensitiveAction: reauth.run,
  isSensitiveReauthCancellation: () => false,
}));

vi.mock('../../../src/store/useDialogStore', () => ({
  useDialogStore: (selector: (state: typeof dialog) => unknown) => selector(dialog),
}));

import { AccountSettingsTab } from '../../../src/components/Settings/AccountSettingsTab';
import { DB } from '../../../src/lib/db';
import { useSettings } from '../../../src/hooks/useSettings';
import { localStorageMock } from '../../setup';
import { activateGuestSession, invalidateSession } from '../../../src/lib/sync/session';
import { markAccountDeletion } from '../../../src/lib/sync/accountGate';

describe('account deletion recent authentication', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    authState.isGuest = false;
    authState.user = {
      uid: 'test-user-id',
      email: 'test@example.com',
      providerData: [{ providerId: 'password' }],
    };
    dialog.showConfirm.mockResolvedValue(true);
    dialog.showAlert.mockResolvedValue(undefined);
  });

  it('labels destructive action as account deletion when Firebase is authenticated but local owner is guest', () => {
    authState.isGuest = true;
    const onDeleteAccount = vi.fn();
    render(<AccountSettingsTab pendingAccountDeletion={false} deletingAccount={false} onDeleteAccount={onDeleteAccount} />);

    const button = screen.getByRole('button', { name: 'Elimina account e dati' });
    expect(screen.getByText('Elimina permanentemente il tuo account e tutti i dati associati. Questa azione è irreversibile.')).toBeTruthy();
    fireEvent.click(button);
    expect(onDeleteAccount).toHaveBeenCalledOnce();
    expect(screen.queryByText('Elimina dati locali')).toBeNull();
  });

  it('retains guest-only deletion wording when no authenticated account exists', () => {
    authState.isGuest = true;
    authState.user = null;
    render(<AccountSettingsTab pendingAccountDeletion={false} deletingAccount={false} onDeleteAccount={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Elimina dati locali' })).toBeTruthy();
    expect(screen.getByText('Elimina permanentemente tutti i dati salvati su questo dispositivo. Questa azione è irreversibile.')).toBeTruthy();
  });

  it('reads a pending authenticated account deletion even while the active local owner is guest', () => {
    authState.isGuest = true;
    localStorage.setItem('logbook_is_guest', 'true');
    localStorage.setItem('logbook_guest_session_id_v1', 'guest-before-consent');
    activateGuestSession('guest-before-consent');
    markAccountDeletion('user:test-user-id');

    const { result } = renderHook(() => useSettings());
    expect(result.current.pendingAccountDeletion).toBe(true);

    render(<AccountSettingsTab pendingAccountDeletion={result.current.pendingAccountDeletion}
      deletingAccount={false} onDeleteAccount={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Riprendi cancellazione account' })).toBeTruthy();
  });


  const withAuthenticatedFirebaseUser = async (work: () => Promise<void>) => {
    const { auth } = await import('../../../src/lib/firebase');
    const originalUser = Object.getOwnPropertyDescriptor(auth, 'currentUser');
    Object.defineProperty(auth, 'currentUser', { configurable: true, value: authState.user });
    try { await work(); }
    finally {
      if (originalUser) Object.defineProperty(auth, 'currentUser', originalUser);
      else Reflect.deleteProperty(auth, 'currentUser');
    }
  };

  it('suppresses stale account deletion errors after Auth A→B→A returns to the same UID', async () => {
    await withAuthenticatedFirebaseUser(async () => {
      dialog.showConfirm.mockImplementationOnce(async () => {
        invalidateSession();
        return true;
      });
      const deleteSpy = vi.spyOn(DB, 'deleteAccount').mockResolvedValue({ status: 'complete' });
      const { result } = renderHook(() => useSettings());

      await act(async () => result.current.handleDeleteAccount());

      expect(dialog.showConfirm).toHaveBeenCalledOnce();
      expect(deleteSpy).not.toHaveBeenCalled();
      expect(dialog.showAlert).not.toHaveBeenCalled();
    });
  });

  it('does not show an old pending deletion result after the server await changes Auth epoch', async () => {
    await withAuthenticatedFirebaseUser(async () => {
      reauth.run.mockResolvedValue('reauthenticated');
      const deleteSpy = vi.spyOn(DB, 'deleteAccount').mockImplementation(async () => {
        invalidateSession();
        return { status: 'pending', message: 'Deletion remains pending for old session' };
      });
      const { result } = renderHook(() => useSettings());

      await act(async () => result.current.handleDeleteAccount());

      expect(deleteSpy).toHaveBeenCalledOnce();
      expect(dialog.showAlert).not.toHaveBeenCalled();
    });
  });

  it('suppresses health-data erasure errors after a same-UID Auth epoch replacement', async () => {
    await withAuthenticatedFirebaseUser(async () => {
      const { currentHealthConsentStatus } = await import('../../../src/lib/healthConsent');
      vi.mocked(currentHealthConsentStatus).mockReturnValueOnce('withdrawn');
      dialog.showConfirm.mockImplementationOnce(async () => {
        invalidateSession();
        return true;
      });
      const { result } = renderHook(() => useSettings());

      await act(async () => result.current.handleDeleteHealthData());

      expect(dialog.showConfirm).toHaveBeenCalledOnce();
      expect(dialog.showAlert).not.toHaveBeenCalled();
    });
  });

  it('releases the deletion busy guard when strict session capture fails', async () => {
    dialog.showConfirm.mockResolvedValue(false);

    const { result } = renderHook(() => useSettings());
    localStorageMock.getItem.mockImplementationOnce(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    await act(async () => result.current.handleDeleteAccount());
    expect(dialog.showAlert).toHaveBeenCalledTimes(1);

    await act(async () => result.current.handleDeleteAccount());
    expect(dialog.showConfirm).toHaveBeenCalledTimes(1);
  });

  it('prompts password-only users and deletes only after successful reauthentication', async () => {
    dialog.showPasswordPrompt.mockResolvedValue('Secret1!');
    reauth.run
      .mockResolvedValueOnce('password-required')
      .mockResolvedValueOnce('reauthenticated');
    const deleteSpy = vi.spyOn(DB, 'deleteAccount').mockResolvedValue({ status: 'complete' });
    const { result } = renderHook(() => useSettings());
    await act(async () => result.current.handleDeleteAccount());

    expect(dialog.showConfirm).toHaveBeenCalledTimes(2);
    expect(dialog.showPasswordPrompt).toHaveBeenCalledTimes(1);
    expect(reauth.run).toHaveBeenNthCalledWith(1, expect.objectContaining({ uid: 'test-user-id' }));
    expect(reauth.run).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ uid: 'test-user-id' }),
      'Secret1!',
    );
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(result.current.deletionPhase).toBe('idle');
  });

  it('deletes the authenticated account rather than purging guest data before initial consent', async () => {
    authState.isGuest = true;
    localStorage.setItem('logbook_is_guest', 'true');
    localStorage.setItem('logbook_guest_session_id_v1', 'guest-before-consent');
    activateGuestSession('guest-before-consent');
    reauth.run.mockResolvedValue('reauthenticated');
    const deleteSpy = vi.spyOn(DB, 'deleteAccount').mockResolvedValue({ status: 'pending', message: 'Server in corso' });
    const { result } = renderHook(() => useSettings());

    await act(async () => result.current.handleDeleteAccount());

    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(authState.logout).not.toHaveBeenCalled();
    expect(localStorage.getItem('logbook_is_guest')).toBe('true');
    expect(dialog.showConfirm).toHaveBeenCalledTimes(2);
  });

  it('exposes a deleting phase while the server deletion is in progress', async () => {
    reauth.run.mockResolvedValue('reauthenticated');
    let resolveDeletion: ((value: { status: 'complete' }) => void) | undefined;
    vi.spyOn(DB, 'deleteAccount').mockImplementation(() => new Promise(resolve => {
      resolveDeletion = resolve;
    }));

    const { result } = renderHook(() => useSettings());
    let work: Promise<void>;
    act(() => {
      work = result.current.handleDeleteAccount();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.deletingAccount).toBe(true);
    expect(result.current.deletionPhase).toBe('deleting');

    await act(async () => {
      resolveDeletion?.({ status: 'complete' });
      await work!;
    });
    expect(result.current.deletingAccount).toBe(false);
    expect(result.current.deletionPhase).toBe('idle');
  });

  it('keeps data-only erasure disabled while an account deletion is in progress', async () => {
    reauth.run.mockResolvedValue('reauthenticated');
    let completeDeletion: ((value: { status: 'complete' }) => void) | undefined;
    vi.spyOn(DB, 'deleteAccount').mockImplementation(() => new Promise(resolve => {
      completeDeletion = resolve;
    }));
    const { result } = renderHook(() => useSettings());
    let pending!: Promise<void>;
    act(() => { pending = result.current.handleDeleteAccount(); });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.deletingAccount).toBe(true);
    const confirmations = dialog.showConfirm.mock.calls.length;
    await act(async () => result.current.handleDeleteHealthData());
    expect(dialog.showConfirm).toHaveBeenCalledTimes(confirmations);
    expect(result.current.erasingHealthData).toBe(false);
    await act(async () => {
      completeDeletion?.({ status: 'complete' });
      await pending;
    });
    expect(result.current.deletingAccount).toBe(false);
  });

  it('prevents account deletion during data erasure while allowing it after cancellation', async () => {
    // Block the first data-erasure confirmation to test the synchronous guard.
    const { auth } = await import('../../../src/lib/firebase');
    const { currentHealthConsentStatus } = await import('../../../src/lib/healthConsent');
    const originalUser = Object.getOwnPropertyDescriptor(auth, 'currentUser');
    Object.defineProperty(auth, 'currentUser', { configurable: true, value: authState.user });
    vi.mocked(currentHealthConsentStatus).mockReturnValueOnce('withdrawn');
    try {
      let releasePrompt!: (value: boolean) => void;
      dialog.showConfirm.mockImplementationOnce(() => new Promise(resolve => { releasePrompt = resolve; }));
      const accountDelete = vi.spyOn(DB, 'deleteAccount').mockResolvedValue({ status: 'complete' });
      const { result } = renderHook(() => useSettings());
      let healthWork!: Promise<void>;
      act(() => { healthWork = result.current.handleDeleteHealthData(); });
      await act(async () => { await Promise.resolve(); });
      expect(dialog.showConfirm).toHaveBeenCalledTimes(1);

      await act(async () => result.current.handleDeleteAccount());
      expect(accountDelete).not.toHaveBeenCalled();
      expect(dialog.showConfirm).toHaveBeenCalledTimes(1);

      await act(async () => { releasePrompt(false); await healthWork; });
      dialog.showConfirm.mockResolvedValue(false);
      await act(async () => result.current.handleDeleteAccount());
      expect(dialog.showConfirm).toHaveBeenCalledTimes(2);
      expect(accountDelete).not.toHaveBeenCalled();
    } finally {
      if (originalUser) Object.defineProperty(auth, 'currentUser', originalUser);
      else Reflect.deleteProperty(auth, 'currentUser');
    }
  });

  it('does not show an obsolete deletion failure after a same-UID Auth epoch replacement', async () => {
    await withAuthenticatedFirebaseUser(async () => {
      reauth.run.mockResolvedValue('reauthenticated');
      let fail!: (error: Error) => void;
      const deletion = vi.spyOn(DB, 'deleteAccount').mockImplementation(
        () => new Promise((_resolve, reject) => { fail = reject; }),
      );
      const { result } = renderHook(() => useSettings());
      let pending!: Promise<void>;
      act(() => { pending = result.current.handleDeleteAccount(); });
      await act(async () => { await vi.waitFor(() => expect(deletion).toHaveBeenCalledOnce()); });

      act(() => { invalidateSession(); invalidateSession(); });
      await act(async () => { fail(new Error('Obsolete failure')); await pending; });
      expect(dialog.showAlert).not.toHaveBeenCalled();
      expect(result.current.deletionPhase).toBe('idle');
    });
  });

  it('cancels safely when the password prompt is dismissed', async () => {
    dialog.showPasswordPrompt.mockResolvedValue(null);
    reauth.run.mockResolvedValue('password-required');
    const deleteSpy = vi.spyOn(DB, 'deleteAccount').mockResolvedValue({ status: 'complete' });

    const { result } = renderHook(() => useSettings());
    await act(async () => result.current.handleDeleteAccount());

    expect(dialog.showPasswordPrompt).toHaveBeenCalledTimes(1);
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(result.current.deletingAccount).toBe(false);
  });
});
