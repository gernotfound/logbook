import { describe, expect, it, vi } from 'vitest';

describe('dialog request serialization', () => {
  it('keeps the first confirmation active until answered and then displays queued alerts', async () => {
    const { useDialogStore } = await vi.importActual<typeof import('./useDialogStore')>('./useDialogStore');
    const store = useDialogStore.getState();
    store.closeDialog();

    const confirmation = store.showConfirm('Conferma cancellazione');
    const notice = store.showAlert('Recupero ancora in corso');
    expect(useDialogStore.getState().type).toBe('confirm');
    expect(useDialogStore.getState().message).toBe('Conferma cancellazione');

    useDialogStore.getState().onCancel();
    await expect(confirmation).resolves.toBe(false);
    expect(useDialogStore.getState().type).toBe('alert');
    expect(useDialogStore.getState().message).toBe('Recupero ancora in corso');
    useDialogStore.getState().onConfirm();
    await expect(notice).resolves.toBeUndefined();
    expect(useDialogStore.getState().isOpen).toBe(false);
  });

});


describe('dialog identity boundaries', () => {
  it('cancels both an active confirmation and a queued one without activating the next owner\'s request', async () => {
    const { useDialogStore } = await vi.importActual<typeof import('./useDialogStore')>('./useDialogStore');
    const dialog = useDialogStore.getState();
    dialog.cancelAll();
    const confirmation = dialog.showConfirm('Esci da A?');
    const second = dialog.showConfirm('Seconda conferma di A');
    const staleConfirm = useDialogStore.getState().onConfirm;

    dialog.cancelAll();
    await expect(confirmation).resolves.toBe(false);
    await expect(second).resolves.toBe(false);
    expect(useDialogStore.getState().isOpen).toBe(false);

    staleConfirm(); // Detached callbacks must remain inert after cancellation.
    const next = dialog.showConfirm('Conferma per B');
    expect(useDialogStore.getState().message).toBe('Conferma per B');
    useDialogStore.getState().onConfirm();
    await expect(next).resolves.toBe(true);
  });

});
