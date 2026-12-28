import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useProfileEditor } from '../../../src/hooks/profile/useProfileEditor';
import type { ProfileDraftInput } from '../../../src/lib/profileDraft';

// Signed-in people: every edit is kept on the device before it is sent.
const showAlert = vi.fn(async () => {});
const dispatch = vi.fn(async () => {});
const write = vi.fn();
// Like the account archive, no session is available while a save is running.
let archiveBusy = false;

beforeEach(() => {
    vi.resetAllMocks();
    archiveBusy = false;
});

const mount = (initial: Partial<ProfileDraftInput['initial']> = {}) => renderHook(() => useProfileEditor({
    owner: 'user:a', profile: { height: '180', gender: 'M' }, dispatch,
    capture: () => archiveBusy ? null : { owner: 'user:a', isCurrent: () => true },
    deviceDraft: { initial: { edits: {}, submitted: false, ...initial }, write },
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
    expect(showAlert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('L’ultima modifica non è stata salvata'));
});

it('a profile being sent is neither edited nor sent twice', async () => {
    let finish!: () => void;
    dispatch.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const editor = mount({ edits: { height: { value: '181' } } });
    let saving!: Promise<void>;
    act(() => { saving = editor.current.handleSaveProfile(); });
    archiveBusy = true;
    act(() => editor.current.setHeight('182'));
    await act(() => editor.current.handleSaveProfile());
    await act(async () => { finish(); await saving; });
    expect(write).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledOnce();
    expect(showAlert).not.toHaveBeenCalled();
});

it('a refused save can be tried again', async () => {
    dispatch.mockRejectedValueOnce(new Error('Rete assente'));
    const editor = mount({ edits: { height: { value: '181' } } });
    await act(() => editor.current.handleSaveProfile());
    expect(showAlert).toHaveBeenCalledExactlyOnceWith('Il salvataggio del profilo non è confermato. Controlla il dato prima di riprovare.');
    await act(() => editor.current.handleSaveProfile());
    expect(dispatch).toHaveBeenCalledTimes(2);
});

it.each(['-5', '49.9', '250.1', '1e308'])('an impossible height (%s) is explained and never sent', async height => {
    const editor = mount();
    act(() => editor.current.setHeight(height));
    await act(() => editor.current.handleSaveProfile());
    expect(showAlert).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('da 50 a 250 cm'));
    expect(dispatch).not.toHaveBeenCalled();
    expect(editor.current.height).toBe(height);
});

it.each(['50', '180,5', '250', ''])('a plausible or cleared height (%s) is sent', async height => {
    const editor = mount();
    act(() => editor.current.setHeight(height));
    await act(() => editor.current.handleSaveProfile());
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: 'profile.patch', patch: { height } });
});
