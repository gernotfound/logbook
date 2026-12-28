import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KindeCandidateBiometry } from '../../../src/components/Data/KindeCandidateBiometry';
import { accountRealm, confirmed, deferred, deviceDraft, dialogs } from './accountEditorFixture';

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const height = () => screen.getByLabelText<HTMLInputElement>(/^Altezza/);
let dialog: ReturnType<typeof dialogs>;
beforeEach(() => { dialog = dialogs(); });
afterEach(cleanup);

async function setup(edits: Record<string, { value: string }> = {}) {
    const drafts = [deviceDraft({ edits }), deviceDraft({ edits: {} })];
    const openProfileDraft = vi.fn(async () => drafts[openProfileDraft.mock.calls.length - 1]);
    const saveProfileDraft = vi.fn(async (_draft: unknown): Promise<unknown> => confirmed);
    const account = accountRealm({ profile: { height: '180', gender: 'M', dob: '1990-05-01' } }, { openProfileDraft, saveProfileDraft });
    await act(async () => { render(<KindeCandidateBiometry realm={account.realm} />); });
    return { ...account, draft: drafts[0], openProfileDraft, saveProfileDraft };
}
const save = () => act(async () => { fireEvent.click(button('Salva profilo biometrico')); });

describe('account biometric profile', () => {
    it('stores each change on the device and saves the draft once', async () => {
        const { draft, saveProfileDraft } = await setup();
        expect(height().value).toBe('180');
        expect(screen.queryByText(/Non ancora salvato online/)).toBeNull();
        await save();
        expect(saveProfileDraft).not.toHaveBeenCalled();

        fireEvent.change(height(), { target: { value: '181' } });
        fireEvent.change(screen.getByLabelText('Sesso'), { target: { value: 'F' } });
        fireEvent.change(screen.getByLabelText('Data di nascita'), { target: { value: '1991-06-02' } });
        expect(draft.write.mock.calls).toEqual([['height', '181'], ['gender', 'F'], ['dob', '1991-06-02']]);
        expect(screen.getByText(/Non ancora salvato online/)).toBeDefined();
        await save();
        expect(saveProfileDraft).toHaveBeenCalledExactlyOnceWith(draft);
    });

    it('resumes the draft left on the device', async () => {
        const { saveProfileDraft } = await setup({ height: { value: '175' } });
        expect(height().value).toBe('175');
        await save();
        expect(saveProfileDraft).toHaveBeenCalledOnce();
    });

    it('keeps the typed value when the save fails', async () => {
        const { draft, saveProfileDraft } = await setup();
        saveProfileDraft.mockRejectedValueOnce(new Error('offline'));
        fireEvent.change(height(), { target: { value: '181' } });
        await save();
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('Il salvataggio del profilo non è confermato. Controlla il dato prima di riprovare.');
        expect(height().value).toBe('181');
        expect(draft.discard).not.toHaveBeenCalled();
        await save();
        expect(saveProfileDraft).toHaveBeenCalledTimes(2);
    });

    it('never displays a value the device could not store', async () => {
        const { draft, saveProfileDraft } = await setup();
        draft.write.mockImplementation(() => { throw new Error('quota'); });
        fireEvent.change(height(), { target: { value: '181' } });
        expect(height().value).toBe('180');
        expect(dialog.alert).toHaveBeenCalledWith(expect.stringContaining('L’ultima modifica non è stata salvata'));
        await save();
        expect(saveProfileDraft).not.toHaveBeenCalled();
    });

    it('goes back to the saved profile only after confirming the discard', async () => {
        const { draft, openProfileDraft } = await setup({ height: { value: '175' } });
        const discard = () => act(async () => { fireEvent.click(button('Elimina bozza locale')); });
        dialog.confirm.mockResolvedValueOnce(false);
        await discard();
        expect(draft.discard).not.toHaveBeenCalled();
        await discard();
        expect(draft.discard).toHaveBeenCalledOnce();
        expect(openProfileDraft).toHaveBeenCalledTimes(2);
        expect(height().value).toBe('180');
    });

    it('does not discard a draft that is being saved or belongs to an ended session', async () => {
        const { draft, saveProfileDraft, endSession } = await setup({ height: { value: '175' } });
        const saving = deferred<unknown>();
        saveProfileDraft.mockReturnValueOnce(saving.promise);
        await save();
        await act(async () => { fireEvent.click(button('Elimina bozza locale')); });
        expect(dialog.confirm).not.toHaveBeenCalled();
        await act(async () => { saving.resolve(confirmed); });
        dialog.confirm.mockImplementationOnce(async () => { endSession(); return true; });
        await act(async () => { fireEvent.click(button('Elimina bozza locale')); });
        expect(draft.discard).not.toHaveBeenCalled();
    });

    it('offers to try again when the draft cannot be opened', async () => {
        const { realm } = accountRealm({ profile: {} }, {
            openProfileDraft: vi.fn().mockRejectedValueOnce(new Error('locked')).mockResolvedValue(deviceDraft({ edits: {} })),
        });
        await act(async () => { render(<KindeCandidateBiometry realm={realm} />); });
        expect(screen.getByRole('alert').textContent).toContain('Non è stato possibile aprire il profilo biometrico');
        await act(async () => { fireEvent.click(button('Riprova')); });
        expect(height()).toBeDefined();
    });

    it('releases a draft that finishes opening after the page was left', async () => {
        const draft = deviceDraft({ edits: {} });
        const opening = deferred<typeof draft>();
        const { realm } = accountRealm({ profile: {} }, { openProfileDraft: () => opening.promise });
        const { unmount } = render(<KindeCandidateBiometry realm={realm} />);
        await act(async () => {});
        unmount();
        await act(async () => { opening.resolve(draft); });
        expect(draft.close).toHaveBeenCalledOnce();
    });

    it('releases the draft when the page is left, but not before a running save has ended', async () => {
        const idle = await setup();
        cleanup();
        expect(idle.draft.close).toHaveBeenCalledOnce();

        const { draft, saveProfileDraft } = await setup({ height: { value: '175' } });
        const saving = deferred<unknown>();
        saveProfileDraft.mockReturnValueOnce(saving.promise);
        await save();
        cleanup();
        expect(draft.close).not.toHaveBeenCalled();
        await act(async () => { saving.resolve(confirmed); });
        expect(draft.close).toHaveBeenCalledOnce();
    });

    it('explains a draft that cannot be discarded', async () => {
        const { draft, openProfileDraft } = await setup({ height: { value: '175' } });
        draft.discard.mockImplementationOnce(() => { throw new Error('locked'); });
        await act(async () => { fireEvent.click(button('Elimina bozza locale')); });
        expect(dialog.alert).toHaveBeenCalledExactlyOnceWith('La bozza non è stata eliminata: è ancora su questo dispositivo. Riprova.');
        expect(height().value).toBe('175');
        expect(openProfileDraft).toHaveBeenCalledOnce();
    });
});
