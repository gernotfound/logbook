import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const profile = vi.hoisted(() => ({
    setDob: vi.fn(),
    setHeight: vi.fn(),
    setGender: vi.fn(),
    save: vi.fn(),
}));

// The biometric view must use only its owner-scoped profile adapter.
// The deleted Firebase account settings hook cannot be mocked as a live module.
vi.mock('../../../src/hooks/useSettingsProfile', () => ({
    useSettingsProfile: () => ({
        dob: '2000-01-01',
        setDob: profile.setDob,
        height: '180',
        setHeight: profile.setHeight,
        gender: 'M',
        setGender: profile.setGender,
        handleSaveProfile: profile.save,
    }),
}));

import DataBiometryView from '../../../src/components/Data/DataBiometryView';

describe('biometric profile dependency boundary', () => {
    beforeEach(() => {
        profile.setDob.mockClear();
        profile.setHeight.mockClear();
        profile.setGender.mockClear();
        profile.save.mockClear();
    });

    it('renders and edits through the owner-fenced profile adapter only', () => {
        const source = readFileSync('src/components/Data/DataBiometryView.tsx', 'utf8');
        expect(source).toContain("from '../../hooks/useSettingsProfile'");
        expect(source).not.toMatch(/from\s+['"][^'"]*\/useSettings['"]/);
        render(<DataBiometryView />);
        expect((screen.getByLabelText('Data di nascita') as HTMLInputElement).value).toBe('2000-01-01');
        expect((screen.getByLabelText(/^Altezza/) as HTMLInputElement).value).toBe('180');
        expect((screen.getByLabelText(/^Sesso/) as HTMLSelectElement).value).toBe('M');
        fireEvent.change(screen.getByLabelText('Data di nascita'), { target: { value: '2002-03-04' } });
        fireEvent.change(screen.getByLabelText(/^Altezza/), { target: { value: '182' } });
        fireEvent.change(screen.getByLabelText(/^Sesso/), { target: { value: 'F' } });
        expect(profile.setDob).toHaveBeenCalledWith('2002-03-04');
        expect(profile.setHeight).toHaveBeenCalledWith('182');
        expect(profile.setGender).toHaveBeenCalledWith('F');
        fireEvent.click(screen.getByRole('button', { name: 'Salva profilo biometrico' }));
        expect(profile.save).toHaveBeenCalledTimes(1);
    });
});
