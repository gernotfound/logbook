import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useProfileEditor } from '../../../src/hooks/profile/useProfileEditor';
import type { ProfileDraftInput } from '../../../src/lib/profileDraft';

// Signed-in people: every edit is kept on the device before it is sent.
const showAlert = vi.fn(async () => {});
const dispatch = vi.fn(async () => {});
const write = vi.fn();
const matchesBasis = vi.fn(() => true);

beforeEach(() => {
    vi.resetAllMocks();
    matchesBasis.mockReturnValue(true);
});

const mount = (initial: Partial<ProfileDraftInput['initial']> = {}) => renderHook(() => useProfileEditor({
    owner: 'user:a', profile: { height: '180', gender: 'M' }, capture: () => ({ owner: 'user:a', isCurrent: () => true }), dispatch,
    deviceDraft: { initial: { edits: {}, submitted: false, ...initial }, write, matchesBasis },
}, showAlert)).result;

it('sends only the edited fields, including those recovered from the device', async () => {
    const editor = mount({ edits: { dob: { value: '1990-01-01' } } });
    expect(editor.current).toMatchObject({ dob: '1990-01-01', height: '180', gender: 'M', hasDeviceDraft: true });
    act(() => editor.current.setHeight('181'));
    expect(write).toHaveBeenCalledExactlyOnceWith('height', '181');
    await act(() => editor.current.handleSaveProfile());
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: 'profile.patch', patch: { dob: '1990-01-01', height: '181' } });
});

it('sends nothing without edits', async () => {
    const editor = mount();
    await act(() => editor.current.handleSaveProfile());
    expect(editor.current.hasDeviceDraft).toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
});

it('an edit the device cannot keep is not shown as kept', () => {
    write.mockImplementationOnce(() => { throw new Error('Memoria piena'); });
    const editor = mount();
    act(() => editor.current.setHeight('181'));
    expect(editor.current).toMatchObject({ height: '180', hasDeviceDraft: false });
    expect(showAlert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Impossibile conservare'));
});

it('does not overwrite a profile that has changed on the server', async () => {
    matchesBasis.mockReturnValue(false);
    const editor = mount({ edits: { height: { value: '181' } } });
    await act(() => editor.current.handleSaveProfile());
    expect(dispatch).not.toHaveBeenCalled();
    expect(editor.current.height).toBe('181');
    expect(showAlert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('cambiato sul server'));
});

it('a profile already sent, or being sent, is neither edited nor sent twice', async () => {
    const submitted = mount({ edits: { height: { value: '181' } }, submitted: true });
    act(() => submitted.current.setHeight('182'));
    await act(() => submitted.current.handleSaveProfile());
    expect(write).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();

    let finish!: () => void;
    dispatch.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const editor = mount({ edits: { height: { value: '181' } } });
    let saving!: Promise<void>;
    act(() => { saving = editor.current.handleSaveProfile(); });
    act(() => editor.current.setHeight('182'));
    await act(() => editor.current.handleSaveProfile());
    await act(async () => { finish(); await saving; });
    expect(write).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledOnce();
});

it('a refused save can be tried again', async () => {
    dispatch.mockRejectedValueOnce(new Error('Rete assente'));
    const editor = mount({ edits: { height: { value: '181' } } });
    await act(() => editor.current.handleSaveProfile());
    expect(showAlert).toHaveBeenCalledExactlyOnceWith('Errore durante il salvataggio del profilo.');
    await act(() => editor.current.handleSaveProfile());
    expect(dispatch).toHaveBeenCalledTimes(2);
});
