import { create } from 'zustand';

interface DialogState {
  isOpen: boolean;
  type: 'alert' | 'confirm';
  title: string;
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
  showAlert: (message: string, title?: string) => Promise<void>;
  showConfirm: (message: string, title?: string) => Promise<boolean>;
  closeDialog: () => void;
  /** Cancel all owner-bound prompts, including queued requests, on identity changes. */
  cancelAll: () => void;
}

const noop = () => {};

export const useDialogStore = create<DialogState>((set) => {
  // One visible dialog at a time. Each queued request retains its own resolver,
  // so a recovery notice cannot replace a pending confirmation.
  const queued: Array<{ show: () => void; cancel: () => void }> = [];
  let cancelActive: (() => void) | null = null;
  let cancellingOwner = false;

  const showNext = () => {
    if (cancelActive || cancellingOwner) return;
    queued.shift()?.show();
  };

  const enqueue = <T,>(display: (finish: (value: T) => void, cancel: () => void) => void, cancelled: T): Promise<T> =>
    new Promise<T>(resolve => {
      let settled = false;
      const cancel = () => finish(cancelled);
      const finish = (value: T) => {
        if (settled) return;
        settled = true;
        if (cancelActive === cancel) {
          cancelActive = null;
          set({ isOpen: false, onConfirm: noop, onCancel: noop });
        }
        resolve(value);
        showNext();
      };
      queued.push({
        show: () => {
          if (settled) return;
          cancelActive = cancel;
          display(finish, cancel);
        },
        cancel,
      });
      showNext();
    });

  const cancelAll = () => {
    // Cancel pending promises too: dropping callbacks would strand callers
    // while activating a stale confirmation in the next session.
    cancellingOwner = true;
    const pending = queued.splice(0);
    pending.forEach(item => item.cancel());
    cancelActive?.();
    set({ isOpen: false, title: '', message: '', onConfirm: noop, onCancel: noop });
    cancellingOwner = false;
  };

  return {
    isOpen: false,
    type: 'alert',
    title: '',
    message: '',
    onConfirm: noop,
    onCancel: noop,

    showAlert: (message, title = 'Avviso') =>
      enqueue<void>((finish, cancel) => {
        set({
          isOpen: true, type: 'alert', title, message,
          onConfirm: () => finish(undefined), onCancel: cancel,
        });
      }, undefined),

    showConfirm: (message, title = 'Conferma') =>
      enqueue<boolean>((finish, cancel) => {
        set({
          isOpen: true, type: 'confirm', title, message,
          onConfirm: () => finish(true), onCancel: cancel,
        });
      }, false),

    // Programmatic closure is cancellation, never an abandoned Promise.
    closeDialog: () => {
      if (cancelActive) cancelActive();
      else set({ isOpen: false });
    },
    cancelAll,
  };
});
